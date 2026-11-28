import { asList, type EntityKind, type IR, type RuleEntry } from './ir';
import { BUILTINS } from './rules';
import { inboundsOf, matchRule, groupCandidates } from './simulate';

/**
 * Traffic-flow topology (plan section 4): a strict left-to-right layered
 * graph. Columns: inbounds, rule blocks, groups (one column per nesting
 * depth), hops (one per chain depth), exits. Positions come from ELK with
 * the column fixed per node; this module only builds the graph.
 */

export type TKind = 'inbound' | 'rules' | 'subRule' | 'group' | 'proxy' | 'hopGroup' | 'provider' | 'stack' | 'builtin' | 'cycle';

export interface TNode {
  id: string;
  kind: TKind;
  label: string;
  sub?: string;
  column: number;
  /** Entity to open in the drawer. */
  ref?: { kind: EntityKind; name: string };
  /** Rule indexes in a block (rules[] or a sub-rule set). */
  rules?: { set: string | null; indexes: number[] };
  /** Fold this node belongs to or controls. */
  fold?: string;
  folded?: boolean;
  count?: number;
  /** A chain node: has or is a dialer-proxy hop. */
  chain?: boolean;
}

export interface TEdge {
  id: string;
  source: string;
  target: string;
  kind: 'route' | 'member' | 'hop' | 'provider';
}

export type Perspective = { kind: 'full' } | { kind: 'inbound'; id: string } | { kind: 'rule' } | { kind: 'chain' };

export interface TGraph {
  nodes: TNode[];
  edges: TEdge[];
  columns: string[];
  /** Rule (set:index) -> block node id, to highlight a simulator match. */
  ruleBlock: Map<string, string>;
  /** Folds that exist in this config (closed unless opened). */
  folds: Map<string, { label: string; size: number }>;
  hash: string;
}

export interface BuildOptions {
  perspective?: Perspective;
  /** Folds the user opened, oldest first. */
  open?: Set<string>;
  /** Above this many nodes the largest opened folds close again (the last one opened stays open). */
  maxNodes?: number;
  /** Group leaf members above this fold into stacks. */
  stackThreshold?: number;
}

const STACK_AT = 24;
export const MAX_VISIBLE = 150;

/**
 * Build with the folding threshold: over maxNodes visible nodes, the
 * largest opened folds close again, except the one opened last.
 */
export function buildTopology(ir: IR, opts: BuildOptions = {}): TGraph & { closed: string[] } {
  const max = opts.maxNodes ?? MAX_VISIBLE;
  let open = [...(opts.open ?? [])];
  const closed: string[] = [];
  for (;;) {
    const g = buildOnce(ir, { ...opts, open: new Set(open) });
    if (g.nodes.length <= max || open.length <= 1) return { ...g, closed };
    const keep = open[open.length - 1];
    const victim = open.filter((o) => o !== keep).sort((a, b) => (g.folds.get(b)?.size ?? 0) - (g.folds.get(a)?.size ?? 0))[0]!;
    open = open.filter((o) => o !== victim);
    closed.push(victim);
  }
}

function buildOnce(ir: IR, opts: BuildOptions = {}): TGraph {
  const perspective = opts.perspective ?? { kind: 'full' };
  const open = opts.open ?? new Set<string>();
  const stackAt = opts.stackThreshold ?? STACK_AT;
  const nodes = new Map<string, TNode>();
  const edges = new Map<string, TEdge>();
  const ruleBlock = new Map<string, string>();
  const folds = new Map<string, { label: string; size: number }>();
  const addEdge = (source: string, target: string, kind: TEdge['kind']) => {
    if (source === target) return;
    const id = `${source}>${target}`;
    if (!edges.has(id)) edges.set(id, { id, source, target, kind });
  };

  const proxies = new Map(ir.proxies.map((p) => [p.name, p]));
  const groups = new Map(ir.groups.map((g) => [g.name, g]));
  const providers = new Map(ir.providers.map((p) => [p.name, p]));

  // ---- cycles: collapse SCCs of the group graph and the dial graph.
  const cycleOf = new Map<string, string>();
  const groupGraph = new Map<string, string[]>();
  for (const g of ir.groups) groupGraph.set(`g:${g.name}`, asList(g.value['proxies']).filter((m) => groups.has(m)).map((m) => `g:${m}`));
  const dialGraph = new Map<string, string[]>();
  for (const p of ir.proxies) {
    const up = p.value['dialer-proxy'];
    dialGraph.set(`p:${p.name}`, typeof up === 'string' && proxies.has(up) ? [`p:${up}`] : []);
  }
  let ci = 0;
  for (const scc of [...sccs(groupGraph), ...sccs(dialGraph)]) {
    const id = `cy:${ci++}`;
    for (const m of scc) cycleOf.set(m, id);
    nodes.set(id, { id, kind: 'cycle', label: 'Loop', sub: scc.map((x) => x.slice(2)).join(' → '), column: 0 });
  }
  const nid = (id: string) => cycleOf.get(id) ?? id;

  // ---- policy node ids.
  const policyId = (name: string): string => {
    if (BUILTINS.has(name)) return `b:${name}`;
    if (groups.has(name)) return nid(`g:${name}`);
    if (proxies.has(name)) return nid(`p:${name}`);
    for (const pr of ir.providers) {
      if (((pr.value['payload'] as Record<string, unknown>[] | undefined) ?? []).some((n) => n?.['name'] === name)) return `pv:${pr.name}`;
    }
    return `b:${name}`; // dangling: drawn as an exit so the E-REF is visible
  };

  // ---- chain ranks (hops after a node) for hop columns.
  const providerUp = (name: string): string | null => {
    const pr = providers.get(name);
    const o = (pr?.value['override'] as Record<string, unknown> | undefined)?.['dialer-proxy'];
    if (typeof o === 'string' && o) return o;
    if (pr?.value['type'] === 'inline' && typeof pr.value['dialer-proxy'] === 'string') return pr.value['dialer-proxy'] as string;
    return null;
  };
  const rankMemo = new Map<string, number>();
  const rank = (name: string, seen = new Set<string>()): number => {
    if (rankMemo.has(name)) return rankMemo.get(name)!;
    if (seen.has(name)) return 0;
    seen.add(name);
    let r = 0;
    const p = proxies.get(name);
    const up = p ? (typeof p.value['dialer-proxy'] === 'string' ? (p.value['dialer-proxy'] as string) : null) : null;
    if (up && !cycleOf.has(`p:${name}`)) r = 1 + upRank(up, seen);
    rankMemo.set(name, r);
    return r;
  };
  const upRank = (up: string, seen: Set<string>): number => {
    const g = groups.get(up);
    if (g) return 1 + Math.max(0, ...asList(g.value['proxies']).filter((m) => proxies.has(m)).map((m) => rank(m, new Set(seen))));
    if (proxies.has(up)) return rank(up, seen);
    return 0;
  };
  const provRank = (name: string) => {
    const up = providerUp(name);
    return up ? 1 + upRank(up, new Set()) : 0;
  };
  let maxRank = 0;
  for (const p of ir.proxies) maxRank = Math.max(maxRank, rank(p.name));
  for (const pr of ir.providers) maxRank = Math.max(maxRank, provRank(pr.name));

  // ---- group depth (longest path from a root group).
  const depth = new Map<string, number>();
  const visitDepth = (name: string, d: number, stack: Set<string>) => {
    if (stack.has(name) || (depth.get(name) ?? -1) >= d) return;
    depth.set(name, d);
    stack.add(name);
    const g = groups.get(name)!;
    for (const m of asList(g.value['proxies'])) if (groups.has(m) && !cycleOf.has(`g:${m}`)) visitDepth(m, d + 1, stack);
    stack.delete(name);
  };
  const referenced = new Set<string>();
  for (const g of ir.groups) for (const m of asList(g.value['proxies'])) if (groups.has(m)) referenced.add(m);
  for (const g of ir.groups) if (!referenced.has(g.name)) visitDepth(g.name, 0, new Set());
  for (const g of ir.groups) if (!depth.has(g.name)) visitDepth(g.name, 0, new Set());
  const groupCols = ir.groups.length ? Math.max(...depth.values()) + 1 : 0;
  const firstGroupCol = 2;
  const firstHopCol = firstGroupCol + groupCols;
  const exitCol = firstHopCol + maxRank;
  const columns = ['Inbounds', 'Rules', ...Array.from({ length: groupCols }, (_, i) => (groupCols > 1 ? `Groups ${i + 1}` : 'Groups')), ...Array.from({ length: maxRank }, (_, i) => `Hop ${i + 1}`), 'Exits'];

  for (const n of nodes.values()) {
    if (n.kind === 'cycle') n.column = [...cycleOf.entries()].some(([k, v]) => v === n.id && k.startsWith('g:')) ? firstGroupCol : exitCol;
  }
  const ensurePolicy = (name: string): string => {
    const id = policyId(name);
    if (nodes.has(id)) return id;
    if (id.startsWith('b:')) nodes.set(id, { id, kind: 'builtin', label: name, sub: BUILTINS.has(name) ? 'built-in' : 'missing', column: exitCol });
    else if (id.startsWith('g:')) {
      const g = groups.get(name)!;
      nodes.set(id, { id, kind: 'group', label: name, sub: String(g.value['type'] ?? ''), column: firstGroupCol + (depth.get(name) ?? 0), ref: { kind: 'group', name } });
    } else if (id.startsWith('p:')) {
      const p = proxies.get(name)!;
      const r = rank(name);
      nodes.set(id, { id, kind: 'proxy', label: name, sub: String(p.value['type'] ?? ''), column: exitCol - r, ref: { kind: 'proxy', name }, chain: r > 0 });
    } else if (id.startsWith('pv:')) ensureProvider(id.slice(3));
    return id;
  };
  const ensureProvider = (name: string): string => {
    const id = `pv:${name}`;
    if (nodes.has(id)) return id;
    const pr = providers.get(name);
    const payload = (pr?.value['payload'] as unknown[] | undefined) ?? [];
    const r = provRank(name);
    nodes.set(id, {
      id,
      kind: 'provider',
      label: name,
      sub: pr?.value['type'] === 'inline' ? `${payload.length} inline node${payload.length === 1 ? '' : 's'}` : `${String(pr?.value['type'] ?? '?')} provider`,
      column: exitCol - r,
      ref: { kind: 'provider', name },
      count: payload.length,
      chain: r > 0,
    });
    return id;
  };

  // ---- inbounds and their routing.
  const inbounds = inboundsOf(ir);
  const ruleSetNodes = (set: string | null, rules: RuleEntry[], unfold: boolean): { id: string; rules: RuleEntry[] }[] => {
    const blocks: { id: string; rules: RuleEntry[] }[] = [];
    for (const r of rules) {
      const t = r.parsed.target?.text ?? '';
      const key = r.parsed.type === 'SUB-RULE' ? `sub:${t}` : t;
      const last = blocks[blocks.length - 1];
      const lastKey = last ? (last.rules[0]!.parsed.type === 'SUB-RULE' ? `sub:${last.rules[0]!.parsed.target?.text}` : last.rules[0]!.parsed.target?.text) : null;
      if (!unfold && last && lastKey === key && r.parsed.type !== 'SUB-RULE') last.rules.push(r);
      else blocks.push({ id: `rb:${set ?? '_'}:${r.index}`, rules: [r] });
    }
    return blocks;
  };
  const addBlocks = (set: string | null, rules: RuleEntry[], unfold: boolean): string[] => {
    const ids: string[] = [];
    for (const b of ruleSetNodes(set, rules, unfold)) {
      const first = b.rules[0]!;
      const target = first.parsed.target?.text ?? '?';
      const counts = new Map<string, number>();
      for (const r of b.rules) counts.set(r.parsed.type || '?', (counts.get(r.parsed.type || '?') ?? 0) + 1);
      const label =
        b.rules.length === 1
          ? first.parsed.type === 'MATCH'
            ? 'MATCH'
            : `${first.parsed.type} ${first.parsed.payload?.text ?? ''}`.trim()
          : [...counts].map(([t, n]) => `${t} ×${n}`).join(', ');
      nodes.set(b.id, {
        id: b.id,
        kind: 'rules',
        label,
        sub: `${b.rules.length > 1 ? `rules ${first.index + 1}–${b.rules[b.rules.length - 1]!.index + 1}` : `rule ${first.index + 1}`} → ${target}`,
        column: 1,
        rules: { set, indexes: b.rules.map((r) => r.index) },
        count: b.rules.length,
      });
      for (const r of b.rules) ruleBlock.set(`${set ?? ''}:${r.index}`, b.id);
      if (first.parsed.type === 'SUB-RULE') {
        // A SUB-RULE block is in column 1 like its set: route to the set's targets instead.
        for (const e of ensureSubRule(target)) {
          const en = nodes.get(e);
          if (en && en.column === 1) for (const ed of [...edges.values()].filter((x) => x.source === e)) addEdge(b.id, ed.target, 'route');
          else addEdge(b.id, e, 'route');
        }
      }
      else if (!first.parsed.error) addEdge(b.id, ensurePolicy(target), 'route');
      ids.push(b.id);
    }
    return ids;
  };
  const subEntry = new Map<string, string[]>();
  /** Entry node ids of a sub-rule set: its folded node, or its blocks when opened. */
  const ensureSubRule = (name: string): string[] => {
    const fold = `sr:${name}`;
    const set = ir.subRules.find((s) => s.name === name);
    if (!set) return [ensurePolicy(name)];
    folds.set(fold, { label: `sub-rule ${name}`, size: set.rules.length });
    if (subEntry.has(name)) return subEntry.get(name)!;
    if (!open.has(fold)) {
      const id = fold;
      subEntry.set(name, [id]);
      nodes.set(id, { id, kind: 'subRule', label: `sub-rule ${name}`, sub: `${set.rules.length} rules`, column: 1, fold, folded: true, count: set.rules.length });
      for (const r of set.rules) {
        ruleBlock.set(`${name}:${r.index}`, id);
        const t = r.parsed.target?.text;
        if (t && !r.parsed.error && r.parsed.type !== 'SUB-RULE') addEdge(id, ensurePolicy(t), 'route');
      }
      return [id];
    }
    subEntry.set(name, []); // guards recursion through SUB-RULE
    const ids = addBlocks(name, set.rules, false);
    subEntry.set(name, ids);
    return ids;
  };

  // By Rule shows the full rule list beside the canvas; the canvas keeps blocks.
  const unfoldRules = false;
  let globalBlocks: string[] | null = null;
  const globalIds = () => (globalBlocks ??= addBlocks(null, ir.rules, unfoldRules));
  for (const ib of inbounds) {
    nodes.set(ib.id, {
      id: ib.id,
      kind: 'inbound',
      label: ib.listener ? ib.name : ib.id.slice(3),
      sub: `${ib.listener ? String(ib.listener.value['type'] ?? '') : ib.type.toLowerCase()}${ib.port ? ` :${ib.port}` : ''}`,
      column: 0,
      ref: ib.listener ? { kind: 'listener', name: ib.name } : undefined,
    });
    const lp = ib.listener?.value['proxy'];
    const lr = ib.listener?.value['rule'];
    if (typeof lp === 'string' && lp) addEdge(ib.id, ensurePolicy(lp), 'route');
    else if (typeof lr === 'string' && lr && ir.subRules.some((s) => s.name === lr)) for (const e of ensureSubRule(lr)) addEdge(ib.id, e, 'route');
    else {
      // Only blocks this inbound can reach: IN-* conditions decide it statically.
      const ctx = { ir, req: { inbound: ib.id, host: '', port: 0, network: 'tcp' as const }, inbound: ib, ip: null };
      for (const b of globalIds()) {
        const n = nodes.get(b)!;
        const reachable = n.rules!.indexes.some((i) => {
          const r = ir.rules[i]!;
          return !inboundOnly(r) || matchRule(ctx, r.parsed, []) !== 'no';
        });
        if (reachable) addEdge(ib.id, b, 'route');
      }
    }
  }
  // Rules exist but no inbound is configured: still show them.
  if (inbounds.length === 0 && ir.rules.length) globalIds();
  // Sub-rule sets reached only through SUB-RULE are already added; others stay off-canvas.

  // ---- groups, members, providers, stacks.
  for (const g of ir.groups) {
    const gid = ensurePolicy(g.name);
    // Members: written ones, then proxies pulled in by include-all / include-all-proxies (filtered).
    const written = asList(g.value['proxies']);
    const pulled =
      g.value['include-all'] === true || g.value['include-all-proxies'] === true
        ? groupCandidates(ir, g).filter((c) => proxies.has(c) && !written.includes(c))
        : [];
    const members = [...written, ...pulled];
    const leaves = members.filter((m) => proxies.has(m) && rank(m) === 0);
    const stackFold = `st:${g.name}`;
    const stacked = leaves.length > stackAt;
    if (stacked) folds.set(stackFold, { label: `${g.name}: ${leaves.length} proxies`, size: leaves.length });
    const stackIt = stacked && !open.has(stackFold);
    // An opened stack shows its proxies, but long runs stay in chunks of
    // STACK_AT that open one at a time, so a 300-node group never floods the canvas.
    const chunked = new Set<string>();
    if (stacked) {
      for (const [key, names] of splitByFilter(String(g.value['filter'] ?? ''), leaves)) {
        if (stackIt) {
          const id = `st:${g.name}:${key}`;
          nodes.set(id, { id, kind: 'stack', label: `${names.length} proxies`, sub: key === '*' ? `in ${g.name}` : `${key} · ${g.name}`, column: exitCol, fold: stackFold, folded: true, count: names.length });
          addEdge(gid, id, 'member');
          continue;
        }
        if (names.length <= stackAt) continue;
        for (let i = 0; i < names.length; i += stackAt) {
          const part = names.slice(i, i + stackAt);
          const fold = `stc:${g.name}:${key}:${i / stackAt}`;
          folds.set(fold, { label: `${g.name}: ${part[0]} … ${part[part.length - 1]}`, size: part.length });
          if (open.has(fold)) continue;
          part.forEach((n) => chunked.add(n));
          const id = `st:${g.name}:${key}:${i / stackAt}`;
          nodes.set(id, { id, kind: 'stack', label: `${part.length} proxies`, sub: `${part[0]} … ${part[part.length - 1]}`, column: exitCol, fold, folded: true, count: part.length });
          addEdge(gid, id, 'member');
        }
      }
    }
    for (const m of members) {
      if ((stackIt && leaves.includes(m)) || chunked.has(m)) continue;
      addEdge(gid, ensurePolicy(m), 'member');
    }
    for (const u of asList(g.value['use'])) if (providers.has(u)) addEdge(gid, ensureProvider(u), 'provider');
    if (g.value['include-all'] === true || g.value['include-all-providers'] === true) for (const pr of ir.providers) addEdge(gid, ensureProvider(pr.name), 'provider');
  }

  // ---- hops: node -> upstream, provider -> upstream.
  const hopTarget = (up: string): string => {
    const g = groups.get(up);
    if (!g) return ensurePolicy(up);
    const id = `hg:${up}`;
    if (!nodes.has(id)) {
      nodes.set(id, { id, kind: 'hopGroup', label: up, sub: 'group as hop', column: exitCol - upRank(up, new Set()), ref: { kind: 'group', name: up }, chain: true });
      for (const m of asList(g.value['proxies'])) if (proxies.has(m) || BUILTINS.has(m)) addEdge(id, ensurePolicy(m), 'member');
    }
    return id;
  };
  for (const p of ir.proxies) {
    const up = p.value['dialer-proxy'];
    if (typeof up !== 'string' || !up || cycleOf.has(`p:${p.name}`)) continue;
    const from = ensurePolicy(p.name);
    const to = hopTarget(up);
    addEdge(from, to, 'hop');
    nodes.get(to)!.chain = true;
  }
  for (const pr of ir.providers) {
    const up = providerUp(pr.name);
    if (!up || !nodes.has(`pv:${pr.name}`)) continue;
    const to = hopTarget(up);
    addEdge(`pv:${pr.name}`, to, 'hop');
    nodes.get(to)!.chain = true;
  }

  let out = { nodes: [...nodes.values()], edges: [...edges.values()] };
  out = applyPerspective(out, perspective);
  const hash = hashGraph(out.nodes, out.edges);
  return { ...out, columns, ruleBlock, folds, hash };
}

function inboundOnly(r: RuleEntry): boolean {
  return ['IN-NAME', 'IN-TYPE', 'IN-PORT', 'IN-USER'].includes(r.parsed.type);
}

/** Split proxies by the alternatives of a filter such as (?i)HK|JP|US. */
function splitByFilter(filter: string, names: string[]): [string, string[]][] {
  const body = filter.replace(/^\(\?i\)/, '');
  const alts = /^[\w\s|-]+$/.test(body) && body.includes('|') ? body.split('|').map((s) => s.trim()).filter(Boolean) : [];
  if (!alts.length) return [['*', names]];
  const ci = filter.startsWith('(?i)');
  const out = new Map<string, string[]>();
  for (const n of names) {
    const hit = alts.find((a) => (ci ? n.toLowerCase().includes(a.toLowerCase()) : n.includes(a))) ?? 'other';
    out.set(hit, [...(out.get(hit) ?? []), n]);
  }
  return [...out];
}

function applyPerspective(g: { nodes: TNode[]; edges: TEdge[] }, p: Perspective): { nodes: TNode[]; edges: TEdge[] } {
  if (p.kind === 'full' || p.kind === 'rule') return g;
  const adj = adjacency(g.edges);
  let keep: Set<string>;
  if (p.kind === 'inbound') keep = reach(p.id, adj.out);
  else {
    const chainNodes = g.nodes.filter((n) => n.chain).map((n) => n.id);
    keep = new Set(chainNodes);
    // Their groups: walk back through member and provider edges only.
    const back = new Map<string, string[]>();
    for (const e of g.edges) if (e.kind !== 'route') back.set(e.target, [...(back.get(e.target) ?? []), e.source]);
    for (const c of chainNodes) for (const x of reach(c, back)) keep.add(x);
    for (const e of g.edges) if (e.kind === 'hop' && keep.has(e.source)) keep.add(e.target);
  }
  return { nodes: g.nodes.filter((n) => keep.has(n.id)), edges: g.edges.filter((e) => keep.has(e.source) && keep.has(e.target)) };
}

export function adjacency(edges: TEdge[]) {
  const out = new Map<string, string[]>();
  const inn = new Map<string, string[]>();
  for (const e of edges) {
    out.set(e.source, [...(out.get(e.source) ?? []), e.target]);
    inn.set(e.target, [...(inn.get(e.target) ?? []), e.source]);
  }
  return { out, in: inn };
}

function reach(start: string, adj: Map<string, string[]>): Set<string> {
  const seen = new Set<string>([start]);
  const q = [start];
  while (q.length) {
    const x = q.pop()!;
    for (const y of adj.get(x) ?? []) {
      if (!seen.has(y)) {
        seen.add(y);
        q.push(y);
      }
    }
  }
  return seen;
}

/**
 * Highlight closures (plan section 4): a node plus everything upstream
 * (reverse BFS) and downstream (forward BFS). Memoized, so a hover is one
 * lookup.
 */
export class Closures {
  private memo = new Map<string, { nodes: Set<string>; edges: Set<string> }>();
  private adj;
  constructor(private edges: TEdge[]) {
    this.adj = adjacency(edges);
  }
  get(id: string): { nodes: Set<string>; edges: Set<string> } {
    let c = this.memo.get(id);
    if (!c) {
      const nodes = new Set([...reach(id, this.adj.out), ...reach(id, this.adj.in)]);
      const fwd = reach(id, this.adj.out);
      const bwd = reach(id, this.adj.in);
      const es = new Set(this.edges.filter((e) => (fwd.has(e.source) && fwd.has(e.target)) || (bwd.has(e.source) && bwd.has(e.target))).map((e) => e.id));
      c = { nodes, edges: es };
      this.memo.set(id, c);
    }
    return c;
  }
}

function hashGraph(nodes: TNode[], edges: TEdge[]): string {
  let h = 2166136261;
  const s = nodes.map((n) => `${n.id}@${n.column}`).sort().join('|') + '#' + edges.map((e) => e.id).sort().join('|');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function sccs(graph: Map<string, string[]>): string[][] {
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
      if (comp.length > 1 || (graph.get(v) ?? []).includes(v)) out.push(comp);
    }
  };
  for (const v of graph.keys()) if (!idx.has(v)) strong(v);
  return out;
}

/** Search-to-focus: matching node ids, and the folds to open to show them. */
export function searchTopology(ir: IR, g: TGraph, q: string): { ids: string[]; open: string[] } {
  const needle = q.trim().toLowerCase();
  if (!needle) return { ids: [], open: [] };
  const ids = g.nodes.filter((n) => n.label.toLowerCase().includes(needle) || (n.sub ?? '').toLowerCase().includes(needle)).map((n) => n.id);
  const open: string[] = [];
  // Proxies hidden in a stack open that stack, and the chunk holding them.
  for (const grp of ir.groups) {
    if (!g.folds.has(`st:${grp.name}`)) continue;
    const written = asList(grp.value['proxies']);
    const pulled = grp.value['include-all'] === true || grp.value['include-all-proxies'] === true ? groupCandidates(ir, grp).filter((c) => !written.includes(c)) : [];
    const members = [...written, ...pulled];
    if (!members.some((m) => m.toLowerCase().includes(needle))) continue;
    open.push(`st:${grp.name}`);
    const leaves = members.filter((m) => !ir.groups.some((x) => x.name === m) && !BUILTINS.has(m));
    for (const [key, names] of splitByFilter(String(grp.value['filter'] ?? ''), leaves)) {
      if (names.length <= STACK_AT) continue;
      names.forEach((n, i) => {
        if (n.toLowerCase().includes(needle)) open.push(`stc:${grp.name}:${key}:${Math.floor(i / STACK_AT)}`);
      });
    }
  }
  for (const s of ir.subRules) if (s.rules.some((r) => r.raw.toLowerCase().includes(needle)) && g.folds.has(`sr:${s.name}`)) open.push(`sr:${s.name}`);
  return { ids, open };
}
