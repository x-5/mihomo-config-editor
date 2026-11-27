import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { runCommand, type Command } from '../src/core/commands';
import { snapshot } from '../src/state/store';
import { Patch } from '../src/core/patch';
import { FIXTURE_DIR, readFixture } from './fixtures';
import { MIHOMO, mihomoTest } from './helpers';

/**
 * P2 gate: golden tests per scenario, reverseParse(compile(spec)) = spec,
 * exports pass `mihomo -t`, and a runtime check boots mihomo and reads
 * GET /proxies to confirm each node's dialer-proxy.
 */

const GOLDEN = join(FIXTURE_DIR, 'golden');
const UPDATE = process.env['UPDATE_GOLDEN'] === '1';

interface Case {
  name: string;
  fixture: string;
  ops: Command[];
}

const CASES: Case[] = [
  { name: 'A-node-new', fixture: 'chain-node.yaml', ops: [{ op: 'chainNode', node: 'exit-us', upstream: 'hop-1' }] },
  { name: 'A-node-remove', fixture: 'chain-node.yaml', ops: [{ op: 'chainNode', node: 'exit-jp', upstream: null }] },
  { name: 'B1-shared-provider-copy', fixture: 'chain-provider.yaml', ops: [{ op: 'chainGroup', group: 'Streaming', upstream: 'hop' }] },
  { name: 'B1-own-provider-override', fixture: 'chain-provider.yaml', ops: [{ op: 'chainGroup', group: 'Backup', upstream: 'hop' }] },
  { name: 'B2-inline-clones', fixture: 'chain-inline-shared.yaml', ops: [{ op: 'chainGroup', group: 'HK-Chained', upstream: 'hop' }] },
  {
    name: 'B2-edit-source-resyncs-clone',
    fixture: 'chain-inline-shared.yaml',
    ops: [
      { op: 'chainGroup', group: 'HK-Chained', upstream: 'hop' },
      { op: 'set', path: ['proxies', 1, 'port'], value: 8443 },
      { op: 'rename', kind: 'proxy', from: 'hk-2', to: 'hk-02' },
    ],
  },
  {
    name: 'B2-rechain-other-upstream',
    fixture: 'chain-inline-shared.yaml',
    ops: [
      { op: 'chainGroup', group: 'HK-Chained', upstream: 'hop' },
      { op: 'chainGroup', group: 'HK-Chained', upstream: 'HK-Direct' },
    ],
  },
  { name: 'B2-unchain-restores', fixture: 'chain-inline-shared.yaml', ops: [{ op: 'chainGroup', group: 'HK-Chained', upstream: 'hop' }, { op: 'chainGroup', group: 'HK-Chained', upstream: null }] },
  { name: 'relay-migration', fixture: 'relay-legacy.yaml', ops: [{ op: 'migrateRelay', group: 'Relay' }] },
];

function apply(text: string, ops: Command[]): string {
  return ops.reduce((t, op) => runCommand(t, op), text);
}

const links = (text: string) =>
  snapshot(text)
    .chains.links.map((l) => `${l.downstream.kind}:${l.downstream.name} via ${l.upstream}`)
    .sort();

describe('P2 gate: golden compile output per scenario', () => {
  it.each(CASES.map((c) => [c.name, c] as const))('%s', (_n, c) => {
    const out = apply(readFixture(c.fixture), c.ops);
    const file = join(GOLDEN, `${c.name}.yaml`);
    if (UPDATE || !existsSync(file)) writeFileSync(file, out);
    expect(out).toBe(readFileSync(file, 'utf8'));
    const errors = snapshot(out).diagnostics.filter((d) => d.severity === 'error');
    expect(errors).toEqual([]);
    if (MIHOMO) expect(mihomoTest(out)).toBeNull();
  }, 60_000);
});

describe('P2: chains are reversible', () => {
  it.each([
    ['chain-inline-shared.yaml', 'HK-Chained', 'hop'],
    ['chain-provider.yaml', 'Streaming', 'hop'],
    ['chain-provider.yaml', 'Backup', 'hop'],
    ['providers-chains.yaml', 'Regional', 'hop-sg'],
  ])('%s: chain %s via %s, then unchain, restores the bytes', (fixture, group, up) => {
    const text = readFixture(fixture);
    const chained = runCommand(text, { op: 'chainGroup', group, upstream: up });
    expect(chained).not.toBe(text);
    expect(links(chained)).toContain(`group:${group} via ${up}`);
    expect(runCommand(chained, { op: 'chainGroup', group, upstream: null })).toBe(text);
  }, 30_000);

  it('an upstream inside the group is refused', () => {
    expect(() => runCommand(readFixture('chain-inline-shared.yaml'), { op: 'chainGroup', group: 'HK-Chained', upstream: 'hk-1' })).toThrow(/member/);
  });

  it('nested groups are refused with E-CHAIN-NESTED', () => {
    expect(() => runCommand(readFixture('chain-inline-shared.yaml'), { op: 'chainGroup', group: 'Proxy', upstream: 'hop' })).toThrow(/E-CHAIN-NESTED/);
  });

  // reverseParse(compile(spec)) = spec over random chain specs.
  it.each(['chain-node.yaml', 'chain-provider.yaml', 'chain-inline-shared.yaml', 'basic.yaml'])('%s: random chain specs survive the reverse parse', (fixture) => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    let text = readFixture(fixture);
    const spec = new Map<string, string>(links(text).map((l) => [l.split(' via ')[0]!, l.split(' via ')[1]!]));
    for (let i = 0; i < 12; i++) {
      const snap = snapshot(text);
      const proxies = snap.ir.proxies.map((p) => p.name);
      // Upstreams are nodes with no chain of their own and not chained through: no loops.
      const free = proxies.filter((n) => !spec.has(`proxy:${n}`));
      const chainable = snap.ir.groups.filter((g) => !(g.value['proxies'] as string[] | undefined)?.some((m) => snap.ir.groups.some((x) => x.name === m)));
      const pick = rnd(3);
      if (pick < 2 && chainable.length) {
        const g = chainable[rnd(chainable.length)]!;
        const members = new Set([...((g.value['proxies'] as string[] | undefined) ?? [])]);
        const ups = free.filter((n) => !members.has(n) && !spec.has(`proxy:${n}`));
        const up = rnd(4) === 0 || ups.length === 0 ? null : ups[rnd(ups.length)]!;
        text = runCommand(text, { op: 'chainGroup', group: g.name, upstream: up });
        if (up) spec.set(`group:${g.name}`, up);
        else spec.delete(`group:${g.name}`);
        // Providers that folded into this group are no longer separate links.
        for (const k of [...spec.keys()]) if (k.startsWith('provider:')) spec.delete(k);
        for (const l of links(text)) if (l.startsWith('provider:')) spec.set(l.split(' via ')[0]!, l.split(' via ')[1]!);
      } else {
        const n = proxies[rnd(proxies.length)]!;
        const usedAsUp = [...spec.values()].includes(n);
        const ups = proxies.filter((x) => x !== n && !spec.has(`proxy:${x}`));
        const up = usedAsUp || rnd(4) === 0 || ups.length === 0 ? null : ups[rnd(ups.length)]!;
        text = runCommand(text, { op: 'chainNode', node: n, upstream: up });
        if (up) spec.set(`proxy:${n}`, up);
        else spec.delete(`proxy:${n}`);
      }
      const want = [...spec].map(([k, v]) => `${k} via ${v}`).sort();
      expect(links(text), `step ${i}`).toEqual(want);
      const errors = snapshot(text).diagnostics.filter((d) => d.severity === 'error');
      expect(errors, `step ${i}`).toEqual([]);
      if (MIHOMO) expect(mihomoTest(text), `step ${i}`).toBeNull();
    }
  }, 120_000);
});

// ------------------------------------------------------- runtime check

async function bootAndRead(text: string): Promise<{ proxies: Record<string, { 'dialer-proxy'?: string; all?: string[] }> }> {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const p = new Patch(text);
  p.set(['external-controller'], `127.0.0.1:${port}`);
  if (p.node(['mixed-port']) !== null) p.set(['mixed-port'], 0);
  const dir = mkdtempSync(join(tmpdir(), 'mihomo-run-'));
  writeFileSync(join(dir, 'config.yaml'), p.text);
  const child = spawn(MIHOMO!, ['-d', dir, '-f', join(dir, 'config.yaml')], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/proxies`);
        if (!r.ok) throw new Error('not ready');
        const top = (await r.json()) as { proxies: Record<string, { 'dialer-proxy'?: string; all?: string[] }> };
        // Provider nodes are listed under /providers/proxies, not /proxies.
        const pr = (await (await fetch(`http://127.0.0.1:${port}/providers/proxies`)).json()) as {
          providers: Record<string, { proxies: { name: string; 'dialer-proxy'?: string }[] }>;
        };
        for (const prov of Object.values(pr.providers)) for (const x of prov.proxies) top.proxies[x.name] ??= x;
        return top;
      } catch {
        /* not up yet */
      }
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error('mihomo did not start');
  } finally {
    child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(!MIHOMO)('P2 gate: mihomo reports the compiled dialer-proxy at runtime', () => {
  it.each(CASES.map((c) => [c.name, c] as const))('%s', async (_n, c) => {
    const out = apply(readFixture(c.fixture), c.ops);
    const snap = snapshot(out);
    const { proxies } = await bootAndRead(out);
    for (const l of snap.chains.links) {
      if (l.downstream.kind === 'proxy') {
        expect(proxies[l.downstream.name]?.['dialer-proxy'], l.downstream.name).toBe(l.upstream);
      } else if (l.downstream.kind === 'group') {
        // Remote (http) providers have no nodes offline; inline ones must all dial through upstream.
        const members = (proxies[l.downstream.name]?.all ?? []).filter((m) => !['DIRECT', 'REJECT', 'COMPATIBLE'].includes(m));
        for (const m of members) expect(proxies[m]?.['dialer-proxy'], `${l.downstream.name} member ${m}`).toBe(l.upstream);
      }
    }
    // Every node the reverse parse says is unchained really is.
    for (const p of snap.ir.proxies) {
      if (!snap.chains.links.some((l) => l.downstream.kind === 'proxy' && l.downstream.name === p.name)) {
        expect(proxies[p.name]?.['dialer-proxy'] ?? '', p.name).toBe('');
      }
    }
  }, 30_000);
});

void execFileSync;
