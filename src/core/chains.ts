import { isMap, isPair, isScalar, isSeq, type Document, type YAMLMap } from 'yaml';
import { asList, type Entity, type IR } from './ir';
import { BUILTINS } from './rules';
import type { Diagnostic } from './diagnostics';
import { lineStart, resolveAlias, type Patch } from './patch';

/**
 * Proxy chaining (plan section 2, P2). A chain edge means "traffic leaving
 * downstream is dialed through upstream". The compiler never emits
 * `type: relay` or a dialer-proxy on a group:
 *
 *   A  proxy node        -> proxies[n].dialer-proxy
 *   B1 group, use: [p]   -> proxy-providers.p.override.dialer-proxy
 *                           (a managed copy p__via_<U> when p also feeds an
 *                           unchained group)
 *   B2 group, nodes      -> one generated inline provider
 *                           __chain_<G>__via_<U> holding clones <n>__via_<U>
 *
 * Generated providers carry a `# managed: ...` comment so the reverse parse
 * can recognise them; clones are re-synced from their source nodes.
 */

export const MANAGED_CHAIN = /^#\s*managed:\s*chain\s+(.+?)\s+via\s+(.+?)\s*$/;
export const MANAGED_COPY = /^#\s*managed:\s*copy of\s+(.+?)\s+for chain\s+(.+?)\s+via\s+(.+?)\s*$/;

export type ChainScenario = 'A' | 'B1' | 'B2' | 'B1+B2' | 'provider';

export interface ChainLink {
  downstream: { kind: 'proxy' | 'group' | 'provider'; name: string };
  upstream: string;
  scenario: ChainScenario;
  /** Providers the compiler owns for this link. */
  managed: string[];
}

export interface ManagedProvider {
  name: string;
  role: 'chain' | 'copy';
  group: string;
  upstream: string;
  /** For copies: the provider it copies. */
  source?: string;
  /** For chain providers: clone name -> source node name. */
  clones: Map<string, string>;
}

export interface ChainModel {
  links: ChainLink[];
  managed: Map<string, ManagedProvider>;
  notices: Diagnostic[];
}

export const cloneName = (node: string, up: string) => `${node}__via_${up}`;
export const chainProviderName = (group: string, up: string) => `__chain_${group}__via_${up}`;
export const copyProviderName = (p: string, up: string) => `${p}__via_${up}`;

/** The `# managed:` comment directly above a provider key, if any. */
function managedComment(body: string, doc: Document.Parsed, name: string): string | null {
  const pp = resolveAlias(doc, ownValue(doc.contents, 'proxy-providers'));
  if (!isMap(pp)) return null;
  const pair = pp.items.find((x) => isPair(x) && isScalar(x.key) && String(x.key.value) === name);
  const key = pair?.key as { range?: [number, number, number] } | undefined;
  if (!key?.range) return null;
  let cur = lineStart(body, key.range[0]);
  while (cur > 0) {
    const prev = lineStart(body, cur - 1);
    const line = body.slice(prev, cur).trim();
    if (!line.startsWith('#')) break;
    if (/^#\s*managed:/.test(line)) return line;
    cur = prev;
  }
  return null;
}

function ownValue(m: unknown, key: string): unknown {
  if (!isMap(m)) return undefined;
  const p = m.items.find((x) => isPair(x) && isScalar(x.key) && x.key.value === key);
  return p?.value;
}

function stripName(v: Record<string, unknown>): string {
  const { name: _n, 'dialer-proxy': _d, ...rest } = v;
  return JSON.stringify(sortKeys(rest));
}

/** A clone of a source node: same fields, its own name, no dialer-proxy (the provider override sets it). */
export function makeClone(src: Record<string, unknown>, name: string): Record<string, unknown> {
  const { 'dialer-proxy': _d, ...rest } = structuredClone(src);
  return { ...rest, name };
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) out[k] = sortKeys((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}

/** Reverse parse: YAML (through the IR) to chain links. */
export function analyzeChains(ir: IR, body: string, doc: Document.Parsed | null): ChainModel {
  const links: ChainLink[] = [];
  const notices: Diagnostic[] = [];
  const managed = new Map<string, ManagedProvider>();
  if (!doc) return { links, managed, notices };
  const proxies = new Map(ir.proxies.map((p) => [p.name, p]));

  // Recognise managed providers.
  for (const p of ir.providers) {
    const c = managedComment(body, doc, p.name);
    if (!c) {
      if (/^__chain_.+__via_.+$/.test(p.name)) {
        notices.push(info('I-CHAIN-UNMANAGED', `Provider "${p.name}" looks generated but has no "# managed:" comment, so it is treated as an ordinary provider`, p));
      }
      continue;
    }
    const mc = MANAGED_CHAIN.exec(c);
    const mcopy = MANAGED_COPY.exec(c);
    const up = String((p.value['override'] as Record<string, unknown> | undefined)?.['dialer-proxy'] ?? '');
    if (mc && p.name === chainProviderName(mc[1]!, mc[2]!) && up === mc[2] && p.value['type'] === 'inline') {
      const clones = new Map<string, string>();
      let ok = true;
      for (const item of (p.value['payload'] as Record<string, unknown>[] | undefined) ?? []) {
        const n = String(item?.['name'] ?? '');
        const suffix = `__via_${mc[2]}`;
        const src = n.endsWith(suffix) ? n.slice(0, -suffix.length) : '';
        const srcNode = proxies.get(src);
        if (!srcNode) {
          ok = false;
          notices.push(info('I-CHAIN-CLONE', `Clone "${n}" in ${p.name} has no source node "${src}"; it is kept as written`, p));
          continue;
        }
        clones.set(n, src);
        if (stripName(item) !== stripName(srcNode.value)) {
          notices.push(info('I-CHAIN-STALE', `Clone "${n}" differs from ${src}; the next edit or export re-syncs it`, p));
        }
      }
      void ok;
      managed.set(p.name, { name: p.name, role: 'chain', group: mc[1]!, upstream: mc[2]!, clones });
    } else if (mcopy && p.name === copyProviderName(mcopy[1]!, mcopy[3]!) && up === mcopy[3]) {
      managed.set(p.name, { name: p.name, role: 'copy', source: mcopy[1]!, group: mcopy[2]!, upstream: mcopy[3]!, clones: new Map() });
    } else {
      notices.push(info('I-CHAIN-UNMANAGED', `Provider "${p.name}" has a managed comment that no longer matches its name or override; it is treated as an ordinary provider`, p));
    }
  }

  // A: node edges.
  for (const p of ir.proxies) {
    const dp = p.value['dialer-proxy'];
    if (typeof dp === 'string' && dp) links.push({ downstream: { kind: 'proxy', name: p.name }, upstream: dp, scenario: 'A', managed: [] });
  }

  // B: group edges, folded from provider overrides and managed providers.
  const providerUp = (name: string): string | null => {
    const pr = ir.providers.find((x) => x.name === name);
    if (!pr) return null;
    const o = (pr.value['override'] as Record<string, unknown> | undefined)?.['dialer-proxy'];
    if (typeof o === 'string' && o) return o;
    if (pr.value['type'] === 'inline' && typeof pr.value['dialer-proxy'] === 'string') return pr.value['dialer-proxy'] as string;
    return null;
  };
  const folded = new Set<string>();
  for (const g of ir.groups) {
    const use = asList(g.value['use']);
    if (use.length === 0) continue;
    const ups = use.map(providerUp);
    const first = ups[0];
    if (!first || !ups.every((u) => u === first)) continue;
    const nodeMembers = asList(g.value['proxies']).filter((m) => proxies.has(m));
    if (nodeMembers.length) continue; // unchained node members: not a whole-group chain
    const mine = use.filter((u) => managed.get(u)?.group === g.name);
    const chainP = use.filter((u) => managed.get(u)?.role === 'chain');
    const scenario: ChainScenario = chainP.length === use.length ? 'B2' : chainP.length ? 'B1+B2' : 'B1';
    links.push({ downstream: { kind: 'group', name: g.name }, upstream: first, scenario, managed: mine });
    use.forEach((u) => folded.add(u));
  }
  // Provider edges that did not fold into a group edge.
  for (const pr of ir.providers) {
    if (folded.has(pr.name)) continue;
    const up = providerUp(pr.name);
    if (up) links.push({ downstream: { kind: 'provider', name: pr.name }, upstream: up, scenario: 'provider', managed: managed.has(pr.name) ? [pr.name] : [] });
  }
  return { links, managed, notices };
}

function info(code: string, message: string, e: Entity): Diagnostic {
  return { severity: 'info', code, message, ref: { kind: e.kind, name: e.name, index: e.index, path: e.path }, path: e.path };
}

// --------------------------------------------------------------- compile

export class ChainError extends Error {}

/** Scenario A: dial a proxy node through upstream (null removes it). */
export function chainNode(p: Patch, ir: IR, node: string, upstream: string | null) {
  const e = ir.proxies.find((x) => x.name === node);
  if (!e) throw new ChainError(`Proxy "${node}" not found`);
  if (upstream === node) throw new ChainError('E-CYCLE: a proxy cannot dial through itself');
  if (upstream === null) p.delete([...e.path, 'dialer-proxy']);
  else p.set([...e.path, 'dialer-proxy'], upstream);
}

/**
 * Scenarios B1 and B2: dial every member of a group through upstream, or
 * remove the group's chain when upstream is null. Other groups never change.
 */
export function chainGroup(p: Patch, read: () => { ir: IR; model: ChainModel }, group: string, upstream: string | null) {
  unchainGroup(p, read, group);
  if (upstream === null) return;
  let { ir } = read();
  const g = ir.groups.find((x) => x.name === group);
  if (!g) throw new ChainError(`Group "${group}" not found`);
  if (upstream === group) throw new ChainError('E-CYCLE: a group cannot dial through itself');
  const proxies = new Map(ir.proxies.map((x) => [x.name, x]));
  const groups = new Set(ir.groups.map((x) => x.name));
  const members = asList(g.value['proxies']);
  const nested = members.filter((m) => groups.has(m));
  if (nested.length) {
    throw new ChainError(`E-CHAIN-NESTED: "${group}" has group members (${nested.join(', ')}). Chain those groups instead.`);
  }
  if (g.isAlias) throw new ChainError(`"${group}" is an alias; edit the anchor instead`);
  if (members.includes(upstream)) throw new ChainError(`"${upstream}" is a member of "${group}"; pick an upstream outside the group`);
  const nodes = members.filter((m) => proxies.has(m));
  const keep = members.filter((m) => !proxies.has(m)); // built-ins stay unchained
  const use = asList(g.value['use']);
  const newUse = [...use];

  // B1: provider members.
  for (const prov of use) {
    const pr = ir.providers.find((x) => x.name === prov);
    if (!pr) continue;
    const sharedWith = ir.groups.filter((o) => o.name !== group && asList(o.value['use']).includes(prov));
    if (sharedWith.length === 0) {
      p.set([...pr.path, 'override', 'dialer-proxy'], upstream);
    } else {
      const copy = copyProviderName(prov, upstream);
      if (!ir.providers.some((x) => x.name === copy)) {
        const v = structuredClone(pr.value);
        if (typeof v['path'] === 'string') v['path'] = withSuffix(v['path'] as string, `__via_${upstream}`);
        v['override'] = { ...((v['override'] as Record<string, unknown>) ?? {}), 'dialer-proxy': upstream };
        addProvider(p, copy, v, `managed: copy of ${prov} for chain ${group} via ${upstream}`);
      }
      newUse[newUse.indexOf(prov)] = copy;
    }
    ({ ir } = read());
  }

  // B2: inline node members become clones in one generated provider.
  if (nodes.length) {
    const name = chainProviderName(group, upstream);
    const payload = nodes.map((n) => makeClone(proxies.get(n)!.value, cloneName(n, upstream)));
    addProvider(p, name, { type: 'inline', override: { 'dialer-proxy': upstream }, payload }, `managed: chain ${group} via ${upstream}`);
    newUse.push(name);
  }
  ({ ir } = read());
  const g2 = ir.groups.find((x) => x.name === group)!;
  if (JSON.stringify(newUse) !== JSON.stringify(use)) p.set([...g2.path, 'use'], newUse);
  if (nodes.length) {
    ({ ir } = read());
    const g3 = ir.groups.find((x) => x.name === group)!;
    if (keep.length) p.set([...g3.path, 'proxies'], keep);
    else p.delete([...g3.path, 'proxies']);
  }
}

/** Undo a group's B1/B2 chain: restore members, drop what the compiler owns. */
export function unchainGroup(p: Patch, read: () => { ir: IR; model: ChainModel }, group: string) {
  let { ir, model } = read();
  const g = ir.groups.find((x) => x.name === group);
  if (!g) return;
  const use = asList(g.value['use']);
  const restoredNodes: string[] = [];
  const newUse: string[] = [];
  const drop: string[] = [];
  for (const u of use) {
    const m = model.managed.get(u);
    if (m && m.role === 'chain' && m.group === group) {
      restoredNodes.push(...m.clones.values());
      drop.push(u);
    } else if (m && m.role === 'copy' && m.group === group) {
      if (m.source && !newUse.includes(m.source)) newUse.push(m.source);
      drop.push(u);
    } else {
      newUse.push(u);
      // A provider only this group uses, chained by override: remove it.
      const pr = ir.providers.find((x) => x.name === u);
      const sharedWith = ir.groups.filter((o) => o.name !== group && asList(o.value['use']).includes(u));
      const o = pr?.value['override'] as Record<string, unknown> | undefined;
      if (pr && !m && sharedWith.length === 0 && o && typeof o['dialer-proxy'] === 'string') {
        const folded = model.links.some((l) => l.downstream.kind === 'group' && l.downstream.name === group);
        if (folded) {
          if (Object.keys(o).length === 1) p.delete([...pr.path, 'override']);
          else p.delete([...pr.path, 'override', 'dialer-proxy']);
          ({ ir, model } = read());
        }
      }
    }
  }
  if (drop.length === 0 && restoredNodes.length === 0) return;
  ({ ir, model } = read());
  const gg = ir.groups.find((x) => x.name === group)!;
  const members = asList(gg.value['proxies']);
  const nextMembers = [...restoredNodes.filter((n) => !members.includes(n)), ...members];
  if (nextMembers.length && JSON.stringify(nextMembers) !== JSON.stringify(members)) p.set([...gg.path, 'proxies'], nextMembers);
  ({ ir, model } = read());
  const g2 = ir.groups.find((x) => x.name === group)!;
  if (newUse.length) p.set([...g2.path, 'use'], newUse);
  else p.delete([...g2.path, 'use']);
  for (const d of drop) {
    ({ ir, model } = read());
    const stillUsed = ir.groups.some((o) => asList(o.value['use']).includes(d));
    if (!stillUsed) removeProvider(p, d);
  }
}

function withSuffix(path: string, suffix: string): string {
  const m = /^(.*?)(\.[A-Za-z0-9]+)?$/.exec(path)!;
  return `${m[1]}${suffix}${m[2] ?? ''}`;
}

/** Add a provider with a `# managed:` comment line directly above its key. */
export function addProvider(p: Patch, name: string, value: Record<string, unknown>, comment: string) {
  const exists = p.node(['proxy-providers']);
  if (exists === null) p.set(['proxy-providers'], { [name]: value });
  else p.set(['proxy-providers', name], value);
  p.insertCommentAbove(['proxy-providers', name], comment);
}

/** Remove a provider and its `# managed:` comment. */
export function removeProvider(p: Patch, name: string) {
  p.removeCommentAbove(['proxy-providers', name], /^#\s*managed:/);
  const pp = resolveAlias(p.doc, p.node(['proxy-providers']));
  if (isMap(pp) && pp.items.length === 1) p.delete(['proxy-providers']);
  else p.delete(['proxy-providers', name]);
}

/**
 * Re-sync every clone in managed chain providers from its source node, so
 * editing a node also updates its chained copies. Returns true when it
 * changed anything.
 */
export function resyncClones(p: Patch, read: () => { ir: IR; model: ChainModel }): boolean {
  let changed = false;
  let { ir, model } = read();
  for (const m of model.managed.values()) {
    if (m.role !== 'chain') continue;
    const pr = ir.providers.find((x) => x.name === m.name);
    const payload = (pr?.value['payload'] as Record<string, unknown>[] | undefined) ?? [];
    for (let i = 0; i < payload.length; i++) {
      const cn = String(payload[i]?.['name'] ?? '');
      const src = m.clones.get(cn);
      const node = src ? ir.proxies.find((x) => x.name === src) : undefined;
      if (!node) continue;
      const want = makeClone(node.value, cn);
      if (stripName(payload[i]!) === stripName(want)) continue;
      p.set(['proxy-providers', m.name, 'payload', i], want);
      changed = true;
      ({ ir, model } = read());
    }
  }
  return changed;
}

/** Rewrite managed names and comments after a rename (group, node or upstream). */
export function renameInManaged(p: Patch, model: ChainModel, kind: 'proxy' | 'group', from: string, to: string) {
  for (const m of [...model.managed.values()]) {
    let group = m.group;
    let up = m.upstream;
    const source = m.source;
    if (kind === 'group' && group === from) group = to;
    if (up === from) up = to;
    if (kind === 'proxy') {
      // Clone names follow their source node.
      const pp = resolveAlias(p.doc, p.node(['proxy-providers', m.name, 'payload']));
      if (isSeq(pp) && m.role === 'chain') {
        const edits: { node: import('yaml').Scalar; value: string }[] = [];
        for (const it of pp.items) {
          const nn = resolveAlias(p.doc, it);
          if (!isMap(nn)) continue;
          const nameNode = (nn as YAMLMap).items.find((x) => isPair(x) && isScalar(x.key) && x.key.value === 'name')?.value;
          if (!isScalar(nameNode)) continue;
          const cn = String(nameNode.value);
          const src = m.clones.get(cn);
          if (src === undefined) continue;
          const nsrc = src === from ? to : src;
          const want = cloneName(nsrc, up);
          if (want !== cn) edits.push({ node: nameNode, value: want });
        }
        if (edits.length) p.replaceScalars(edits);
      }
    }
    const newName = m.role === 'chain' ? chainProviderName(group, up) : copyProviderName(source!, up);
    const comment = m.role === 'chain' ? `managed: chain ${group} via ${up}` : `managed: copy of ${source} for chain ${group} via ${up}`;
    if (group !== m.group || up !== m.upstream) {
      p.removeCommentAbove(['proxy-providers', m.name], /^#\s*managed:/);
      p.insertCommentAbove(['proxy-providers', m.name], comment);
    }
    if (newName !== m.name) {
      // Rename the provider key and its use: references.
      const sites: { node: import('yaml').Scalar; value: string }[] = [];
      const pp = resolveAlias(p.doc, p.node(['proxy-providers']));
      if (isMap(pp)) {
        const pair = pp.items.find((x) => isPair(x) && isScalar(x.key) && String(x.key.value) === m.name);
        if (pair && isScalar(pair.key)) sites.push({ node: pair.key, value: newName });
      }
      const groupsSeq = resolveAlias(p.doc, p.node(['proxy-groups']));
      if (isSeq(groupsSeq)) {
        for (const gi of groupsSeq.items) {
          const gm = resolveAlias(p.doc, gi);
          if (!isMap(gm)) continue;
          const useNode = resolveAlias(p.doc, (gm as YAMLMap).items.find((x) => isPair(x) && isScalar(x.key) && x.key.value === 'use')?.value);
          if (isSeq(useNode)) for (const u of useNode.items) if (isScalar(u) && u.value === m.name) sites.push({ node: u, value: newName });
        }
      }
      p.replaceScalars(sites);
    }
  }
}

// ------------------------------------------------------------ validation

/** Chain checks from the matrix: E-CYCLE (dialer graph), chain warnings. */
export function validateChains(ir: IR, model: ChainModel): Diagnostic[] {
  const out: Diagnostic[] = [...model.notices];
  const proxies = new Map(ir.proxies.map((p) => [p.name, p]));
  const groups = new Map(ir.groups.map((g) => [g.name, g]));
  const providers = new Map(ir.providers.map((p) => [p.name, p]));
  const d = (severity: 'error' | 'warning', code: string, message: string, e: Entity, field?: string, quickFix?: Diagnostic['quickFix']): Diagnostic => ({
    severity,
    code,
    message,
    ref: { kind: e.kind, name: e.name, index: e.index, path: e.path },
    field,
    path: field ? [...e.path, ...field.split('.')] : e.path,
    quickFix,
  });

  // Upstream of each node: own dialer-proxy, else its provider's override.
  const providerUp = (pr: Entity): string | null => {
    const o = (pr.value['override'] as Record<string, unknown> | undefined)?.['dialer-proxy'];
    if (typeof o === 'string' && o) return o;
    if (pr.value['type'] === 'inline' && typeof pr.value['dialer-proxy'] === 'string') return pr.value['dialer-proxy'] as string;
    return null;
  };
  const inlineNodes = new Map<string, { node: Record<string, unknown>; provider: Entity }>();
  for (const pr of ir.providers) {
    for (const n of (pr.value['payload'] as Record<string, unknown>[] | undefined) ?? []) {
      if (n && typeof n === 'object' && typeof n['name'] === 'string') inlineNodes.set(n['name'] as string, { node: n, provider: pr });
    }
  }
  const nodeUp = (name: string): string | null => {
    const p = proxies.get(name);
    if (p) return typeof p.value['dialer-proxy'] === 'string' ? (p.value['dialer-proxy'] as string) : null;
    const inl = inlineNodes.get(name);
    if (inl) return providerUp(inl.provider) ?? (typeof inl.node['dialer-proxy'] === 'string' ? (inl.node['dialer-proxy'] as string) : null);
    return null;
  };
  const groupMembers = (g: Entity): string[] => {
    const out2 = asList(g.value['proxies']).filter((m) => !BUILTINS.has(m));
    for (const u of asList(g.value['use'])) {
      const pr = providers.get(u);
      for (const n of (pr?.value['payload'] as Record<string, unknown>[] | undefined) ?? []) if (typeof n?.['name'] === 'string') out2.push(n['name'] as string);
    }
    return out2;
  };

  // ---- E-CYCLE over the combined dial graph (node -> upstream, group -> members).
  const graph = new Map<string, string[]>();
  const nodes = [...proxies.keys(), ...inlineNodes.keys()];
  for (const n of nodes) {
    const up = nodeUp(n);
    graph.set(`n:${n}`, up ? [groups.has(up) ? `g:${up}` : `n:${up}`] : []);
  }
  for (const g of ir.groups) graph.set(`g:${g.name}`, groupMembers(g).map((m) => (groups.has(m) ? `g:${m}` : `n:${m}`)));
  const sccs = tarjan(graph).filter((c) => c.some((x) => x.startsWith('n:')));
  for (const c of sccs) {
    const first = c.find((x) => x.startsWith('n:'))!.slice(2);
    const e = proxies.get(first) ?? inlineNodes.get(first)?.provider;
    if (!e) continue;
    const pretty = [...c, c[0]!].map((x) => x.slice(2)).join(' → ');
    out.push(d('error', 'E-CYCLE', `dialer-proxy chain loops: ${pretty}`, e, proxies.has(first) ? 'dialer-proxy' : undefined));
  }
  const cyclic = new Set(sccs.flat());

  // Hops of a node, following upstreams (through groups: the deepest member).
  const depth = (name: string, seen = new Set<string>()): number => {
    if (seen.has(name) || cyclic.has(`n:${name}`)) return 1;
    seen.add(name);
    const up = nodeUp(name);
    if (!up) return 1;
    if (BUILTINS.has(up)) return 1;
    const g = groups.get(up);
    if (g) return 1 + Math.max(1, ...groupMembers(g).map((m) => (groups.has(m) ? 1 : depth(m, new Set(seen)))));
    return 1 + depth(up, seen);
  };

  for (const p of ir.proxies) {
    const up = nodeUp(p.name);
    if (!up) continue;
    const hops = depth(p.name);
    if (hops > 3) out.push(d('warning', 'W-CHAIN-DEPTH', `"${p.name}" is ${hops} hops deep; chains longer than 3 hops get slow and fragile`, p, 'dialer-proxy'));
    if (p.value['udp'] === true) {
      const hopNodes = groups.has(up) ? groupMembers(groups.get(up)!) : [up];
      const bad = hopNodes.filter((h) => !carriesUdp(proxies.get(h)?.value ?? inlineNodes.get(h)?.node));
      if (bad.length) out.push(d('warning', 'W-CHAIN-UDP', `"${p.name}" has udp: true but its hop ${bad.join(', ')} cannot carry UDP`, p, 'udp'));
    }
  }

  // ---- Group checks.
  for (const g of ir.groups) {
    const type = String(g.value['type'] ?? '');
    const members = groupMembers(g);
    const chained = members.filter((m) => nodeUp(m) !== null);
    if (['url-test', 'fallback', 'load-balance'].includes(type) && chained.length) {
      out.push(d('warning', 'W-HEALTH-CHAIN', `${type} group "${g.name}" health-checks through chains (${chained.slice(0, 3).join(', ')}${chained.length > 3 ? '…' : ''}): probes cross every hop, latency stacks, and one failing hop flaps the group`, g));
    }
    // W-CLONE-INCLUDE: include-all pulls in providers the compiler generated for others.
    if (g.value['include-all'] === true || g.value['include-all-providers'] === true) {
      const foreign = [...model.managed.values()].filter((m) => m.group !== g.name);
      const ex = String(g.value['exclude-filter'] ?? '');
      const excluded = ex.split('`').some((r) => r && safeTest(r, '__via_'));
      if (foreign.length && !excluded) {
        const next = ex ? `${ex}\`__via_` : '__via_';
        out.push(
          d('warning', 'W-CLONE-INCLUDE', `"${g.name}" includes all providers, so it also pulls in chain clones from ${foreign.map((m) => m.name).join(', ')}`, g, 'exclude-filter', {
            label: 'Exclude __via_ clones',
            command: { op: 'set', path: [...g.path, 'exclude-filter'], value: next, label: `Exclude chain clones from ${g.name}` },
          }),
        );
      }
    }
    // W-CHAIN-FILTER: the chained group's own filters drop its clones.
    const mine = asList(g.value['use']).map((u) => model.managed.get(u)).filter((m) => m && m.group === g.name && m.role === 'chain');
    if (mine.length) {
      const clones = mine.flatMap((m) => [...m!.clones.keys()]);
      const lost = clones.filter((c) => !passesFilters(g.value, c, inlineNodes.get(c)?.node));
      if (lost.length) out.push(d('warning', 'W-CHAIN-FILTER', `The filters of "${g.name}" drop chained members: ${lost.join(', ')}`, g, 'filter'));
    }
    if (asList(g.value['use']).some((u) => model.managed.get(u)?.role === 'copy' && providers.get(u)?.value['type'] === 'http')) {
      out.push(d('warning', 'W-DOUBLE-DOWNLOAD', `"${g.name}" uses a copied provider for its chain, so that subscription downloads twice`, g, 'use'));
    }
  }

  // Provider health checks across chains.
  for (const pr of ir.providers) {
    const hc = pr.value['health-check'] as Record<string, unknown> | undefined;
    if (hc?.['enable'] === true && providerUp(pr)) {
      out.push(d('warning', 'W-HEALTH-CHAIN', `Provider "${pr.name}" health-checks through ${providerUp(pr)}; probes cross every hop`, pr, 'health-check.enable'));
    }
  }
  return out;
}

const UDP_NATIVE = new Set(['hysteria', 'hysteria2', 'tuic', 'wireguard', 'direct']);

function carriesUdp(node: Record<string, unknown> | undefined): boolean {
  if (!node) return true; // unknown (provider-supplied): do not guess
  const type = String(node['type'] ?? '');
  if (type === 'http') return false;
  if (UDP_NATIVE.has(type)) return true;
  return node['udp'] === true;
}

function safeTest(re: string, s: string): boolean {
  try {
    return new RegExp(re.replace(/^\(\?i\)/, ''), re.startsWith('(?i)') ? 'i' : '').test(s);
  } catch {
    return false;
  }
}

/** mihomo group filters: keep when any filter matches, drop when any exclude-filter matches. */
function passesFilters(g: Record<string, unknown>, name: string, node: Record<string, unknown> | undefined): boolean {
  const f = String(g['filter'] ?? '');
  if (f && !f.split('`').some((r) => r && safeTest(r, name))) return false;
  const ex = String(g['exclude-filter'] ?? '');
  if (ex && ex.split('`').some((r) => r && safeTest(r, name))) return false;
  const et = String(g['exclude-type'] ?? '');
  if (et && node) {
    const t = adapterType(String(node['type'] ?? ''));
    if (et.split('|').some((x) => x.trim().toLowerCase() === t.toLowerCase())) return false;
  }
  return true;
}

function adapterType(t: string): string {
  const m: Record<string, string> = { ss: 'Shadowsocks', ssr: 'ShadowsocksR', socks5: 'Socks5', http: 'Http', vmess: 'Vmess', vless: 'Vless', trojan: 'Trojan', hysteria2: 'Hysteria2', tuic: 'Tuic', wireguard: 'WireGuard', snell: 'Snell' };
  return m[t] ?? t;
}

function tarjan(graph: Map<string, string[]>): string[][] {
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const out: string[][] = [];
  const strong = (v: string) => {
    idx.set(v, index);
    low.set(v, index++);
    stack.push(v);
    on.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!graph.has(w)) continue;
      if (!idx.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        on.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1 || (graph.get(v) ?? []).includes(v)) out.push(comp.reverse());
    }
  };
  for (const v of graph.keys()) if (!idx.has(v)) strong(v);
  return out;
}

// -------------------------------------------------------------- migrations

/**
 * Rewrite a legacy `type: relay` group as dialer-proxy hops: each member
 * dials through the one before it, and the group becomes a select group of
 * the exit. Returns the nodes whose dialer-proxy was set.
 */
export function migrateRelay(p: Patch, ir: IR, group: string): string[] {
  const g = ir.groups.find((x) => x.name === group);
  if (!g) throw new ChainError(`Group "${group}" not found`);
  const members = asList(g.value['proxies']).filter((m) => m !== 'DIRECT');
  if (members.length < 2) throw new ChainError(`Relay group "${group}" needs at least two members to migrate`);
  const proxies = new Map(ir.proxies.map((x) => [x.name, x]));
  const later = members.slice(1);
  const notNodes = later.filter((m) => !proxies.has(m));
  if (notNodes.length) throw new ChainError(`Cannot migrate "${group}": ${notNodes.join(', ')} must be proxy nodes (only the first hop may be a group)`);
  for (let i = 1; i < members.length; i++) {
    const cur = proxies.get(members[i]!)!;
    const existing = cur.value['dialer-proxy'];
    if (existing !== undefined && existing !== members[i - 1]) {
      throw new ChainError(`Cannot migrate "${group}": ${cur.name} already dials through ${String(existing)}`);
    }
  }
  const touched: string[] = [];
  for (let i = 1; i < members.length; i++) {
    const cur = proxies.get(members[i]!)!;
    if (cur.value['dialer-proxy'] !== members[i - 1]) {
      p.set([...cur.path, 'dialer-proxy'], members[i - 1]);
      touched.push(cur.name);
    }
  }
  p.set([...g.path, 'type'], 'select');
  p.set([...g.path, 'proxies'], [members[members.length - 1]]);
  return touched;
}
