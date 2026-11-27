import { describe, expect, it } from 'vitest';
import { runCommand, type Command } from '../src/core/commands';
import { snapshot } from '../src/state/store';
import type { IR } from '../src/core/ir';
import { changedLines, mihomoTest, plain, renamePolicyPlain, resyncPlain, setIn, MIHOMO } from './helpers';
import { loadManifest, readFixture } from './fixtures';

/**
 * P1 gate: a scripted suite of about 60 structured edits runs on each
 * fixture. After every edit:
 *  - the YAML parses, and the plain config equals the expected change,
 *  - the text diff touches only the edited lines (a per-edit bound),
 *  - the validator reports no new errors,
 *  - and, when MIHOMO_BIN is set, the export passes `mihomo -t`.
 */

type Js = Record<string, unknown>;

interface Step {
  name: string;
  cmd: (ir: IR) => Command | null;
  expect: (before: Js, ir: IR) => Js;
  /** Upper bound on removed + added lines. */
  maxLines: number | ((ir: IR) => number);
}

const arr = (js: Js, k: string) => (js[k] as Js[] | undefined) ?? [];
const free = (ir: IR, start: number) => {
  const used = new Set<number>([
    ...ir.listeners.map((l) => Number(l.value['port'])),
    ...['port', 'socks-port', 'mixed-port', 'redir-port', 'tproxy-port'].map((k) => Number(ir.global[k])),
  ]);
  let p = start;
  while (used.has(p)) p++;
  return p;
};
// Providers the user owns (the chain compiler's are renamed through their chain).
const userProviders = (ir: IR) => ir.providers.filter((p) => !p.name.startsWith('__chain_'));
const editable = (ir: IR) => ir.proxies.filter((p) => !p.isAlias);
// Groups whose member list is their own (not an anchor others alias, not an alias).
const realGroups = (ir: IR) => ir.groups.filter((g) => !g.isAlias && Array.isArray(g.value['proxies']) && !g.shared['proxies']);

function steps(round: number): Step[] {
  const tag = `s${round}`;
  return [
    {
      name: 'set proxy port',
      cmd: (ir) => {
        const p = editable(ir)[round % Math.max(1, editable(ir).length)];
        return p ? { op: 'set', path: [...p.path, 'port'], value: 20000 + round } : null;
      },
      expect: (js, ir) => {
        const p = editable(ir)[round % editable(ir).length]!;
        return setIn(js, ['proxies', p.index, 'port'], 20000 + round);
      },
      maxLines: 2,
    },
    {
      name: 'toggle proxy udp',
      cmd: (ir) => {
        const p = editable(ir)[0];
        return p ? { op: 'set', path: [...p.path, 'udp'], value: p.value['udp'] !== true } : null;
      },
      expect: (js, ir) => setIn(js, ['proxies', editable(ir)[0]!.index, 'udp'], editable(ir)[0]!.value['udp'] !== true),
      maxLines: 2,
    },
    {
      name: 'add proxy field',
      cmd: (ir) => (editable(ir)[0] ? { op: 'set', path: [...editable(ir)[0]!.path, 'ip-version'], value: 'ipv4-prefer' } : null),
      expect: (js, ir) => setIn(js, ['proxies', editable(ir)[0]!.index, 'ip-version'], 'ipv4-prefer'),
      maxLines: 2,
    },
    {
      name: 'delete proxy field',
      cmd: (ir) => (editable(ir)[0] ? { op: 'set', path: [...editable(ir)[0]!.path, 'ip-version'], value: undefined } : null),
      expect: (js, ir) => setIn(js, ['proxies', editable(ir)[0]!.index, 'ip-version'], undefined),
      maxLines: 2,
    },
    {
      name: 'rename proxy',
      cmd: (ir) => (editable(ir)[0] ? { op: 'rename', kind: 'proxy', from: editable(ir)[0]!.name, to: `${editable(ir)[0]!.name}-${tag}` } : null),
      expect: (js, ir) => renamePolicyPlain(js, editable(ir)[0]!.name, `${editable(ir)[0]!.name}-${tag}`),
      maxLines: 40,
    },
    {
      name: 'rename proxy back',
      cmd: (ir) => {
        const p = ir.proxies.find((x) => x.name.endsWith(`-${tag}`));
        return p ? { op: 'rename', kind: 'proxy', from: p.name, to: p.name.slice(0, -tag.length - 1) } : null;
      },
      expect: (js, ir) => {
        const p = ir.proxies.find((x) => x.name.endsWith(`-${tag}`))!;
        return renamePolicyPlain(js, p.name, p.name.slice(0, -tag.length - 1));
      },
      maxLines: 40,
    },
    {
      name: 'group: add member',
      cmd: (ir) => {
        const g = realGroups(ir).find((x) => !(x.value['proxies'] as string[]).includes('REJECT') && x.value['type'] === 'select');
        return g ? { op: 'set', path: [...g.path, 'proxies'], value: [...(g.value['proxies'] as string[]), 'REJECT'] } : null;
      },
      expect: (js, ir) => {
        const g = realGroups(ir).find((x) => !(x.value['proxies'] as string[]).includes('REJECT') && x.value['type'] === 'select')!;
        return setIn(js, ['proxy-groups', g.index, 'proxies'], [...(g.value['proxies'] as string[]), 'REJECT']);
      },
      maxLines: 2,
    },
    {
      name: 'group: reorder members',
      cmd: (ir) => {
        const g = realGroups(ir).find((x) => (x.value['proxies'] as string[]).length > 1);
        if (!g) return null;
        const ps = [...(g.value['proxies'] as string[])];
        ps.unshift(ps.pop()!);
        return { op: 'set', path: [...g.path, 'proxies'], value: ps };
      },
      expect: (js, ir) => {
        const g = realGroups(ir).find((x) => (x.value['proxies'] as string[]).length > 1)!;
        const ps = [...(g.value['proxies'] as string[])];
        ps.unshift(ps.pop()!);
        return setIn(js, ['proxy-groups', g.index, 'proxies'], ps);
      },
      maxLines: 4,
    },
    {
      name: 'group: remove member',
      cmd: (ir) => {
        const g = realGroups(ir).find((x) => (x.value['proxies'] as string[]).includes('REJECT') && (x.value['proxies'] as string[]).length > 1);
        return g ? { op: 'set', path: [...g.path, 'proxies'], value: (g.value['proxies'] as string[]).filter((m) => m !== 'REJECT') } : null;
      },
      expect: (js, ir) => {
        const g = realGroups(ir).find((x) => (x.value['proxies'] as string[]).includes('REJECT') && (x.value['proxies'] as string[]).length > 1)!;
        return setIn(js, ['proxy-groups', g.index, 'proxies'], (g.value['proxies'] as string[]).filter((m) => m !== 'REJECT'));
      },
      maxLines: 2,
    },
    {
      name: 'group: set interval',
      cmd: (ir) => {
        const g = ir.groups.find((x) => !x.isAlias && x.value['type'] === 'url-test');
        return g ? { op: 'set', path: [...g.path, 'interval'], value: 120 + round } : null;
      },
      expect: (js, ir) => setIn(js, ['proxy-groups', ir.groups.find((x) => !x.isAlias && x.value['type'] === 'url-test')!.index, 'interval'], 120 + round),
      maxLines: 2,
    },
    {
      name: 'rules: insert before MATCH',
      cmd: (ir) => {
        const at = ir.rules.findIndex((r) => r.parsed.type === 'MATCH');
        return { op: 'insert', path: ['rules'], index: at >= 0 ? at : ir.rules.length, value: `DOMAIN-SUFFIX,${tag}.example,DIRECT` };
      },
      expect: (js, ir) => {
        const rules = [...((js['rules'] as string[]) ?? [])];
        const at = ir.rules.findIndex((r) => r.parsed.type === 'MATCH');
        rules.splice(at >= 0 ? at : rules.length, 0, `DOMAIN-SUFFIX,${tag}.example,DIRECT`);
        return { ...js, rules };
      },
      maxLines: 1,
    },
    {
      name: 'rules: move to top',
      cmd: (ir) => {
        const i = ir.rules.findIndex((r) => r.raw.includes(`${tag}.example`));
        return i > 0 ? { op: 'move', path: ['rules'], from: i, to: 0 } : null;
      },
      expect: (js) => {
        const rules = [...(js['rules'] as string[])];
        const i = rules.findIndex((r) => r.includes(`${tag}.example`));
        const [x] = rules.splice(i, 1);
        rules.unshift(x!);
        return { ...js, rules };
      },
      maxLines: 8,
    },
    {
      name: 'rules: edit target',
      cmd: (ir) => {
        const r = ir.rules.find((x) => x.raw.includes(`${tag}.example`));
        return r ? { op: 'setRule', path: r.path, raw: `DOMAIN-SUFFIX,${tag}.example,REJECT` } : null;
      },
      expect: (js) => ({ ...js, rules: (js['rules'] as string[]).map((r) => (r.includes(`${tag}.example`) ? `DOMAIN-SUFFIX,${tag}.example,REJECT` : r)) }),
      maxLines: 2,
    },
    {
      name: 'rules: move down one',
      cmd: (ir) => {
        const i = ir.rules.findIndex((x) => x.raw.includes(`${tag}.example`));
        return i >= 0 && i + 1 < ir.rules.length - 1 ? { op: 'move', path: ['rules'], from: i, to: i + 1 } : null;
      },
      expect: (js) => {
        const rules = [...(js['rules'] as string[])];
        const i = rules.findIndex((r) => r.includes(`${tag}.example`));
        const [x] = rules.splice(i, 1);
        rules.splice(i + 1, 0, x!);
        return { ...js, rules };
      },
      maxLines: 8,
    },
    {
      name: 'rules: delete',
      cmd: (ir) => {
        const r = ir.rules.find((x) => x.raw.includes(`${tag}.example`));
        return r ? { op: 'delete', path: r.path } : null;
      },
      expect: (js) => ({ ...js, rules: (js['rules'] as string[]).filter((r) => !r.includes(`${tag}.example`)) }),
      maxLines: 6,
    },
    {
      name: 'listener: change port',
      cmd: (ir) => (ir.listeners[0] ? { op: 'set', path: [...ir.listeners[0].path, 'port'], value: free(ir, 30000 + round) } : null),
      expect: (js, ir) => setIn(js, ['listeners', 0, 'port'], free(ir, 30000 + round)),
      maxLines: 2,
    },
    {
      name: 'listener: rename',
      cmd: (ir) => (ir.listeners[0] ? { op: 'rename', kind: 'listener', from: ir.listeners[0].name, to: `${ir.listeners[0].name}-${tag}` } : null),
      expect: (js, ir) => {
        const from = ir.listeners[0]!.name;
        const out = setIn(js, ['listeners', 0, 'name'], `${from}-${tag}`);
        const fix = (r: unknown) => (typeof r === 'string' && r.startsWith('IN-NAME,') ? r.replace(`IN-NAME,${from},`, `IN-NAME,${from}-${tag},`) : r);
        if (Array.isArray(out['rules'])) out['rules'] = out['rules'].map(fix);
        return out;
      },
      maxLines: 10,
    },
    {
      name: 'global: mixed-port',
      cmd: (ir) => (ir.global['mixed-port'] !== undefined ? { op: 'set', path: ['mixed-port'], value: free(ir, 17890 + round) } : null),
      expect: (js, ir) => setIn(js, ['mixed-port'], free(ir, 17890 + round)),
      maxLines: 2,
    },
    {
      name: 'global: allow-lan',
      cmd: (ir) => ({ op: 'set', path: ['allow-lan'], value: ir.global['allow-lan'] !== true }),
      expect: (js, ir) => setIn(js, ['allow-lan'], ir.global['allow-lan'] !== true),
      maxLines: 2,
    },
    {
      name: 'add proxy',
      cmd: () => ({ op: 'addEntity', kind: 'proxy', value: { name: `node-${tag}`, type: 'socks5', server: '192.0.2.1', port: 1080, udp: true } }),
      expect: (js) => ({ ...js, proxies: [...arr(js, 'proxies'), { name: `node-${tag}`, type: 'socks5', server: '192.0.2.1', port: 1080, udp: true }] }),
      maxLines: 6,
    },
    {
      name: 'add group using the new proxy',
      cmd: () => ({ op: 'addEntity', kind: 'group', value: { name: `G-${tag}`, type: 'select', proxies: [`node-${tag}`, 'DIRECT'] } }),
      expect: (js) => ({ ...js, 'proxy-groups': [...arr(js, 'proxy-groups'), { name: `G-${tag}`, type: 'select', proxies: [`node-${tag}`, 'DIRECT'] }] }),
      maxLines: 8,
    },
    {
      name: 'rename new proxy (propagates into new group)',
      cmd: () => ({ op: 'rename', kind: 'proxy', from: `node-${tag}`, to: `node-${tag}-x` }),
      expect: (js) => renamePolicyPlain(js, `node-${tag}`, `node-${tag}-x`),
      maxLines: 4,
    },
    {
      name: 'delete new group',
      cmd: () => ({ op: 'deleteEntity', kind: 'group', name: `G-${tag}` }),
      expect: (js) => ({ ...js, 'proxy-groups': arr(js, 'proxy-groups').filter((g) => g['name'] !== `G-${tag}`) }),
      maxLines: 8,
    },
    {
      name: 'delete new proxy',
      cmd: () => ({ op: 'deleteEntity', kind: 'proxy', name: `node-${tag}-x` }),
      expect: (js) => ({ ...js, proxies: arr(js, 'proxies').filter((p) => p['name'] !== `node-${tag}-x`) }),
      maxLines: 8,
    },
    {
      name: 'rename provider',
      cmd: (ir) => (userProviders(ir)[0] ? { op: 'rename', kind: 'provider', from: userProviders(ir)[0]!.name, to: `${userProviders(ir)[0]!.name}-${tag}` } : null),
      expect: (js, ir) => {
        const from = userProviders(ir)[0]!.name;
        const to = `${from}-${tag}`;
        const pp = js['proxy-providers'] as Js;
        const renamed: Js = {};
        for (const [k, v] of Object.entries(pp)) renamed[k === from ? to : k] = v;
        const groups = arr(js, 'proxy-groups').map((g) => (Array.isArray(g['use']) ? { ...g, use: (g['use'] as string[]).map((u) => (u === from ? to : u)) } : g));
        return { ...js, 'proxy-providers': renamed, 'proxy-groups': groups };
      },
      maxLines: 6,
    },
    {
      name: 'rename rule provider',
      cmd: (ir) => (ir.ruleProviders[0] ? { op: 'rename', kind: 'ruleProvider', from: ir.ruleProviders[0].name, to: `${ir.ruleProviders[0].name}-${tag}` } : null),
      expect: (js, ir) => {
        const from = ir.ruleProviders[0]!.name;
        const to = `${from}-${tag}`;
        const rp: Js = {};
        for (const [k, v] of Object.entries(js['rule-providers'] as Js)) rp[k === from ? to : k] = v;
        const fix = (r: string) => r.replace(new RegExp(`(^|[,(])RULE-SET,${from.replace(/[-]/g, '\\-')}(?=,|\\))`), `$1RULE-SET,${to}`);
        return { ...js, 'rule-providers': rp, rules: (js['rules'] as string[]).map(fix) };
      },
      maxLines: 8,
    },
    {
      name: 'rename sub-rule',
      cmd: (ir) => (ir.subRules[0] ? { op: 'rename', kind: 'subRule', from: ir.subRules[0].name, to: `${ir.subRules[0].name}-${tag}` } : null),
      expect: (js, ir) => {
        const from = ir.subRules[0]!.name;
        const to = `${from}-${tag}`;
        const sr: Js = {};
        for (const [k, v] of Object.entries(js['sub-rules'] as Js)) sr[k === from ? to : k] = v;
        const rules = (js['rules'] as string[]).map((r) => (r.startsWith('SUB-RULE,') && r.endsWith(`,${from}`) ? r.slice(0, -from.length) + to : r));
        const listeners = arr(js, 'listeners').map((l) => (l['rule'] === from ? { ...l, rule: to } : l));
        return { ...js, 'sub-rules': sr, rules, ...(js['listeners'] ? { listeners } : {}) };
      },
      maxLines: 8,
    },
  ];
}

const fixtures = loadManifest();

describe('P1 gate: scripted edit suite', () => {
  it.each(fixtures.map((f) => [f.file, f.mihomoValid] as const))('%s', (file, mihomoValid) => {
    let text = readFixture(file);
    const baseErrors = new Set(snapshot(text).diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code}|${d.message}`));
    let ran = 0;
    for (let round = 0; ran < 60 && round < 12; round++) {
      for (const step of steps(round)) {
        if (ran >= 60) break;
        const snap = snapshot(text);
        const cmd = step.cmd(snap.ir);
        if (!cmd) continue;
        const before = plain(text);
        const next = runCommand(text, cmd);
        if (process.env.DUMP && `${round}:${step.name}` === process.env.DUMP) console.log(text + "\n=====\n" + next);
        const label = `${file} round ${round}: ${step.name}`;
        expect(plain(next), label).toEqual(resyncPlain(step.expect(before, snap.ir)));
        // Chain clones re-sync from their source nodes: each may add one changed line pair.
        const clones = [...snap.chains.managed.values()].reduce((n, m) => n + m.clones.size, 0);
        const bound = (typeof step.maxLines === 'number' ? step.maxLines : step.maxLines(snap.ir)) + 2 * clones;
        expect(changedLines(text, next), `${label}: changed lines`).toBeLessThanOrEqual(bound);
        const errs = snapshot(next)
          .diagnostics.filter((d) => d.severity === 'error')
          .map((d) => `${d.code}|${d.message}`)
          .filter((k) => !baseErrors.has(k));
        expect(errs, `${label}: new validator errors`).toEqual([]);
        if (mihomoValid && MIHOMO) expect(mihomoTest(next), `${label}: mihomo -t`).toBeNull();
        // Format invariants: BOM, line endings and final newline survive.
        expect(next.startsWith('﻿'), `${label}: BOM`).toBe(text.startsWith('﻿'));
        if (text.includes('\r\n')) expect(next.replace(/\r\n/g, '').includes('\n'), `${label}: CRLF kept`).toBe(false);
        text = next;
        ran++;
      }
    }
    expect(ran).toBeGreaterThanOrEqual(file === 'bom-no-final-newline.yaml' ? 20 : 50);
    // ~60 edits with a re-parse, validation and a mihomo -t run each: the
    // 2,883-line template takes 3-4 s locally and longer on CI runners.
  }, 120_000);
});
