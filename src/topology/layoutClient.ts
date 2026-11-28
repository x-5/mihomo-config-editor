import type { LayoutInput, LayoutResult } from './layout';

/** Layouts cached by graph hash: edits relayout only when the structure changes. */
const cache = new Map<string, LayoutResult>();
let worker: Worker | null = null;
const pending = new Map<string, ((r: LayoutResult | null) => void)[]>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<(LayoutResult & { ok: true }) | { ok: false; hash: string; error: string }>) => {
      const d = e.data;
      const res = d.ok ? { hash: d.hash, positions: d.positions, ms: d.ms } : null;
      if (res) {
        cache.set(d.hash, res);
        if (cache.size > 30) cache.delete(cache.keys().next().value!);
      }
      for (const cb of pending.get(d.hash) ?? []) cb(res);
      pending.delete(d.hash);
    };
  }
  return worker;
}

export function layout(input: LayoutInput): Promise<LayoutResult | null> {
  const hit = cache.get(input.hash);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve) => {
    const list = pending.get(input.hash);
    if (list) list.push(resolve);
    else {
      pending.set(input.hash, [resolve]);
      getWorker().postMessage(input);
    }
  });
}
