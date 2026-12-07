/** A small pool of Bun Workers for replay verification, with a bounded queue and per-job timeout. */
import { cpus } from 'node:os';
import type { Verdict } from './verify.ts';

export class BusyError extends Error {
  constructor() {
    super('verification queue is full');
  }
}

export interface PoolOptions {
  size?: number;
  maxQueue?: number;
  timeoutMs?: number;
  /** worker module; tests pass a slow one */
  workerUrl?: URL | string;
}

interface Job {
  id: number;
  input: unknown;
  resolve(v: Verdict): void;
}

interface Slot {
  worker: Worker;
  job: Job | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const failed = (error: string): Verdict => ({ valid: true, verified: false, score: 0, status: 'lost', time: 0, error });

export function defaultWorkerCount(): number {
  const env = Number(process.env.ENTROPY_VERIFY_WORKERS);
  if (Number.isInteger(env) && env >= 1) return Math.min(env, 16);
  return Math.min(4, Math.max(1, cpus().length - 1));
}

export class VerifyPool {
  private slots: Slot[] = [];
  private queue: Job[] = [];
  private nextId = 1;
  private closed = false;
  /** workers started so far, including replacements (for tests) */
  spawned = 0;
  readonly maxQueue: number;
  readonly timeoutMs: number;
  private url: URL | string;

  constructor(opts: PoolOptions = {}) {
    this.maxQueue = opts.maxQueue ?? 64;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
    this.url = opts.workerUrl ?? new URL('./verify-worker.ts', import.meta.url);
    const size = opts.size ?? defaultWorkerCount();
    for (let i = 0; i < size; i++) this.slots.push(this.spawn());
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get pending(): number {
    return this.queue.length;
  }

  private spawn(): Slot {
    this.spawned++;
    const slot: Slot = { worker: new Worker(this.url), job: null, timer: null };
    slot.worker.onmessage = (e: MessageEvent<{ id: number; verdict: Verdict }>) => {
      const job = slot.job;
      if (!job || job.id !== e.data.id) return;
      this.finish(slot, e.data.verdict);
    };
    slot.worker.onerror = () => this.replace(slot, 'verification failed');
    return slot;
  }

  /** Reject with BusyError when the queue is full. A timeout or crash yields an unverified verdict. */
  verify(input: unknown): Promise<Verdict> {
    if (this.closed) return Promise.resolve(failed('server stopping'));
    return new Promise<Verdict>((resolve, reject) => {
      const idle = this.slots.find((s) => !s.job);
      if (!idle && this.queue.length >= this.maxQueue) return reject(new BusyError());
      const job: Job = { id: this.nextId++, input, resolve };
      if (idle) this.start(idle, job);
      else this.queue.push(job);
    });
  }

  private start(slot: Slot, job: Job): void {
    slot.job = job;
    slot.timer = setTimeout(() => this.replace(slot, 'verification timed out'), this.timeoutMs);
    slot.worker.postMessage({ id: job.id, input: job.input });
  }

  private finish(slot: Slot, verdict: Verdict): void {
    const job = slot.job!;
    if (slot.timer) clearTimeout(slot.timer);
    slot.timer = null;
    slot.job = null;
    job.resolve(verdict);
    this.pump(slot);
  }

  private pump(slot: Slot): void {
    const next = this.queue.shift();
    if (next) this.start(slot, next);
  }

  /** Kill a stuck or crashed worker, answer its job as unverified, and start a fresh one. */
  private replace(slot: Slot, reason: string): void {
    if (this.closed) return;
    const i = this.slots.indexOf(slot);
    if (i < 0) return;
    if (slot.timer) clearTimeout(slot.timer);
    slot.worker.onmessage = null;
    slot.worker.onerror = null;
    slot.worker.terminate();
    const job = slot.job;
    const fresh = this.spawn();
    this.slots[i] = fresh;
    job?.resolve(failed(reason));
    this.pump(fresh);
  }

  close(): void {
    this.closed = true;
    for (const s of this.slots) {
      if (s.timer) clearTimeout(s.timer);
      s.worker.terminate();
      s.job?.resolve(failed('server stopping'));
    }
    for (const j of this.queue) j.resolve(failed('server stopping'));
    this.slots = [];
    this.queue = [];
  }
}

let shared: VerifyPool | null = null;

export function defaultPool(): VerifyPool {
  if (!shared || shared.isClosed) shared = new VerifyPool();
  return shared;
}

/** Verify on the shared worker pool. Rejects with BusyError when the queue is full. */
export function verifyAsync(input: unknown): Promise<Verdict> {
  return defaultPool().verify(input);
}
