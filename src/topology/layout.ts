import type { TGraph } from '../core/topology';

/**
 * Column layout (plan section 4): ELK layered, each node's column fixed
 * through elk.partitioning.partition, crossing minimization LAYER_SWEEP,
 * node placement NETWORK_SIMPLEX. Runs in a Web Worker in the app and
 * directly in tests.
 */

export const NODE_W = 196;
export const NODE_H = 46;

export interface LayoutInput {
  hash: string;
  /** ordered: keep model order down the column (rule blocks). */
  nodes: { id: string; column: number; h?: number; ordered?: boolean }[];
  edges: { id: string; source: string; target: string }[];
}

export interface LayoutResult {
  hash: string;
  positions: Record<string, { x: number; y: number }>;
  ms: number;
}

interface ElkLike {
  // elkjs types its graph argument generically; any graph object is fine here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  layout: (g: any) => Promise<{ children?: { id: string; x?: number; y?: number }[] }>;
}

export function layoutInput(g: TGraph): LayoutInput {
  return {
    hash: g.hash,
    nodes: g.nodes.map((n) => ({ id: n.id, column: n.column, h: n.kind === 'rules' ? NODE_H + 8 : NODE_H, ordered: n.column === 1 })),
    edges: g.edges.map((e) => ({ id: e.id, source: e.source, target: e.target })),
  };
}

export async function runLayout(elk: ElkLike, input: LayoutInput): Promise<LayoutResult> {
  const t0 = performance.now();
  const ids = new Set(input.nodes.map((n) => n.id));
  const graph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.partitioning.activate': 'true',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.spacing.nodeNodeBetweenLayers': '110',
      'elk.spacing.nodeNode': '14',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
    },
    children: input.nodes.map((n) => ({
      id: n.id,
      width: NODE_W,
      height: n.h ?? NODE_H,
      layoutOptions: { 'elk.partitioning.partition': String(n.column) },
    })),
    // Edges against the column order would break partitioning; the graph
    // builder never makes them, but drop any so layout cannot fail.
    edges: input.edges
      .filter((e) => ids.has(e.source) && ids.has(e.target) && col(input, e.source) < col(input, e.target))
      .map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
  };
  const res = await elk.layout(graph);
  const positions: Record<string, { x: number; y: number }> = {};
  for (const c of res.children ?? []) positions[c.id] = { x: c.x ?? 0, y: c.y ?? 0 };
  // Rule blocks keep rule order: give the column's slots to its nodes in
  // model order. (Forcing model order inside ELK costs 3x the time.)
  const ordered = input.nodes.filter((n) => n.ordered && positions[n.id]);
  const slots = ordered.map((n) => positions[n.id]!.y).sort((a, b) => a - b);
  ordered.forEach((n, i) => (positions[n.id]!.y = slots[i]!));
  return { hash: input.hash, positions, ms: performance.now() - t0 };
}

const colCache = new WeakMap<LayoutInput, Map<string, number>>();
function col(input: LayoutInput, id: string): number {
  let m = colCache.get(input);
  if (!m) {
    m = new Map(input.nodes.map((n) => [n.id, n.column]));
    colCache.set(input, m);
  }
  return m.get(id) ?? 0;
}
