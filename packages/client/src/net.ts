/**
 * Browser side of multiplayer: a reconnecting WebSocket client and the
 * driver that runs a co-op simulation from the server's confirmed steps.
 * Everything here talks to a `Transport`, so tests use a fake one.
 */
import { restoreInto, stateHash, validateAction, type Action, type Sim, type Snapshot, type TimedAction } from '@entropy/engine';
import type { Cursor, Ping } from '@entropy/render';
import {
  decode, encode, MAX_SERVER_FRAME_BYTES, HASH_EVERY_TICKS, NET_VERSION, SLOT_COLORS,
  type ClientMsg, type PlayerInfo, type ServerMsg,
} from '@entropy/protocol';
import type { Driver } from './driver.ts';

// ------------------------------------------------------------------ server address

/** "host:port", "http://host" or "https://host/" to a base URL without a trailing slash. Null when empty. */
export function httpBase(server: string): string | null {
  let s = server.trim();
  if (!s) return null;
  if (!/^[a-z]+:\/\//i.test(s)) s = `${/^(localhost|127\.|\[::1\])/i.test(s) ? 'http' : 'https'}://${s}`;
  try {
    const url = new URL(s);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return url.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** WebSocket URL for a server address (http becomes ws, https becomes wss). */
export function wsUrl(server: string): string | null {
  const b = httpBase(server);
  return b ? `${b.replace(/^http/i, 'ws')}/ws` : null;
}

// ------------------------------------------------------------------ transport

export interface Transport {
  send(text: string): void;
  close(): void;
  onMessage(fn: (text: string) => void): void;
  onOpen(fn: () => void): void;
  onClose(fn: () => void): void;
}

export type TransportFactory = (url: string) => Transport;

export const webSocketTransport: TransportFactory = (url) => {
  const ws = new WebSocket(url);
  return {
    send: (t) => ws.send(t),
    close: () => ws.close(),
    onMessage: (fn) => ws.addEventListener('message', (e) => fn(typeof e.data === 'string' ? e.data : '')),
    onOpen: (fn) => ws.addEventListener('open', () => fn()),
    onClose: (fn) => {
      ws.addEventListener('close', () => fn());
      ws.addEventListener('error', () => fn());
    },
  };
};

/** seconds to wait before reconnect attempt n (0-based): 0.5, 1, 2, 4, 8, then 8 */
export function backoff(attempt: number): number {
  return Math.min(8, 0.5 * 2 ** attempt);
}

export type ServerOf<K extends ServerMsg['t']> = Extract<ServerMsg, { t: K }>;
export type ConnState = 'idle' | 'connecting' | 'open' | 'waiting';

export interface NetClientOptions {
  url: string;
  playerId: string;
  name: string;
  transport?: TransportFactory;
  /** timer hooks for tests */
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (h: unknown) => void;
}

/** What NetDriver needs from a client; NetClient implements it. */
export interface NetLink {
  send(m: ClientMsg): boolean;
  on<K extends ServerMsg['t']>(t: K, fn: (m: ServerOf<K>) => void): () => void;
  readonly connected: boolean;
}

export class NetClient implements NetLink {
  state: ConnState = 'idle';
  /** secret for this player, from the latest `welcome` */
  session = '';
  /** the session in force when the room was joined: the one `resume` needs */
  private roomSession = '';
  private inRoom = false;
  private watchCode = '';
  private tr: Transport | null = null;
  private attempt = 0;
  private timer: unknown = null;
  private wanted = false;
  private open = false;
  private handlers = new Map<string, Set<(m: never) => void>>();
  private stateHandlers = new Set<(s: ConnState) => void>();
  private readonly schedule: (fn: () => void, ms: number) => unknown;
  private readonly cancel: (h: unknown) => void;
  private readonly factory: TransportFactory;

  constructor(private opts: NetClientOptions) {
    this.factory = opts.transport ?? webSocketTransport;
    this.schedule = opts.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancel = opts.cancel ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  get connected(): boolean {
    return this.open;
  }

  get hasRoom(): boolean {
    return this.inRoom;
  }

  connect(): void {
    this.wanted = true;
    if (this.tr || this.timer) return;
    this.dial();
  }

  close(): void {
    this.wanted = false;
    this.inRoom = false;
    this.watchCode = '';
    if (this.timer) this.cancel(this.timer);
    this.timer = null;
    const t = this.tr;
    this.tr = null;
    this.open = false;
    t?.close();
    this.setState('idle');
  }

  private setState(s: ConnState): void {
    if (this.state === s) return;
    this.state = s;
    for (const f of this.stateHandlers) f(s);
  }

  onState(fn: (s: ConnState) => void): () => void {
    this.stateHandlers.add(fn);
    return () => this.stateHandlers.delete(fn);
  }

  on<K extends ServerMsg['t']>(t: K, fn: (m: ServerOf<K>) => void): () => void {
    let set = this.handlers.get(t);
    if (!set) this.handlers.set(t, (set = new Set()));
    set.add(fn as (m: never) => void);
    return () => set!.delete(fn as (m: never) => void);
  }

  send(m: ClientMsg): boolean {
    if (!this.tr || !this.open) return false;
    this.tr.send(encode(m));
    return true;
  }

  private dial(): void {
    this.setState('connecting');
    const tr = this.factory(this.opts.url);
    this.tr = tr;
    tr.onOpen(() => {
      if (this.tr !== tr) return;
      this.open = true;
      this.attempt = 0;
      this.send({ t: 'hello', v: NET_VERSION, playerId: this.opts.playerId, name: this.opts.name });
      if (this.inRoom && this.watchCode) this.send({ t: 'join', code: this.watchCode, spectate: true });
      else if (this.inRoom && this.roomSession) this.send({ t: 'resume', session: this.roomSession });
      this.setState('open');
    });
    tr.onMessage((text) => {
      if (this.tr !== tr) return;
      const m = decode<ServerMsg>(text, MAX_SERVER_FRAME_BYTES);
      if (m) this.dispatch(m);
    });
    tr.onClose(() => {
      if (this.tr !== tr) return;
      this.tr = null;
      this.open = false;
      if (!this.wanted) return this.setState('idle');
      this.setState('waiting');
      this.timer = this.schedule(() => {
        this.timer = null;
        if (this.wanted && !this.tr) this.dial();
      }, backoff(this.attempt++) * 1000);
    });
  }

  private dispatch(m: ServerMsg): void {
    switch (m.t) {
      case 'welcome':
        this.session = m.session;
        if (!this.inRoom) this.roomSession = m.session;
        break;
      case 'ping':
        this.send({ t: 'pong', at: m.at });
        break;
      case 'room':
        if (!this.inRoom) this.roomSession = this.session;
        if (this.inRoom && m.you >= 0) this.session = this.roomSession;
        this.watchCode = m.you < 0 ? m.room.code : '';
        this.inRoom = true;
        break;
      case 'left':
        this.inRoom = false;
        break;
      case 'error':
        if (m.code === 'version') this.wanted = false;
        if (m.code === 'resume-failed' || (this.watchCode && m.code === 'no-room')) this.inRoom = false;
        break;
    }
    const set = this.handlers.get(m.t);
    if (set) for (const f of [...set]) (f as (x: ServerMsg) => void)(m);
  }
}

// ------------------------------------------------------------------ co-op driver

export interface NetDriverOptions {
  players?: PlayerInfo[];
  /** shows a server rejection to the player */
  onReject?: (reason: string) => void;
  /** seconds a ping stays visible */
  pingLife?: number;
}

/** Ticks behind the server beyond which the driver stops waiting for real time and catches up. */
const CATCH_UP_AFTER = 10;
const CATCH_UP_PER_FRAME = 8;
const STALL_S = 0.5;

/**
 * Steps the local simulation in real time, never past the tick the server
 * has confirmed, and applies the server's actions on exactly their ticks.
 * `you` below 0 means spectating: nothing can be issued.
 */
export class NetDriver implements Driver {
  readonly player: number;
  readonly canPause = false;
  readonly canSpeed = false;
  /** highest tick the server has confirmed */
  upTo = 0;
  private acc = 0;
  private clock = 0;
  private stalled = 0;
  private acts: TimedAction[] = [];
  private seq = 0;
  private lastHash = -1;
  private lastCursor = -1;
  private players: PlayerInfo[] = [];
  private cur = new Map<number, { x: number; y: number; seen: number }>();
  private pingList: { slot: number; x: number; y: number; kind: Ping['kind']; label?: string; at: number }[] = [];
  private offs: (() => void)[] = [];

  constructor(readonly sim: Sim, private link: NetLink, you: number, private opts: NetDriverOptions = {}) {
    this.player = you;
    this.players = opts.players ?? [];
    this.upTo = sim.tick;
    this.lastHash = Math.floor(sim.tick / HASH_EVERY_TICKS) * HASH_EVERY_TICKS;
    this.offs.push(
      link.on('step', (m) => this.onStep(m.upTo, m.acts)),
      link.on('sync', (m) => this.onSync(m.snap, m.upTo)),
      link.on('reject', (m) => this.opts.onReject?.(m.reason)),
      link.on('room', (m) => (this.players = m.room.players)),
      link.on('presence', (m) => {
        for (const c of m.cursors) this.cur.set(c.slot, { x: c.x, y: c.y, seen: this.clock });
        this.pingList = m.pings.map((p) => ({ slot: p.slot, x: p.x, y: p.y, kind: p.kind, label: p.label, at: this.clock - p.age }));
      }),
    );
  }

  get spectating(): boolean {
    return this.player < 0;
  }

  private onStep(upTo: number, acts: TimedAction[]): void {
    for (const a of acts) if (a.tick >= this.sim.tick) this.acts.push(a);
    if (upTo > this.upTo) this.upTo = upTo;
  }

  private onSync(snap: Snapshot, upTo: number): void {
    restoreInto(this.sim, snap);
    this.acts = this.acts.filter((a) => a.tick >= snap.tick);
    if (this.sim.status === 'won' || this.sim.status === 'lost') this.sim.emit({ type: this.sim.status, text: this.sim.endReason });
    this.upTo = Math.max(upTo, snap.tick);
    this.acc = 0;
    this.lastHash = Math.floor(snap.tick / HASH_EVERY_TICKS) * HASH_EVERY_TICKS;
  }

  issue(a: Action): string | null {
    if (this.spectating) return 'Watching';
    const act: Action = { ...a, p: this.player };
    const err = validateAction(this.sim, act);
    if (err) return err;
    if (!this.link.send({ t: 'act', seq: ++this.seq, action: act })) return 'Not connected';
    return null;
  }

  advance(frameDt: number, speed: number): number {
    const sim = this.sim;
    const dt = sim.dt;
    const dtc = Math.min(0.25, frameDt);
    this.clock += dtc;
    this.acc += dtc * speed;
    const catchUp = this.upTo - sim.tick > CATCH_UP_AFTER;
    let n = 0;
    while (sim.status === 'running' && sim.tick < this.upTo && (catchUp ? n < CATCH_UP_PER_FRAME : this.acc >= dt)) {
      this.stepOne();
      if (!catchUp) this.acc -= dt;
      n++;
    }
    if (catchUp) this.acc = 0;
    else if (sim.tick >= this.upTo) this.acc = Math.min(this.acc, dt);
    if (n === 0 && sim.status === 'running' && sim.tick >= this.upTo) this.stalled += dtc;
    else if (n > 0) this.stalled = 0;
    return n;
  }

  private stepOne(): void {
    const sim = this.sim;
    if (this.acts.length) {
      const keep: TimedAction[] = [];
      for (const a of this.acts) {
        if (a.tick <= sim.tick) sim.pending.push({ tick: sim.tick, action: a.action });
        else keep.push(a);
      }
      this.acts = keep;
    }
    sim.step();
    if (sim.tick % HASH_EVERY_TICKS === 0 && sim.tick !== this.lastHash) {
      this.lastHash = sim.tick;
      this.link.send({ t: 'hash', tick: sim.tick, h: stateHash(sim) });
    }
  }

  alpha(): number {
    return Math.min(1, this.acc / this.sim.dt);
  }

  private who(slot: number): { color: string; name: string } {
    const p = this.players.find((x) => x.slot === slot);
    return { color: SLOT_COLORS[slot % SLOT_COLORS.length]!, name: p?.name ?? `Player ${slot + 1}` };
  }

  cursors(): Cursor[] {
    return [...this.cur].filter(([slot, c]) => slot !== this.player && this.clock - c.seen < 3)
      .map(([slot, c]) => ({ x: c.x, y: c.y, ...this.who(slot) }));
  }

  pings(): Ping[] {
    const life = this.opts.pingLife ?? 4;
    return this.pingList
      .filter((p) => this.clock - p.at < life)
      .map((p) => ({ x: p.x, y: p.y, kind: p.kind, label: p.label, age: this.clock - p.at, color: this.who(p.slot).color }));
  }

  sendPing(p: Omit<Ping, 'age' | 'color'>): void {
    if (this.spectating) return;
    this.link.send({ t: 'ping', x: p.x, y: p.y, kind: p.kind, ...(p.label ? { label: p.label } : {}) });
  }

  sendCursor(x: number, y: number): void {
    if (this.spectating) return;
    if (this.lastCursor >= 0 && this.clock - this.lastCursor < 0.1) return;
    this.lastCursor = this.clock;
    this.link.send({ t: 'cursor', x, y });
  }

  status(): string | null {
    if (!this.link.connected) return 'Reconnecting…';
    if (this.stalled > STALL_S) return 'Waiting for the server';
    return null;
  }

  dispose(): void {
    for (const f of this.offs) f();
    this.offs = [];
  }
}
