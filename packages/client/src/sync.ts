/**
 * Cloud sync and server results. Network failures never interrupt play:
 * they set a status line that Settings shows. The token lives in
 * localStorage under `entropy.token`, outside the save.
 */
import type { ReplayData } from '@entropy/engine';
import {
  linkCode, mergeSaves, parseLinkCode,
  type BoardReply, type RegisterReply, type ResultReply, type SaveData,
} from '@entropy/protocol';
import { httpBase } from './net.ts';
import { onSave, replaceSave, save } from './store.ts';

export const TOKEN_KEY = 'entropy.token';
export const PUSH_EVERY_MS = 30_000;

export interface SyncDeps {
  fetch: typeof fetch;
  getSave(): SaveData;
  /** replace the local save (no push is triggered by it) */
  setSave(s: SaveData): void;
  getToken(): string | null;
  setToken(t: string | null): void;
  now(): number;
  schedule(fn: () => void, ms: number): unknown;
  cancel(h: unknown): void;
}

export function browserDeps(): SyncDeps {
  return {
    fetch: ((...a: Parameters<typeof fetch>) => fetch(...a)) as typeof fetch,
    getSave: save,
    setSave: replaceSave,
    getToken: () => {
      try {
        return localStorage.getItem(TOKEN_KEY);
      } catch {
        return null;
      }
    },
    setToken: (t) => {
      try {
        if (t) localStorage.setItem(TOKEN_KEY, t);
        else localStorage.removeItem(TOKEN_KEY);
      } catch {
        // storage blocked: the token lasts until the page closes
      }
    },
    now: () => Date.now(),
    schedule: (fn, ms) => setTimeout(fn, ms),
    cancel: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
}

function clock(t: number): string {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export class CloudSync {
  private lastPush = -Infinity;
  private timer: unknown = null;
  private busy: Promise<void> | null = null;
  private applying = false;
  private statusText = '';
  private listeners = new Set<(s: string) => void>();
  private pulled = new Set<() => void>();
  private memToken: string | null = null;

  constructor(private d: SyncDeps) {}

  private get base(): string | null {
    return httpBase(this.d.getSave().settings.server);
  }

  /** server set and cloud sync on */
  get enabled(): boolean {
    const s = this.d.getSave().settings;
    return s.cloudSync && !!httpBase(s.server);
  }

  get status(): string {
    return this.statusText;
  }

  onStatus(fn: (s: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** called after a pull replaced the local save */
  onPulled(fn: () => void): () => void {
    this.pulled.add(fn);
    return () => this.pulled.delete(fn);
  }

  private setStatus(s: string): void {
    this.statusText = s;
    for (const f of this.listeners) f(s);
  }

  token(): string | null {
    return this.d.getToken() ?? this.memToken;
  }

  private headers(json = false): Record<string, string> {
    const h: Record<string, string> = { 'X-Player': this.d.getSave().playerId };
    const t = this.token();
    if (t) h.Authorization = `Bearer ${t}`;
    if (json) h['Content-Type'] = 'application/json';
    return h;
  }

  /** Create the account once. Returns false when it could not be created (the status says why). */
  async ensureRegistered(): Promise<boolean> {
    if (this.token()) return true;
    const base = this.base;
    if (!base) return false;
    const s = this.d.getSave();
    try {
      const res = await this.d.fetch(`${base}/api/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playerId: s.playerId, name: s.name }),
      });
      if (res.status === 409) {
        this.setStatus('This save is already registered on the server. Use a link code from the device that has the token.');
        return false;
      }
      if (!res.ok) throw new Error(String(res.status));
      const r = (await res.json()) as RegisterReply;
      this.memToken = r.token;
      this.d.setToken(r.token);
      return true;
    } catch {
      this.setStatus('Could not reach the server');
      return false;
    }
  }

  private adopt(remote: SaveData): void {
    const local = this.d.getSave();
    const out = structuredClone(remote);
    // device-specific settings stay as they are here
    out.settings.server = local.settings.server;
    out.settings.cloudSync = local.settings.cloudSync;
    out.playerId = local.playerId;
    out.name = local.name;
    this.applying = true;
    try {
      this.d.setSave(out);
    } finally {
      this.applying = false;
    }
  }

  /** Fetch the server copy, merge it with the local save, then upload the result. */
  pull(): Promise<void> {
    return this.run(async () => {
      const base = this.base;
      if (!base || !(await this.ensureRegistered())) return;
      try {
        const res = await this.d.fetch(`${base}/api/save`, { headers: this.headers() });
        if (res.status === 404) return void (await this.doPush());
        if (!res.ok) throw new Error(String(res.status));
        const remote = (await res.json()) as SaveData;
        const merged = mergeSaves(this.d.getSave(), remote);
        this.adopt(merged);
        for (const f of this.pulled) f();
        await this.doPush();
      } catch {
        this.setStatus('Could not reach the server');
      }
    });
  }

  private async doPush(keepalive = false): Promise<void> {
    const base = this.base;
    if (!base || !(await this.ensureRegistered())) return;
    this.lastPush = this.d.now();
    try {
      const res = await this.d.fetch(`${base}/api/save`, {
        method: 'PUT',
        headers: this.headers(true),
        body: JSON.stringify(this.d.getSave()),
        keepalive,
      });
      if (!res.ok) throw new Error(String(res.status));
      const merged = (await res.json()) as SaveData;
      this.adopt(merged);
      this.setStatus(`Last synced ${clock(this.d.now())}`);
    } catch {
      this.setStatus('Could not reach the server');
    }
  }

  private run(fn: () => Promise<void>): Promise<void> {
    const next = (this.busy ?? Promise.resolve()).then(fn).finally(() => {
      if (this.busy === next) this.busy = null;
    });
    this.busy = next;
    return next;
  }

  push(keepalive = false): Promise<void> {
    if (this.timer) this.d.cancel(this.timer);
    this.timer = null;
    return this.run(() => this.doPush(keepalive));
  }

  /** Called after local commits: uploads at most every PUSH_EVERY_MS. */
  schedulePush(): void {
    if (!this.enabled || this.applying || this.timer) return;
    const wait = Math.max(0, this.lastPush + PUSH_EVERY_MS - this.d.now());
    this.timer = this.d.schedule(() => {
      this.timer = null;
      if (this.enabled) void this.push();
    }, wait);
  }

  /** At startup, and when sync is switched on. */
  start(): Promise<void> {
    return this.enabled ? this.pull() : Promise.resolve();
  }

  /** Page is hiding: send now if a push is waiting. */
  flush(): void {
    if (this.enabled && this.timer) void this.push(true);
  }

  /** The code to copy to another device. Registers first when needed. */
  async linkCode(): Promise<string | null> {
    if (!this.base) return null;
    if (!(await this.ensureRegistered())) return null;
    const t = this.token();
    return t ? linkCode(this.d.getSave().playerId, t) : null;
  }

  /** Adopt another device's identity, then pull its save. */
  async useLinkCode(code: string): Promise<boolean> {
    const p = parseLinkCode(code);
    if (!p) {
      this.setStatus('That is not a link code');
      return false;
    }
    const s = this.d.getSave();
    s.playerId = p.playerId;
    this.memToken = p.token;
    this.d.setToken(p.token);
    s.settings.cloudSync = true;
    await this.pull();
    return true;
  }

  async standings(scenario: string, mods: string[]): Promise<BoardReply | null> {
    if (!this.base) return null;
    const query = new URLSearchParams({ scenario, mods: mods.join(','), limit: '10' });
    try {
      const response = await this.d.fetch(`${this.base}/api/board?${query}`);
      return response.ok ? await response.json() as BoardReply : null;
    } catch {
      return null;
    }
  }

  /** Submit a seeded challenge result. Returns the rank when the server verified it. */
  async postResult(replay: ReplayData): Promise<ResultReply | null> {
    const base = this.base;
    if (!base) return null;
    if (!(await this.ensureRegistered())) return null;
    try {
      const res = await this.d.fetch(`${base}/api/results`, {
        method: 'POST',
        headers: this.headers(true),
        body: JSON.stringify({ replay, name: this.d.getSave().name }),
      });
      if (!res.ok) throw new Error(String(res.status));
      return (await res.json()) as ResultReply;
    } catch {
      this.setStatus('Could not reach the server');
      return null;
    }
  }

  /** Hook into local commits and page hide. Call once. */
  install(): void {
    onSave(() => this.schedulePush());
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this.flush();
      });
      window.addEventListener('pagehide', () => this.flush());
    }
  }
}

export const cloud = new CloudSync(browserDeps());
