import { memo, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  BaseEdge,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  getBezierPath,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight, Play, Search, X } from 'lucide-react';
import { useEditor } from '../state/store';
import { buildTopology, Closures, searchTopology, type Perspective, type TNode } from '../core/topology';
import { inboundsOf, simulate, type SimResult } from '../core/simulate';
import { layoutInput, NODE_W } from '../topology/layout';
import { layout } from '../topology/layoutClient';
import { Button, Pill, inputCls } from '../components/ui';
import { cn } from '../lib/cn';

// ------------------------------------------------------------ highlight

/**
 * Highlight state machine (plan section 4). Hover previews without losing
 * a pin; Escape walks back one state.
 */
type HState =
  | { kind: 'idle' }
  | { kind: 'hover'; id: string }
  | { kind: 'pinned'; id: string; preview?: string }
  | { kind: 'simulated'; path: string[]; edges: string[]; preview?: string };

type HEvent =
  | { type: 'enter'; id: string }
  | { type: 'leave' }
  | { type: 'click'; id: string }
  | { type: 'simulate'; path: string[]; edges: string[] }
  | { type: 'escape' }
  | { type: 'reset' };

interface HMachine {
  state: HState;
  history: HState[];
}

function hReduce(m: HMachine, e: HEvent): HMachine {
  const s = m.state;
  const go = (next: HState, push = true): HMachine => ({ state: next, history: push ? [...m.history, s].slice(-20) : m.history });
  switch (e.type) {
    case 'enter':
      if (s.kind === 'idle' || s.kind === 'hover') return { ...m, state: { kind: 'hover', id: e.id } };
      return { ...m, state: { ...s, preview: e.id } };
    case 'leave':
      if (s.kind === 'hover') return { ...m, state: { kind: 'idle' } };
      if (s.kind === 'pinned' || s.kind === 'simulated') return { ...m, state: { ...s, preview: undefined } };
      return m;
    case 'click':
      return go({ kind: 'pinned', id: e.id });
    case 'simulate':
      return go({ kind: 'simulated', path: e.path, edges: e.edges });
    case 'escape': {
      const prev = m.history[m.history.length - 1];
      if (!prev) return { state: { kind: 'idle' }, history: [] };
      return { state: prev.kind === 'hover' ? { kind: 'idle' } : prev, history: m.history.slice(0, -1) };
    }
    case 'reset':
      return { state: { kind: 'idle' }, history: [] };
  }
}

// --------------------------------------------------------------- nodes

interface NodeData extends Record<string, unknown> {
  t: TNode;
  dim: boolean;
  preview: boolean;
  active: boolean;
  diag?: 'error' | 'warning';
  onToggle?: (fold: string) => void;
}

const KIND_STYLE: Record<TNode['kind'], string> = {
  inbound: 'border-sky-500/50',
  rules: 'border-[var(--line)]',
  subRule: 'border-violet-500/50 border-dashed',
  group: 'border-accent/60',
  proxy: 'border-[var(--line)]',
  hopGroup: 'border-accent/60 border-dashed',
  provider: 'border-amber-500/50',
  stack: 'border-[var(--line)] border-dashed',
  builtin: 'border-[var(--line)]',
  cycle: 'border-red-500 bg-red-500/10',
};

const TopoNode = memo(function TopoNode({ data }: NodeProps<Node<NodeData>>) {
  const t = data.t;
  return (
    <div
      className={cn(
        'rounded-lg border-2 bg-[var(--panel)] px-2.5 py-1.5 text-left shadow-sm transition-opacity',
        KIND_STYLE[t.kind],
        data.active && 'ring-2 ring-accent',
        data.dim && 'opacity-20',
        data.preview && !data.active && 'opacity-60',
        data.diag === 'error' && 'border-red-500',
      )}
      style={{ width: NODE_W }}
      title={`${t.label}${t.sub ? `\n${t.sub}` : ''}`}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-[var(--muted)]" />
      <div className="flex items-center gap-1.5">
        <span className={cn('truncate text-[12px] font-medium', t.kind !== 'rules' && 'font-mono')}>{t.label}</span>
        {t.chain && <span className="text-[10px] text-accent">⛓</span>}
        {t.fold && data.onToggle && (
          <button
            className="nodrag ml-auto rounded px-1 text-[10px] text-[var(--muted)] hover:bg-[var(--line)] hover:text-[var(--ink)]"
            onClick={(e) => {
              e.stopPropagation();
              data.onToggle!(t.fold!);
            }}
            aria-label={t.folded ? `Expand ${t.label}` : `Collapse ${t.label}`}
          >
            {t.folded ? 'expand' : 'fold'}
          </button>
        )}
      </div>
      {t.sub && <div className="truncate text-[10.5px] text-[var(--muted)]">{t.sub}</div>}
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-[var(--muted)]" />
    </div>
  );
});

const HeaderNode = memo(function HeaderNode({ data }: NodeProps<Node<{ label: string }>>) {
  return <div className="pointer-events-none text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">{data.label}</div>;
});

interface EdgeData extends Record<string, unknown> {
  kind: string;
  active: boolean;
  dim: boolean;
  dashed: boolean;
}

const FlowEdge = memo(function FlowEdge(p: EdgeProps<Edge<EdgeData>>) {
  const [path] = getBezierPath({ sourceX: p.sourceX, sourceY: p.sourceY, targetX: p.targetX, targetY: p.targetY, sourcePosition: Position.Right, targetPosition: Position.Left });
  const d = p.data!;
  const color = d.kind === 'hop' ? 'var(--color-accent)' : 'var(--muted)';
  return (
    <BaseEdge
      id={p.id}
      path={path}
      markerEnd={d.active ? 'url(#topo-arrow-active)' : 'url(#topo-arrow)'}
      className={cn(d.active && 'topo-edge-active')}
      style={{
        stroke: d.active ? 'var(--color-accent)' : color,
        strokeWidth: d.active ? 2 : d.kind === 'hop' ? 1.6 : 1,
        opacity: d.dim ? 0.12 : d.active ? 1 : 0.5,
        strokeDasharray: d.dashed || d.kind === 'hop' ? '5 4' : undefined,
      }}
    />
  );
});

const nodeTypes = { topo: TopoNode, header: HeaderNode };
const edgeTypes = { flow: FlowEdge };

// ---------------------------------------------------------------- view

export function TopologyView() {
  return (
    <ReactFlowProvider>
      <Topology />
    </ReactFlowProvider>
  );
}

function Topology() {
  const { ir, diagnostics, select, setView } = useEditor();
  const [perspective, setPerspective] = useState<Perspective>({ kind: 'full' });
  const [open, setOpen] = useState<string[]>([]);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [laying, setLaying] = useState(false);
  const [layoutMs, setLayoutMs] = useState<number | null>(null);
  const [m, dispatch] = useReducer(hReduce, { state: { kind: 'idle' }, history: [] });
  const [sim, setSim] = useState<SimResult | null>(null);
  const [query, setQuery] = useState('');
  /** Nodes to zoom to once the next layout lands (search-to-focus). */
  const focus = useRef<string[] | null>(null);
  const rf = useReactFlow();
  const inbounds = useMemo(() => inboundsOf(ir), [ir]);

  const graph = useMemo(() => buildTopology(ir, { perspective, open: new Set(open) }), [ir, perspective, open]);
  const closures = useMemo(() => new Closures(graph.edges), [graph]);

  useEffect(() => {
    let live = true;
    setLaying(true);
    void layout(layoutInput(graph)).then((res) => {
      if (!live || !res) return;
      setPositions(res.positions);
      setLayoutMs(res.ms);
      setLaying(false);
      const f = focus.current?.filter((id) => res.positions[id]);
      focus.current = null;
      requestAnimationFrame(() =>
        f && f.length ? rf.fitView({ nodes: f.slice(0, 12).map((id) => ({ id })), padding: 0.6, maxZoom: 1.2, duration: 300 }) : rf.fitView({ padding: 0.08, duration: 200 }),
      );
    });
    return () => {
      live = false;
    };
  }, [graph, rf]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !(e.target instanceof HTMLInputElement)) dispatch({ type: 'escape' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => dispatch({ type: 'reset' }), [graph.hash]);

  // Active and preview sets from the state machine.
  const { active, activeEdges, preview } = useMemo(() => {
    const s = m.state;
    const empty = new Set<string>();
    if (s.kind === 'idle') return { active: null as Set<string> | null, activeEdges: empty, preview: empty };
    if (s.kind === 'hover') {
      const c = closures.get(s.id);
      return { active: c.nodes, activeEdges: c.edges, preview: empty };
    }
    const pv = s.preview ? closures.get(s.preview).nodes : empty;
    if (s.kind === 'pinned') {
      const c = closures.get(s.id);
      return { active: c.nodes, activeEdges: c.edges, preview: pv };
    }
    return { active: new Set(s.path), activeEdges: new Set(s.edges), preview: pv };
  }, [m.state, closures]);

  const diagOf = useMemo(() => {
    const mm = new Map<string, 'error' | 'warning'>();
    for (const d of diagnostics) {
      const r = d.ref;
      if (!r) continue;
      const id = r.kind === 'group' ? `g:${r.name}` : r.kind === 'proxy' ? `p:${r.name}` : r.kind === 'provider' ? `pv:${r.name}` : r.kind === 'listener' ? `in:l:${r.name}` : null;
      if (id && (d.severity === 'error' || !mm.has(id))) mm.set(id, d.severity === 'error' ? 'error' : 'warning');
    }
    return mm;
  }, [diagnostics]);

  const toggleFold = useCallback((fold: string) => setOpen((o) => (o.includes(fold) ? o.filter((x) => x !== fold) : [...o, fold])), []);

  const nodes: Node[] = useMemo(() => {
    const out: Node[] = [];
    const colX = new Map<number, number>();
    let minY = Infinity;
    for (const n of graph.nodes) {
      const p = positions[n.id];
      if (!p) continue;
      colX.set(n.column, Math.min(colX.get(n.column) ?? Infinity, p.x));
      minY = Math.min(minY, p.y);
      out.push({
        id: n.id,
        type: 'topo',
        position: p,
        data: {
          t: n,
          dim: active !== null && !active.has(n.id) && !preview.has(n.id),
          preview: preview.has(n.id),
          active: m.state.kind === 'pinned' && m.state.id === n.id,
          diag: diagOf.get(n.id),
          onToggle: n.fold ? toggleFold : undefined,
        } satisfies NodeData,
        draggable: false,
        connectable: false,
      });
    }
    for (const [c, x] of colX) {
      out.push({ id: `hdr:${c}`, type: 'header', position: { x, y: minY - 34 }, data: { label: graph.columns[c] ?? '' }, draggable: false, selectable: false, connectable: false });
    }
    return out;
  }, [graph, positions, active, preview, m.state, diagOf, toggleFold]);

  const edges: Edge[] = useMemo(
    () =>
      graph.edges
        .filter((e) => positions[e.source] && positions[e.target])
        .map((e) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          type: 'flow',
          data: {
            kind: e.kind,
            active: activeEdges.has(e.id),
            dim: active !== null && !activeEdges.has(e.id),
            dashed: m.state.kind === 'simulated' && activeEdges.has(e.id) && !!sim?.steps.some((s) => s.candidates && e.source === `g:${s.name}`),
          } satisfies EdgeData,
        })),
    [graph, positions, active, activeEdges, m.state, sim],
  );

  const runSim = (req: Parameters<typeof simulate>[1]) => {
    const r = simulate(ir, req);
    setSim(r);
    // Map the path to node ids on this canvas (rule block, folded stacks).
    const ids = new Set<string>();
    const present = new Set(graph.nodes.map((n) => n.id));
    for (const id of r.pathIds) if (present.has(id)) ids.add(id);
    if (r.rule) {
      const b = graph.ruleBlock.get(`${r.rule.set ?? ''}:${r.rule.index}`);
      if (b) ids.add(b);
    }
    for (const s of r.steps) {
      for (const c of s.candidates ?? []) {
        for (const pfx of ['p:', 'g:', 'b:']) if (present.has(pfx + c)) ids.add(pfx + c);
      }
    }
    // Proxies hidden in stacks: light the stack instead.
    for (const n of graph.nodes) if (n.kind === 'stack' && r.steps.some((s) => s.kind === 'group' && n.sub?.includes(s.name))) ids.add(n.id);
    const path = [...ids];
    const es = graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target)).map((e) => e.id);
    dispatch({ type: 'simulate', path, edges: es });
  };

  const doSearch = () => {
    const s = searchTopology(ir, graph, query);
    const needle = query.trim().toLowerCase();
    if (s.open.length && s.open.some((o) => !open.includes(o))) {
      // Folds change the graph: focus after the relayout, on the nodes that match then.
      focus.current = [];
      setOpen((o) => [...o.filter((x) => !s.open.includes(x)), ...s.open]);
      const ids = s.ids;
      requestAnimationFrame(() => {
        const g2 = buildTopology(ir, { perspective, open: new Set([...open, ...s.open]) });
        const hits = g2.nodes.filter((n) => n.label.toLowerCase().includes(needle)).map((n) => n.id);
        focus.current = hits.length ? hits : ids;
        if (hits[0]) dispatch({ type: 'click', id: hits[0] });
      });
      return;
    }
    const hit = s.ids[0];
    if (hit) {
      dispatch({ type: 'click', id: hit });
      rf.fitView({ nodes: s.ids.slice(0, 12).map((id) => ({ id })), padding: 0.6, maxZoom: 1.2, duration: 300 });
    }
  };

  const openEntity = (n: TNode) => {
    if (!n.ref) return;
    select(n.ref.kind, n.ref.name);
  };

  return (
    <div className="flex h-full min-h-[520px] flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] px-4 py-2">
        <div className="flex rounded-full border border-[var(--line)] p-0.5" role="tablist" aria-label="Perspective">
          {(
            [
              ['full', 'Full topology'],
              ['inbound', 'By inbound'],
              ['rule', 'By rule'],
              ['chain', 'By chain'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={perspective.kind === k}
              className={cn('rounded-full px-3 py-1 text-[12px]', perspective.kind === k ? 'bg-accent text-accent-ink' : 'text-[var(--muted)] hover:text-[var(--ink)]')}
              onClick={() => setPerspective(k === 'inbound' ? { kind: 'inbound', id: inbounds[0]?.id ?? '' } : { kind: k })}
            >
              {label}
            </button>
          ))}
        </div>
        {perspective.kind === 'inbound' && (
          <select className={cn(inputCls, 'w-48')} value={perspective.id} onChange={(e) => setPerspective({ kind: 'inbound', id: e.target.value })} aria-label="Inbound">
            {inbounds.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>
        )}
        <form
          className="relative ml-auto"
          onSubmit={(e) => {
            e.preventDefault();
            doSearch();
          }}
        >
          <Search className="pointer-events-none absolute left-2 top-2 size-4 text-[var(--muted)]" />
          <input className={cn(inputCls, 'w-56 pl-8')} placeholder="Find a node, press Enter" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search topology" />
        </form>
        <span className="text-xs text-[var(--muted)]">
          {graph.nodes.length} nodes{layoutMs !== null ? ` · layout ${Math.round(layoutMs)} ms` : ''}
          {laying ? ' · laying out…' : ''}
          {graph.closed.length ? ` · ${graph.closed.length} fold${graph.closed.length > 1 ? 's' : ''} kept closed (over 150 nodes)` : ''}
        </span>
      </div>
      <SimBar inbounds={inbounds} onRun={runSim} onClear={() => (setSim(null), dispatch({ type: 'reset' }))} result={sim} onOpenRule={() => setView('rules')} />
      <div className="flex min-h-0 flex-1">
        {perspective.kind === 'rule' && <RuleListPanel graph={graph} onHover={(id) => (id ? dispatch({ type: 'enter', id }) : dispatch({ type: 'leave' }))} onClick={(id) => dispatch({ type: 'click', id })} />}
        <div className="relative min-h-0 flex-1">
          <svg width="0" height="0" className="absolute">
            <defs>
              <marker id="topo-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--muted)" />
              </marker>
              <marker id="topo-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--color-accent)" />
              </marker>
            </defs>
          </svg>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onlyRenderVisibleElements
            nodesConnectable={false}
            nodesDraggable={false}
            minZoom={0.05}
            proOptions={{ hideAttribution: true }}
            onNodeMouseEnter={(_, n) => n.type === 'topo' && dispatch({ type: 'enter', id: n.id })}
            onNodeMouseLeave={() => dispatch({ type: 'leave' })}
            onNodeClick={(_, n) => {
              if (n.type !== 'topo') return;
              dispatch({ type: 'click', id: n.id });
              openEntity((n.data as NodeData).t);
            }}
            onPaneClick={() => dispatch({ type: 'escape' })}
          >
            <Background gap={24} size={1} color="var(--line)" />
            <Controls showInteractive={false} position="bottom-right" />
          </ReactFlow>
          {graph.nodes.length === 0 && <p className="absolute inset-0 grid place-items-center text-[var(--muted)]">Nothing to draw for this perspective.</p>}
          <p className="pointer-events-none absolute bottom-2 left-3 text-[11px] text-[var(--muted)]">
            Hover to trace · click to pin and edit · Esc steps back · dashed accent edges are dialer-proxy hops
          </p>
        </div>
      </div>
    </div>
  );
}

// --------------------------------------------------------- simulator bar

function SimBar({
  inbounds,
  onRun,
  onClear,
  result,
  onOpenRule,
}: {
  inbounds: ReturnType<typeof inboundsOf>;
  onRun: (r: Parameters<typeof simulate>[1]) => void;
  onClear: () => void;
  result: SimResult | null;
  onOpenRule: () => void;
}) {
  const [inbound, setInbound] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('443');
  const [network, setNetwork] = useState<'tcp' | 'udp'>('tcp');
  const [user, setUser] = useState('');
  const [proc, setProc] = useState('');
  const ib = inbound || inbounds[0]?.id || '';
  return (
    <div className="border-b border-[var(--line)] px-4 py-2">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!host.trim() || !ib) return;
          onRun({ inbound: ib, host: host.trim(), port: Number(port) || 0, network, user: user || undefined, process: proc || undefined });
        }}
        aria-label="Flow simulator"
      >
        <span className="text-xs font-medium text-[var(--muted)]">Simulate</span>
        <select className={cn(inputCls, 'w-40')} value={ib} onChange={(e) => setInbound(e.target.value)} aria-label="Inbound">
          {inbounds.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </select>
        <input className={cn(inputCls, 'w-52 font-mono')} placeholder="www.example.com or 1.2.3.4" value={host} onChange={(e) => setHost(e.target.value)} aria-label="Destination" />
        <input className={cn(inputCls, 'w-20 font-mono')} value={port} onChange={(e) => setPort(e.target.value)} aria-label="Port" />
        <select className={cn(inputCls, 'w-20')} value={network} onChange={(e) => setNetwork(e.target.value as 'tcp' | 'udp')} aria-label="Network">
          <option>tcp</option>
          <option>udp</option>
        </select>
        <input className={cn(inputCls, 'w-28')} placeholder="user" value={user} onChange={(e) => setUser(e.target.value)} aria-label="User" />
        <input className={cn(inputCls, 'w-32')} placeholder="process" value={proc} onChange={(e) => setProc(e.target.value)} aria-label="Process" />
        <Button type="submit" variant="primary" disabled={!host.trim() || !ib}>
          <Play className="size-4" /> Run
        </Button>
        {result && (
          <Button variant="ghost" onClick={onClear}>
            <X className="size-4" /> Clear
          </Button>
        )}
      </form>
      {result && <SimTrace r={result} onOpenRule={onOpenRule} />}
    </div>
  );
}

function SimTrace({ r, onOpenRule }: { r: SimResult; onOpenRule: () => void }) {
  if (r.error) return <p className="mt-2 text-[13px] text-red-500">{r.error}</p>;
  return (
    <div className="mt-2 space-y-1 text-[13px]">
      <div className="flex flex-wrap items-center gap-1.5">
        <Pill>{r.inbound?.name}</Pill>
        <ChevronRight className="size-3.5 text-[var(--muted)]" />
        {r.via === 'listener-proxy' ? (
          <span>listener proxy</span>
        ) : r.rule ? (
          <button className="font-mono hover:underline" onClick={onOpenRule} title="Open the rules">
            {r.ruleSet ? `${r.ruleSet} › ` : ''}#{r.rule.index + 1} {r.rule.raw}
          </button>
        ) : (
          <span>no rule matched (DIRECT)</span>
        )}
        {r.steps.map((s, i) => (
          <span key={i} className="flex items-center gap-1.5">
            <ChevronRight className="size-3.5 text-[var(--muted)]" />
            <span className={cn('font-mono', s.kind === 'hop' && 'text-accent')}>
              {s.kind === 'hop' ? 'via ' : ''}
              {s.name}
            </span>
            {s.candidates && <span className="text-xs text-[var(--muted)]">(one of {s.candidates.join(', ')})</span>}
            {s.note && !s.candidates && s.kind === 'group' && <span className="text-xs text-[var(--muted)]">({s.note})</span>}
          </span>
        ))}
      </div>
      {r.unknowns.length > 0 && (
        <details className="text-xs text-amber-500">
          <summary>
            {r.unknowns.length} earlier rule{r.unknowns.length > 1 ? 's' : ''} could match first, depending on data the editor does not have
          </summary>
          <ul className="mt-1 space-y-0.5 pl-4">
            {r.unknowns.map((u, i) => (
              <li key={i}>
                <span className="font-mono">#{u.rule.index + 1} {u.rule.raw}</span>: {u.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

// -------------------------------------------------------- By Rule panel

function RuleListPanel({ graph, onHover, onClick }: { graph: ReturnType<typeof buildTopology>; onHover: (id: string | null) => void; onClick: (id: string) => void }) {
  const { ir } = useEditor();
  const ref = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => [...ir.rules, ...ir.subRules.flatMap((s) => s.rules)], [ir]);
  const v = useVirtualizer({ count: rows.length, getScrollElement: () => ref.current, estimateSize: () => 30, overscan: 15 });
  return (
    <div ref={ref} className="w-80 shrink-0 overflow-y-auto border-r border-[var(--line)]" aria-label="Rules">
      <div style={{ height: v.getTotalSize(), position: 'relative' }}>
        {v.getVirtualItems().map((it) => {
          const r = rows[it.index]!;
          const block = graph.ruleBlock.get(`${r.set ?? ''}:${r.index}`);
          return (
            <button
              key={`${r.set}:${r.index}`}
              className="absolute left-0 right-0 truncate px-3 text-left font-mono text-[12px] hover:bg-[var(--line)]/40"
              style={{ top: it.start, height: 30 }}
              onMouseEnter={() => block && onHover(block)}
              onMouseLeave={() => onHover(null)}
              onClick={() => block && onClick(block)}
              title={r.raw}
            >
              <span className="mr-2 text-[var(--muted)]">{r.set ? `${r.set}:` : ''}{r.index + 1}</span>
              {r.raw}
            </button>
          );
        })}
      </div>
    </div>
  );
}
