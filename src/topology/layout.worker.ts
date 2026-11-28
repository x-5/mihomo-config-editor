/// <reference lib="webworker" />
import ELK from 'elkjs/lib/elk.bundled.js';
import { runLayout, type LayoutInput } from './layout';

// ELK runs here so a large layout never blocks the page.
const elk = new ELK();

self.onmessage = async (e: MessageEvent<LayoutInput>) => {
  try {
    const res = await runLayout(elk, e.data);
    (self as unknown as Worker).postMessage({ ok: true, ...res });
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, hash: e.data.hash, error: String(err) });
  }
};
