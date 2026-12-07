/**
 * Rooms and the hub that owns them. A Room holds the lobby, the members and
 * either the authoritative simulation (coop) or the race standings (race).
 * Nothing here touches sockets: peers are reached through the Peer interface.
 */
import {
  checkModifiers,
  createGame,
  snapshot,
  stateHash,
  targetOf,
  NONE,
  type Action,
  type ScenarioDef,
  type Sim,
  type TimedAction,
} from '@entropy/engine';
import { CHAPTERS, resolveScenario } from '@entropy/procgen';
import {
  HASH_EVERY_TICKS,
  MAX_PLAYERS,
  RESUME_WINDOW_S,
  SLOT_COLORS,
  STEP_EVERY_TICKS,
  encode,
  roomCode,
  type ClientMsg,
  type ErrorCode,
  type PlayerInfo,
  type RaceStanding,
  type RoomInfo,
  type RoomMode,
  type RoomState,
  type ServerMsg,
} from '@entropy/protocol';
import { Matchmaker } from './match.ts';
import { BusyError, type VerifyPool } from './verify-pool.ts';
import { parseReplay, type Verdict } from './verify.ts';

const TICK_MS = 1000 / 20;
const MAX_CATCHUP = 5;
const PING_KEEP_MS = 4000;
const CURSOR_MIN_MS = 100;
const PING_MIN_MS = 250;
const MAX_PINGS = 16;
const HASH_RING = 40;
const SYNC_MIN_MS = 2000;
const END_KEEP_MS = 60_000;
const RACE_GRACE_S = 60;

export interface Peer {
  id: string;
  playerId: string;
  name: string;
  session: string;
  room: Room | null;
  /** slot in `room`, or -1 for a spectator or no room */
  slot: number;
  sendRaw(raw: string): void;
}

export const send = (p: Peer, m: ServerMsg): void => p.sendRaw(encode(m));
export const sendError = (p: Peer, code: ErrorCode, text: string): void => send(p, { t: 'error', code, text });

interface Member {
  slot: number;
  peer: Peer | null;
  session: string;
  playerId: string;
  name: string;
  ready: boolean;
  droppedAt: number;
  /** slot given up: left on purpose or the resume window ran out */
  gone: boolean;
  lastCursor: number;
  lastPing: number;
}

interface RoomOptions {
  pool: VerifyPool;
  /** record the state hash at every broadcast tick (tests) */
  debugHashes?: boolean;
  onClose(room: Room): void;
}

export interface CreateParams {
  mode: RoomMode;
  scenarioId: string;
  mods: string[];
  maxPlayers: number;
  public: boolean;
}

interface Prepared {
  def: ScenarioDef;
  mods: string[];
}

/** Resolve a scenario id and check the modifier set. Returns null when the server cannot play it. */
export function prepareScenario(scenarioId: unknown, mods: unknown): Prepared | null {
  if (typeof scenarioId !== 'string' || scenarioId.length > 80) return null;
  if (!Array.isArray(mods) || mods.length > 40 || !mods.every((m) => typeof m === 'string')) return null;
  const lvl = resolveScenario(scenarioId);
  if (!lvl) return null;
  const all = [...new Set([...(mods as string[]), ...lvl.mods])].sort();
  if (!checkModifiers(all, lvl.def).ok) return null;
  return { def: lvl.def, mods: all };
}

export class Room {
  readonly id = crypto.randomUUID();
  state: RoomState = 'lobby';
  round = 0;
  host = 0;
  members: Member[] = [];
  spectators = new Set<Peer>();
  sim: Sim | null = null;
  /** state hashes by tick (multiples of HASH_EVERY_TICKS, or every broadcast with debugHashes) */
  hashes = new Map<number, number>();
  scenarioId: string;
  mods: string[];
  maxPlayers: number;
  private def: ScenarioDef;
  private unsent: TimedAction[] = [];
  private awaitingStep: { peer: Peer; seq: number; action: Action & { p: number } }[] = [];
  private speed = 1;
  private lastSentUpTo = 0;
  private loopTimer: ReturnType<typeof setInterval> | null = null;
  private acc = 0;
  private last = 0;
  private endedAt = 0;
  private raceDeadline = 0;
  private results = new Map<number, RaceStanding>();
  private inflight = new Set<number>();
  private cursors = new Map<number, { x: number; y: number; dirty: boolean }>();
  private lastSync = new WeakMap<Peer, number>();
  private pings: { slot: number; x: number; y: number; kind: 'look' | 'help' | 'mine' | 'danger'; label?: string; at: number }[] = [];
  private closed = false;

  constructor(
    readonly code: string,
    readonly mode: RoomMode,
    prep: Prepared,
    maxPlayers: number,
    readonly isPublic: boolean,
    private opts: RoomOptions,
  ) {
    this.scenarioId = prep.def.id;
    this.def = prep.def;
    this.mods = prep.mods;
    this.maxPlayers = Math.max(1, Math.min(MAX_PLAYERS, Math.floor(maxPlayers) || 1));
  }

  // ------------------------------------------------------------------ info

  info(): RoomInfo {
    const players: PlayerInfo[] = this.members
      .map((m) => ({ slot: m.slot, name: m.name, color: SLOT_COLORS[m.slot % SLOT_COLORS.length]!, connected: !!m.peer, ready: m.ready }));
    return {
      id: this.id,
      code: this.code,
      mode: this.mode,
      scenarioId: this.scenarioId,
      mods: this.mods,
      maxPlayers: this.maxPlayers,
      public: this.isPublic,
      state: this.state,
      round: this.round,
      host: this.host,
      players,
      spectators: this.spectators.size,
    };
  }

  private connected(): Member[] {
    return this.members.filter((m) => m.peer);
  }

  private everyone(): Peer[] {
    return [...this.connected().map((m) => m.peer!), ...this.spectators];
  }

  broadcast(msg: ServerMsg): void {
    const raw = encode(msg);
    for (const p of this.everyone()) p.sendRaw(raw);
  }

  broadcastRoom(): void {
    const info = this.info();
    for (const m of this.connected()) send(m.peer!, { t: 'room', room: info, you: m.slot });
    for (const s of this.spectators) send(s, { t: 'room', room: info, you: -1 });
  }

  // ------------------------------------------------------------------ membership

  /** Add a peer as a player (lobby only) or a spectator. Returns false after sending an error. */
  join(peer: Peer, spectate: boolean, ready = false): boolean {
    if (!spectate && this.state === 'lobby') {
      if (this.members.length >= this.maxPlayers) {
        sendError(peer, 'full', 'The room is full');
        return false;
      }
      const slot = this.members.length;
      this.members.push({ slot, peer, session: peer.session, playerId: peer.playerId, name: this.isPublic ? `Operator ${slot + 1}` : peer.name, ready, droppedAt: 0, gone: false, lastCursor: 0, lastPing: 0 });
      peer.room = this;
      peer.slot = slot;
      this.fixHost();
      this.broadcastRoom();
      return true;
    }
    if (this.spectators.size >= 16) {
      sendError(peer, 'full', 'All spectator places are taken');
      return false;
    }
    this.spectators.add(peer);
    peer.room = this;
    peer.slot = -1;
    this.broadcastRoom();
    if (this.state !== 'lobby') this.sendStartTo(peer, -1, true);
    return true;
  }

  /** A new connection takes over a member's slot. */
  resume(peer: Peer, m: Member): void {
    const old = m.peer;
    m.peer = peer;
    m.droppedAt = 0;
    peer.session = m.session;
    peer.room = this;
    peer.slot = m.slot;

    if (old && old !== peer) {
      old.room = null;
      old.slot = -1;
    }
    this.broadcastRoom();
    if (this.state !== 'lobby') this.sendStartTo(peer, m.slot, true);
  }

  findBySession(session: string): Member | null {
    return this.members.find((m) => !m.gone && m.session === session) ?? null;
  }

  /** The connection closed. The slot stays for the resume window. */
  disconnect(peer: Peer): void {
    if (this.spectators.delete(peer)) {
      peer.room = null;
      this.broadcastRoom();
      this.checkEmpty();
      return;
    }
    const m = this.members.find((x) => x.peer === peer);
    if (!m) return;
    m.peer = null;
    m.droppedAt = Date.now();
    m.ready = false;
    this.fixHost();
    this.broadcastRoom();
    this.raceCheckDone();
    this.checkEmpty();
  }

  /** The player chose to leave. */
  leave(peer: Peer): void {
    const room = peer.room;
    if (room !== this) return;
    peer.room = null;
    if (this.spectators.delete(peer)) {
      peer.slot = -1;
    } else {
      const m = this.members.find((x) => x.peer === peer);
      if (m) {
        m.peer = null;
        m.gone = true;
        m.ready = false;
        if (this.state === 'lobby') this.compact();
      }
      peer.slot = -1;
    }
    send(peer, { t: 'left' });
    this.fixHost();
    this.broadcastRoom();
    this.raceCheckDone();
    this.checkEmpty();
  }

  /** In the lobby, drop members that are gone and renumber the rest. */
  private compact(): void {
    const oldHost = this.members[this.host];
    this.members = this.members.filter((m) => !m.gone);
    this.members.forEach((m, i) => {
      m.slot = i;
      if (this.isPublic) m.name = `Operator ${i + 1}`;
      if (m.peer) m.peer.slot = i;
    });
    this.host = oldHost && !oldHost.gone ? oldHost.slot : this.connected()[0]?.slot ?? 0;
  }

  private fixHost(): void {
    const cur = this.members[this.host];
    if (cur && cur.peer) return;
    const next = this.connected()[0];
    if (next) this.host = next.slot;
    else if (!cur) this.host = 0;
  }

  private checkEmpty(): void {
    if (this.closed) return;
    if (this.spectators.size === 0 && this.connected().length === 0) {
      const waiting = this.members.some((m) => !m.gone);
      if (!waiting) this.close();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopLoop();
    this.opts.onClose(this);
  }

  // ------------------------------------------------------------------ lobby

  handle(peer: Peer, msg: ClientMsg): void {
    const m = this.members.find((x) => x.peer === peer);
    switch (msg.t) {
      case 'setup':
        return this.setup(peer, m, msg.scenarioId, msg.mods);
      case 'ready':
        if (m && this.state === 'lobby' && typeof msg.ready === 'boolean') {
          m.ready = msg.ready;
          this.broadcastRoom();
        }
        return;
      case 'start':
        return this.startRequest(peer, m);
      case 'act':
        return this.onAct(peer, msg.seq, msg.action);
      case 'cursor':
        return this.onCursor(m, msg.x, msg.y);
      case 'ping':
        return this.onPing(m, msg);
      case 'hash':
        return this.onHash(peer, msg.tick, msg.h);
      case 'result':
        return this.onResult(peer, m, msg.replay);
    }
  }

  private setup(peer: Peer, m: Member | undefined, scenarioId: string, mods: string[]): void {
    if (!m || m.slot !== this.host) return void sendError(peer, 'not-host', 'Only the host can change the scenario');
    if (this.state === 'running') return;
    const prep = prepareScenario(scenarioId, mods);
    if (!prep || (this.mode === 'race' && (!checkModifiers(prep.mods).ranked || prep.def.tags?.includes('sandbox')))) return void sendError(peer, 'bad-scenario', 'This scenario cannot be played here');
    if (this.state === 'ended') {
      this.state = 'lobby';
      this.sim = null;
      this.results.clear();
      this.inflight.clear();
      this.cursors.clear();
      this.pings = [];
      this.compact();
      this.fixHost();
    }
    this.scenarioId = prep.def.id;
    this.def = prep.def;
    this.mods = prep.mods;
    for (const x of this.members) x.ready = false;
    this.broadcastRoom();
  }

  private startRequest(peer: Peer, m: Member | undefined): void {
    if (!m || m.slot !== this.host) return void sendError(peer, 'not-host', 'Only the host can start');
    if (this.state !== 'lobby') return;
    const live = this.connected();
    if (live.length === 0 || !live.every((x) => x.ready)) return void sendError(peer, 'not-ready', 'Not everyone is ready');
    this.begin();
  }

  /** Quick match counts as ready. Anyone can withdraw readiness before the countdown ends. */
  startMatched(): void {
    const live = this.connected();
    if (this.state === 'lobby' && live.length && live.every(member => member.ready)) this.begin();
  }

  private begin(): void {
    for (const m of this.members) if (!m.peer) m.gone = true;
    this.compact();
    this.fixHost();
    this.state = 'running';
    this.round++;
    this.speed = checkModifiers(this.mods).speed;
    const players = this.members.length;
    this.broadcastRoom();
    if (this.mode === 'coop') {
      this.sim = createGame(this.def, this.mods, {}, players);
      this.unsent = [];
      this.lastSentUpTo = 0;
      this.hashes.clear();
      this.acc = 0;
      this.last = performance.now();
      this.loopTimer = setInterval(() => this.loop(), TICK_MS);
    } else {
      this.raceDeadline = Date.now() + (this.def.duration / this.speed + RACE_GRACE_S) * 1000;
    }
    for (const m of this.connected()) this.sendStartTo(m.peer!, m.slot, false);
    for (const s of this.spectators) this.sendStartTo(s, -1, false);
    if (this.mode === 'race') this.broadcast({ t: 'race', standings: this.standings() });
  }

  private sendStartTo(peer: Peer, you: number, withSync: boolean): void {
    send(peer, { t: 'start', mode: this.mode, scenarioId: this.scenarioId, mods: this.mods, players: this.members.length, you });
    if (!withSync) return;
    if (this.mode === 'coop' && this.sim) this.sendSync(peer);
    else if (this.mode === 'race') send(peer, { t: 'race', standings: this.standings() });
    if (this.state === 'ended') send(peer, { t: 'end', status: this.sim?.status === 'won' ? 'won' : 'lost', reason: this.sim?.endReason ?? 'finished' });
  }

  // ------------------------------------------------------------------ coop simulation

  private loop(): void {
    const sim = this.sim;
    if (!sim) return;
    const now = performance.now();
    this.acc += (now - this.last) * this.speed;
    this.last = now;
    let n = 0;
    while (this.acc >= TICK_MS && n < MAX_CATCHUP && sim.status === 'running') {
      this.acc -= TICK_MS;
      n++;
      this.stepOnce(sim);
    }
    if (this.acc > TICK_MS * MAX_CATCHUP) this.acc = TICK_MS * MAX_CATCHUP;
  }

  private stepOnce(sim: Sim): void {
    const logStart = sim.log.length;
    sim.step();
    const events = sim.drain();
    if (this.awaitingStep.length) {
      const applied = sim.log.slice(logStart);
      const accepted = new Set(applied.map((entry) => entry.action));
      const rejected = events.filter((event) => event.type === 'reject');
      for (const input of this.awaitingStep) {
        if (accepted.has(input.action)) {
          const ref = targetOf(sim, input.action);
          if (ref !== NONE) this.cursors.set(input.action.p, { ...sim.refPos(ref), dirty: true });
          continue;
        }
        const why = rejected.shift();
        send(input.peer, { t: 'reject', seq: input.seq, reason: why?.text ?? 'another action took priority' });
      }
      this.unsent.push(...applied);
      this.awaitingStep = [];
    }
    const tick = sim.tick;
    if (tick % HASH_EVERY_TICKS === 0 || this.opts.debugHashes) {
      this.hashes.set(tick, stateHash(sim));
      if (!this.opts.debugHashes && this.hashes.size > HASH_RING) this.hashes.delete(this.hashes.keys().next().value!);
      if (this.opts.debugHashes && this.hashes.size > 4000) this.hashes.delete(this.hashes.keys().next().value!);
    }
    // actions waiting in `unsent` were all applied by this step; it is safe to announce them
    if (this.unsent.length > 0 || tick - this.lastSentUpTo >= STEP_EVERY_TICKS || sim.status !== 'running') this.flush(sim);
    if (sim.status !== 'running') this.endCoop(sim);
  }

  private flush(sim: Sim): void {
    this.broadcast({ t: 'step', upTo: sim.tick, acts: this.unsent });
    this.unsent = [];
    this.lastSentUpTo = sim.tick;
  }

  private endCoop(sim: Sim): void {
    this.stopLoop();
    this.state = 'ended';
    this.endedAt = Date.now();
    this.broadcast({ t: 'end', status: sim.status === 'won' ? 'won' : 'lost', reason: sim.endReason || sim.status });
    this.broadcastRoom();
  }

  private stopLoop(): void {
    if (this.loopTimer) clearInterval(this.loopTimer);
    this.loopTimer = null;
  }

  private sendSync(peer: Peer): void {
    const sim = this.sim;
    if (!sim) return;
    const snap = snapshot(sim);
    // queued actions are announced by the next `step`; keeping them here would run them twice
    snap.data.pending = [];
    send(peer, { t: 'sync', snap, upTo: sim.tick });
  }

  private onAct(peer: Peer, seq: unknown, action: unknown): void {
    const s = typeof seq === 'number' && Number.isFinite(seq) ? seq : 0;
    const sim = this.sim;
    if (this.mode !== 'coop' || this.state !== 'running' || !sim || peer.slot < 0) return void send(peer, { t: 'reject', seq: s, reason: 'not playing' });
    if (!action || typeof action !== 'object' || typeof (action as { t?: unknown }).t !== 'string') return void send(peer, { t: 'reject', seq: s, reason: 'bad action' });
    if ((action as Action).t === 'chaos' && !sim.params.sandbox) return void send(peer, { t: 'reject', seq: s, reason: 'not allowed' });
    const act = { ...(action as Action), p: peer.slot };
    let err: string | null;
    try {
      err = sim.queue(act, sim.tick);
    } catch {
      err = 'bad action';
    }
    if (err) return void send(peer, { t: 'reject', seq: s, reason: err });
    this.awaitingStep.push({ peer, seq: s, action: act });
  }

  private onHash(peer: Peer, tick: unknown, h: unknown): void {
    if (this.mode !== 'coop' || !this.sim || typeof tick !== 'number' || typeof h !== 'number') return;
    const mine = this.hashes.get(tick);
    if (mine === undefined || mine === h) return;
    const now = Date.now();
    if (now - (this.lastSync.get(peer) ?? 0) < SYNC_MIN_MS) return;
    this.lastSync.set(peer, now);
    this.sendSync(peer);
  }

  // ------------------------------------------------------------------ race

  private onResult(peer: Peer, m: Member | undefined, replay: unknown): void {
    if (this.mode !== 'race' || this.state !== 'running' || !m) return;
    if (this.results.has(m.slot) || this.inflight.has(m.slot)) return;
    const none: Verdict = { valid: false, verified: false, score: 0, status: 'lost', time: 0 };
    const shape = parseReplay(replay);
    if (typeof shape === 'string') return this.recordResult(m, replay, { ...none, error: shape });
    const round = this.round;
    const finish = (verdict: Verdict) => {
      if (this.round === round) this.recordResult(m, replay, verdict);
    };
    this.inflight.add(m.slot);
    this.opts.pool.verify(replay).then(
      finish,
      (e) => finish({ ...none, error: e instanceof BusyError ? 'verification busy' : 'verification failed' }),
    );
  }

  private recordResult(m: Member, replay: unknown, v: Verdict): void {
    this.inflight.delete(m.slot);
    if (this.state !== 'running' || this.results.has(m.slot)) return;
    if (v.error) console.warn(`race ${this.code} slot ${m.slot}: result not verified (${v.error})`);
    const r = replay as { scenarioId?: string; mods?: string[] } | null;
    const sameRun = v.valid && !!r && r.scenarioId === this.scenarioId && JSON.stringify([...(r.mods ?? [])].sort()) === JSON.stringify(this.mods);
    const ok = v.valid && v.verified && sameRun;
    this.results.set(m.slot, {
      slot: m.slot,
      name: m.name,
      status: v.valid && (v.status === 'won' || v.status === 'lost') ? (ok ? v.status : 'lost') : 'lost',
      score: ok ? v.score : 0,
      verified: ok,
      time: v.valid ? v.time : 0,
    });
    this.broadcast({ t: 'race', standings: this.standings() });
    this.raceCheckDone();
  }

  standings(): RaceStanding[] {
    const rows: RaceStanding[] = this.members
      .filter((m) => !m.gone || this.results.has(m.slot))
      .map((m) => this.results.get(m.slot) ?? { slot: m.slot, name: m.name, status: 'running' as const, score: 0, verified: false, time: 0 });
    const rank = (r: RaceStanding): number => (r.verified ? 0 : r.status === 'running' ? 2 : 1);
    return rows.sort((a, b) => rank(a) - rank(b) || b.score - a.score || a.time - b.time || a.slot - b.slot);
  }

  private raceCheckDone(): void {
    if (this.mode !== 'race' || this.state !== 'running') return;
    if (this.members.some((m) => !m.gone && !this.results.has(m.slot))) return;
    this.finishRace();
  }

  private finishRace(): void {
    if (this.state !== 'running') return;
    for (const m of this.members) {
      if (!this.results.has(m.slot)) this.results.set(m.slot, { slot: m.slot, name: m.name, status: 'lost', score: 0, verified: false, time: 0 });
    }
    this.state = 'ended';
    this.endedAt = Date.now();
    const standings = this.standings();
    this.broadcast({ t: 'race', standings });
    for (const m of this.connected()) {
      const r = this.results.get(m.slot);
      send(m.peer!, { t: 'end', status: r?.verified && r.status === 'won' ? 'won' : 'lost', reason: 'race finished' });
    }
    for (const s of this.spectators) send(s, { t: 'end', status: 'lost', reason: 'race finished' });
    this.broadcastRoom();
  }

  // ------------------------------------------------------------------ presence

  private onCursor(m: Member | undefined, x: unknown, y: unknown): void {
    if (!m || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const now = Date.now();
    if (now - m.lastCursor < CURSOR_MIN_MS) return;
    m.lastCursor = now;
    this.cursors.set(m.slot, { x, y, dirty: true });
  }

  private onPing(m: Member | undefined, msg: Extract<ClientMsg, { t: 'ping' }>): void {
    if (!m || typeof msg.x !== 'number' || typeof msg.y !== 'number' || !Number.isFinite(msg.x) || !Number.isFinite(msg.y)) return;
    if (!['look', 'help', 'mine', 'danger'].includes(msg.kind)) return;
    const now = Date.now();
    if (now - m.lastPing < PING_MIN_MS) return;
    m.lastPing = now;
    const label = !this.isPublic && typeof msg.label === 'string' ? msg.label.slice(0, 40) : undefined;
    this.pings.push({ slot: m.slot, x: msg.x, y: msg.y, kind: msg.kind, label, at: now });
    if (this.pings.length > MAX_PINGS) this.pings.shift();
  }

  /** Called by the hub at 5 Hz. */
  presence(now: number): void {
    this.pings = this.pings.filter((p) => now - p.at < PING_KEEP_MS);
    const cursors: { slot: number; x: number; y: number }[] = [];
    for (const [slot, c] of this.cursors) {
      if (!c.dirty) continue;
      c.dirty = false;
      cursors.push({ slot, x: c.x, y: c.y });
    }
    if (cursors.length === 0 && this.pings.length === 0) return;
    const pings = this.pings.map((p) => ({ slot: p.slot, x: p.x, y: p.y, kind: p.kind, ...(p.label ? { label: p.label } : {}), age: Math.round((now - p.at)) / 1000 }));
    this.broadcast({ t: 'presence', cursors, pings });
  }

  // ------------------------------------------------------------------ housekeeping

  /** Called by the hub about once a second. */
  sweep(now: number): void {
    if (this.closed) return;
    for (const m of this.members) {
      if (!m.peer && !m.gone && m.droppedAt && now - m.droppedAt > RESUME_WINDOW_S * 1000) {
        m.gone = true;
        if (this.state === 'lobby') this.compact();
        this.fixHost();
        this.broadcastRoom();
      }
    }
    this.raceCheckDone();
    if (this.mode === 'race' && this.state === 'running' && now > this.raceDeadline) this.finishRace();
    if (this.state === 'ended' && now - this.endedAt > END_KEEP_MS) return this.close();
    this.checkEmpty();
  }
}

// ------------------------------------------------------------------ hub

export interface HubOptions {
  pool: VerifyPool;
  debugHashes?: boolean;
  matchWaitMs?: number;
  countdownMs?: number;
}

export class Hub {
  rooms = new Map<string, Room>();
  readonly match: Matchmaker;
  private timer: ReturnType<typeof setInterval>;
  private beat = 0;
  private timeouts = new Set<ReturnType<typeof setTimeout>>();

  constructor(private opts: HubOptions) {
    this.match = new Matchmaker(this, { waitMs: opts.matchWaitMs ?? 10_000, countdownMs: opts.countdownMs ?? 5000 });
    this.timer = setInterval(() => this.tick(), 200);
  }

  stop(): void {
    clearInterval(this.timer);
    for (const t of this.timeouts) clearTimeout(t);
    for (const r of [...this.rooms.values()]) r.close();
  }

  later(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timeouts.delete(t);
      fn();
    }, ms);
    this.timeouts.add(t);
  }

  private tick(): void {
    const now = Date.now();
    for (const r of [...this.rooms.values()]) r.presence(now);
    if (++this.beat % 5 === 0) for (const r of [...this.rooms.values()]) r.sweep(now);
    this.match.tick(now);
  }

  createRoom(p: CreateParams): Room | null {
    const prep = prepareScenario(p.scenarioId, p.mods);
    if (!prep || (p.mode === 'race' && (!checkModifiers(prep.mods).ranked || prep.def.tags?.includes('sandbox')))) return null;
    let code = '';
    do code = roomCode(crypto.getRandomValues(new Uint32Array(1))[0]!);
    while (this.rooms.has(code));
    const room = new Room(code, p.mode, prep, p.maxPlayers, p.public, {
      pool: this.opts.pool,
      debugHashes: this.opts.debugHashes,
      onClose: (r) => this.rooms.delete(r.code),
    });
    this.rooms.set(code, room);
    return room;
  }

  /** A connection closed. */
  disconnect(peer: Peer): void {
    this.match.remove(peer);
    peer.room?.disconnect(peer);
  }

  /** Handle one validated-by-shape message from a peer that has said hello. */
  handle(peer: Peer, msg: ClientMsg): void {
    switch (msg.t) {
      case 'create': {
        if (msg.mode !== 'coop' && msg.mode !== 'race') return sendError(peer, 'bad-message', 'bad mode');
        this.leaveAll(peer);
        const room = this.createRoom({ mode: msg.mode, scenarioId: msg.scenarioId, mods: msg.mods, maxPlayers: Number(msg.maxPlayers), public: msg.public === true });
        if (!room) return sendError(peer, 'bad-scenario', 'This scenario cannot be played here');
        room.join(peer, false);
        return;
      }
      case 'join': {
        if (typeof msg.code !== 'string') return sendError(peer, 'bad-message', 'bad code');
        const room = this.rooms.get(msg.code.trim().toUpperCase());
        if (!room) return sendError(peer, 'no-room', 'No room with this code');
        if (peer.room === room) return;
        this.leaveAll(peer);
        room.join(peer, msg.spectate === true);
        return;
      }
      case 'resume': {
        if (typeof msg.session !== 'string') return sendError(peer, 'resume-failed', 'bad session');
        for (const room of this.rooms.values()) {
          const m = room.findBySession(msg.session);
          if (m) {
            this.leaveAll(peer);
            room.resume(peer, m);
            return;
          }
        }
        return sendError(peer, 'resume-failed', 'The session has expired');
      }
      case 'quick': {
        if ((msg.mode !== 'coop' && msg.mode !== 'race') || !Number.isInteger(msg.band) || !CHAPTERS.some((chapter) => chapter.id === msg.band)) return sendError(peer, 'bad-message', 'bad quick match');
        this.leaveAll(peer);
        this.match.add(peer, msg.mode, msg.band, Date.now());
        return;
      }
      case 'unqueue':
        this.match.remove(peer, true);
        return;
      case 'leave':
        if (peer.room) peer.room.leave(peer);
        else this.match.remove(peer, true);
        return;
      default:
        if (peer.room) peer.room.handle(peer, msg);
    }
  }

  private leaveAll(peer: Peer): void {
    this.match.remove(peer);
    if (peer.room) peer.room.leave(peer);
  }
}
