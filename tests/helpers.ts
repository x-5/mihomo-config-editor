import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig, toPlain } from '../src/core/document';
import { parseRule, spliceRule } from '../src/core/rules';

export const MIHOMO = process.env['MIHOMO_BIN'];

/** Run `mihomo -t`; returns null on success or the tail of its output. */
export function mihomoTest(text: string): string | null {
  if (!MIHOMO) return null;
  const dir = mkdtempSync(join(tmpdir(), 'mihomo-t-'));
  try {
    const cfg = join(dir, 'config.yaml');
    writeFileSync(cfg, text, 'utf8');
    try {
      const out = execFileSync(MIHOMO, ['-t', '-d', dir, '-f', cfg], { encoding: 'utf8', timeout: 60_000, stdio: 'pipe' });
      return /test is successful/.test(out) ? null : out.slice(-600);
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string };
      return `${e.stdout ?? ''}${e.stderr ?? ''}`.slice(-600);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function plain(text: string): Record<string, unknown> {
  const pc = parseConfig(text);
  const js = toPlain(pc);
  if (!js) throw new Error(`does not parse: ${pc.diagnostics.map((d) => d.message).join('; ')}`);
  return js;
}

/**
 * Number of lines removed plus lines added between two texts (exact LCS on
 * the region between the common prefix and suffix).
 */
export function changedLines(a: string, b: string): number {
  const x = a.split('\n');
  const y = b.split('\n');
  let s = 0;
  while (s < x.length && s < y.length && x[s] === y[s]) s++;
  let ex = x.length;
  let ey = y.length;
  while (ex > s && ey > s && x[ex - 1] === y[ey - 1]) {
    ex--;
    ey--;
  }
  const xs = x.slice(s, ex);
  const ys = y.slice(s, ey);
  if (xs.length * ys.length > 4_000_000) return xs.length + ys.length;
  const dp: number[][] = Array.from({ length: xs.length + 1 }, () => new Array<number>(ys.length + 1).fill(0));
  for (let i = xs.length - 1; i >= 0; i--) {
    for (let j = ys.length - 1; j >= 0; j--) {
      dp[i]![j] = xs[i] === ys[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const lcs = dp[0]![0]!;
  return xs.length - lcs + (ys.length - lcs);
}

/** Expected plain config after renaming a policy (proxy or group). */
export function renamePolicyPlain(js: Record<string, unknown>, from: string, to: string): Record<string, unknown> {
  const out = structuredClone(js);
  const swap = (v: unknown) => (v === from ? to : v);
  const fixRule = (r: unknown) => {
    if (typeof r !== 'string') return r;
    const p = parseRule(r);
    if (p.type !== 'SUB-RULE' && p.target?.text === from) return spliceRule(r, [{ part: p.target, text: to }]);
    return r;
  };
  for (const g of (out['proxy-groups'] as Record<string, unknown>[] | undefined) ?? []) {
    if (g['name'] === from) g['name'] = to;
    if (Array.isArray(g['proxies'])) g['proxies'] = g['proxies'].map(swap);
    for (const k of ['default-selected', 'empty-fallback']) if (k in g) g[k] = swap(g[k]);
  }
  for (const p of (out['proxies'] as Record<string, unknown>[] | undefined) ?? []) {
    if (p['name'] === from) p['name'] = to;
    if ('dialer-proxy' in p) p['dialer-proxy'] = swap(p['dialer-proxy']);
  }
  for (const l of (out['listeners'] as Record<string, unknown>[] | undefined) ?? []) if ('proxy' in l) l['proxy'] = swap(l['proxy']);
  for (const p of Object.values((out['proxy-providers'] as Record<string, Record<string, unknown>> | undefined) ?? {})) {
    if ('proxy' in p) p['proxy'] = swap(p['proxy']);
    if ('dialer-proxy' in p) p['dialer-proxy'] = swap(p['dialer-proxy']);
    const o = p['override'] as Record<string, unknown> | undefined;
    if (o && 'dialer-proxy' in o) o['dialer-proxy'] = swap(o['dialer-proxy']);
  }
  for (const p of Object.values((out['rule-providers'] as Record<string, Record<string, unknown>> | undefined) ?? {})) if ('proxy' in p) p['proxy'] = swap(p['proxy']);
  if (Array.isArray(out['rules'])) out['rules'] = out['rules'].map(fixRule);
  const sub = out['sub-rules'] as Record<string, unknown[]> | undefined;
  if (sub) for (const k of Object.keys(sub)) sub[k] = (sub[k] ?? []).map(fixRule);
  // Names the chain compiler owns follow the rename.
  const pp = out['proxy-providers'] as Record<string, Record<string, unknown>> | undefined;
  if (pp) {
    const renamed: Record<string, Record<string, unknown>> = {};
    const keyMap = new Map<string, string>();
    for (const [k, v] of Object.entries(pp)) {
      const m = /^__chain_(.+)__via_(.+)$/.exec(k);
      let nk = k;
      if (m) {
        const g = m[1] === from ? to : m[1]!;
        const u = m[2] === from ? to : m[2]!;
        nk = `__chain_${g}__via_${u}`;
        if (Array.isArray(v['payload'])) {
          v['payload'] = (v['payload'] as Record<string, unknown>[]).map((c) => {
            const cm = /^(.+)__via_(.+)$/.exec(String(c['name']));
            if (!cm) return c;
            return { ...c, name: `${cm[1] === from ? to : cm[1]}__via_${cm[2] === from ? to : cm[2]}` };
          });
        }
      }
      keyMap.set(k, nk);
      renamed[nk] = v;
    }
    out['proxy-providers'] = renamed;
    for (const g of (out['proxy-groups'] as Record<string, unknown>[] | undefined) ?? []) {
      if (Array.isArray(g['use'])) g['use'] = (g['use'] as string[]).map((u) => keyMap.get(u) ?? u);
    }
  }
  return out;
}

export function setIn(js: Record<string, unknown>, path: (string | number)[], value: unknown): Record<string, unknown> {
  const out = structuredClone(js);
  let cur: Record<string | number, unknown> = out;
  for (const k of path.slice(0, -1)) {
    if (cur[k] === undefined || cur[k] === null) cur[k] = {};
    cur = cur[k] as Record<string | number, unknown>;
  }
  const last = path[path.length - 1]!;
  if (value === undefined) delete cur[last];
  else cur[last] = value;
  return out;
}

/** Mirror of the compiler's clone re-sync on a plain config (for expectations). */
export function resyncPlain(js: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(js);
  const proxies = new Map(((out['proxies'] as Record<string, unknown>[] | undefined) ?? []).map((p) => [p['name'] as string, p]));
  for (const [name, pr] of Object.entries((out['proxy-providers'] as Record<string, Record<string, unknown>> | undefined) ?? {})) {
    const m = /^__chain_.+__via_(.+)$/.exec(name);
    if (!m || !Array.isArray(pr['payload'])) continue;
    pr['payload'] = (pr['payload'] as Record<string, unknown>[]).map((c) => {
      const cn = String(c['name']);
      const suffix = `__via_${m[1]}`;
      const src = cn.endsWith(suffix) ? proxies.get(cn.slice(0, -suffix.length)) : undefined;
      if (!src) return c;
      const { 'dialer-proxy': _d, ...rest } = structuredClone(src);
      return { ...rest, name: cn };
    });
  }
  return out;
}
