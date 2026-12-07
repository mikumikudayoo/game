/** Test fixture: a verification worker that burns CPU for `input.ms` (default 500) before answering. */
declare const self: Worker;

self.onmessage = (e: MessageEvent<{ id: number; input: { ms?: number } | null }>) => {
  const ms = e.data.input?.ms ?? 500;
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // busy loop: a worker thread, so the main thread must not notice
  }
  self.postMessage({ id: e.data.id, verdict: { valid: true, verified: true, score: 1, status: 'won', time: 1 } });
};
export {};
