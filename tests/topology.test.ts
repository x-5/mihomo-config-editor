import { describe, expect, it } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import { snapshot } from '../src/state/store';
import { buildTopology, Closures, searchTopology } from '../src/core/topology';
import { layoutInput, runLayout } from '../src/topology/layout';
import { readFixture, loadManifest } from './fixtures';

/** P3 gate: layout under 1.5 s and hover under 16 ms on the 500-rule, 300-proxy fixture. */

const elk = new ELK();

describe('topology graph', () => {
  it.each(loadManifest().map((f) => [f.file]))('%s: edges run left to right and every node is placed', async (file) => {
    const ir = snapshot(readFixture(file)).ir;
    for (const perspective of [{ kind: 'full' as const }, { kind: 'rule' as const }, { kind: 'chain' as const }]) {
      const g = buildTopology(ir, { perspective });
      const col = new Map(g.nodes.map((n) => [n.id, n.column]));
      for (const e of g.edges) {
        expect(col.has(e.source) && col.has(e.target), `${file} ${e.id}`).toBe(true);
        expect(col.get(e.source)!, `${file} ${perspective.kind} ${e.id}`).toBeLessThan(col.get(e.target)!);
      }
      const l = await runLayout(elk, layoutInput(g));
      expect(Object.keys(l.positions).length).toBe(g.nodes.length);
    }
  });

  it('folds consecutive rules with one target into one block', () => {
    const ir = snapshot('mixed-port: 7890\nrules:\n  - DOMAIN-SUFFIX,a.com,DIRECT\n  - DOMAIN-SUFFIX,b.com,DIRECT\n  - RULE-SET,x,REJECT\n  - DOMAIN,c.com,DIRECT\n  - MATCH,DIRECT\n').ir;
    const blocks = buildTopology(ir).nodes.filter((n) => n.kind === 'rules');
    expect(blocks.map((b) => b.label)).toEqual(['DOMAIN-SUFFIX ×2', 'RULE-SET x', 'DOMAIN ×1, MATCH ×1']);
  });

  it('puts chained nodes in hop columns before their exit', () => {
    const g = buildTopology(snapshot(readFixture('chain-node.yaml')).ir);
    const c = (id: string) => g.nodes.find((n) => n.id === id)!.column;
    expect(c('p:exit-jp')).toBeLessThan(c('p:hop-2'));
    expect(c('p:hop-2')).toBeLessThan(c('p:hop-1'));
    expect(g.columns.filter((x) => x.startsWith('Hop')).length).toBe(2);
  });

  it('stacks more than 24 leaf proxies, split by the filter, and search opens the stack', () => {
    const ir = snapshot(readFixture('large-500-rules.yaml')).ir;
    const g = buildTopology(ir);
    expect(g.nodes.filter((n) => n.kind === 'stack' && n.sub?.endsWith('All')).map((n) => n.label)).toEqual(['300 proxies']);
    const s = searchTopology(ir, g, 'JP-006');
    expect(s.open).toContain('st:All');
    const opened = buildTopology(ir, { open: new Set(s.open) });
    expect(opened.nodes.some((n) => n.id === 'p:JP-006')).toBe(true);
  });

  it('collapses a group loop into one cycle node', () => {
    const ir = snapshot('mixed-port: 7890\nproxy-groups:\n  - {name: G, type: select, proxies: [H]}\n  - {name: H, type: select, proxies: [G]}\nrules:\n  - MATCH,G\n').ir;
    const g = buildTopology(ir);
    expect(g.nodes.filter((n) => n.kind === 'cycle')).toHaveLength(1);
  });

  it('inbound perspective keeps only what one inbound reaches', () => {
    const ir = snapshot(readFixture('sim-routing.yaml')).ir;
    const g = buildTopology(ir, { perspective: { kind: 'inbound', id: 'in:l:pinned-in' } });
    expect(g.nodes.map((n) => n.id).sort()).toEqual(['in:l:pinned-in', 'p:jp']);
  });
});

describe('P3 gate: performance on large-500-rules.yaml', () => {
  const ir = snapshot(readFixture('large-500-rules.yaml')).ir;
  it('lays out in under 1.5 s (default folds)', async () => {
    await runLayout(elk, layoutInput(buildTopology(ir))); // warm the JIT
    // Median of three runs: other test files share the CPU.
    const runs: number[] = [];
    let g = buildTopology(ir);
    let l = await runLayout(elk, layoutInput(g));
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      g = buildTopology(ir);
      l = await runLayout(elk, layoutInput(g));
      runs.push(performance.now() - t0);
    }
    const ms = runs.sort((a, b) => a - b)[1]!;
    console.log(`layout of ${g.nodes.length} nodes: median ${Math.round(ms)} ms`);
    expect(ms, `${g.nodes.length} nodes, ${g.edges.length} edges`).toBeLessThan(1500);
    expect(Object.keys(l.positions).length).toBe(g.nodes.length);
  });

  it('opening every fold stays under 1.5 s: the 150-node threshold closes the largest folds', async () => {
    // Every stack, then every chunk those stacks reveal.
    const stacks = [...buildTopology(ir).folds.keys()];
    const folds = [...buildTopology(ir, { open: new Set(stacks), maxNodes: Infinity }).folds.keys()];
    const t0 = performance.now();
    const g = buildTopology(ir, { open: new Set(folds) });
    await runLayout(elk, layoutInput(g));
    const ms = performance.now() - t0;
    expect(g.closed.length).toBeGreaterThan(0);
    expect(ms, `${g.nodes.length} nodes, ${g.edges.length} edges`).toBeLessThan(1500);
  });

  it('hovers in under 16 ms, even with every fold open', () => {
    const stacks = new Set(buildTopology(ir).folds.keys());
    const open = new Set(buildTopology(ir, { open: stacks, maxNodes: Infinity }).folds.keys());
    const g = buildTopology(ir, { open, maxNodes: Infinity });
    expect(g.nodes.length).toBeGreaterThan(350);
    const c = new Closures(g.edges);
    let worst = 0;
    for (const n of g.nodes) {
      const t0 = performance.now();
      c.get(n.id);
      worst = Math.max(worst, performance.now() - t0);
    }
    expect(worst).toBeLessThan(16);
  });
});
