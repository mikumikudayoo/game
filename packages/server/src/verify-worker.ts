/** Worker thread: runs verifyResult off the main event loop. */
import { verifyResult } from './verify.ts';

declare const self: Worker;

self.onmessage = (e: MessageEvent<{ id: number; input: unknown }>) => {
  const { id, input } = e.data;
  let verdict;
  try {
    verdict = verifyResult(input);
  } catch {
    verdict = { valid: true, verified: false, score: 0, status: 'lost', time: 0, error: 'verification failed' };
  }
  self.postMessage({ id, verdict });
};
export {};
