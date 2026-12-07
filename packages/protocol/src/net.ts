/**
 * Network protocol between the client and the game server. JSON text frames
 * over one WebSocket at /ws. Both sides import these types; nothing here
 * runs code except the small helpers at the bottom.
 *
 * Two room modes:
 *
 *   coop  up to 8 players share one simulation. The server runs the
 *         authoritative copy and decides on which tick every action runs.
 *         Clients run the same deterministic simulation and only step up to
 *         the tick the server has confirmed (`step.upTo`), applying the
 *         confirmed actions on exactly their ticks. Same inputs on the same
 *         ticks give the same state everywhere; `hash` messages catch the
 *         rare case where that fails, and the server answers with `sync`.
 *
 *   race  every player plays the same scenario on their own machine, with
 *         no pausing. At the end each client sends its replay; the server
 *         re-simulates it, and only verified results are ranked.
 *
 * Spectators join a room without a slot. They receive the same `start`,
 * `step` and `sync` messages and can never act.
 *
 * Reconnection: `welcome.session` is a secret for this connection's
 * player. After a drop, a new connection sends `hello` and then `resume`
 * with it; the server keeps a disconnected player's slot for
 * RESUME_WINDOW_S seconds and answers with `room` and `sync`.
 *
 * The server never trusts a client's player index: it sets `p` on every
 * action to the sender's slot.
 */
import type { Action, ReplayData, Snapshot, TimedAction } from '@entropy/engine';

/** Bump when deterministic game behavior or room synchronization changes. */
export const NET_VERSION = 2;
export const MAX_PLAYERS = 8;
/** how long a dropped player's slot is kept */
export const RESUME_WINDOW_S = 60;
/** the server sends `step` at least this often (in ticks), with or without actions */
export const STEP_EVERY_TICKS = 2;
/** clients send their state hash every this many ticks; the server compares */
export const HASH_EVERY_TICKS = 100;
/** largest accepted frame, in bytes */
export const MAX_FRAME_BYTES = 256 * 1024;
/** A server snapshot includes the full graph, routing tables and action history. */
export const MAX_SERVER_FRAME_BYTES = 16 * 1024 * 1024;

export type RoomMode = 'coop' | 'race';
export type RoomState = 'lobby' | 'running' | 'ended';

export interface PlayerInfo {
  slot: number;
  name: string;
  /** display color, chosen by the server from a fixed palette by slot */
  color: string;
  connected: boolean;
  ready: boolean;
}

export interface RoomInfo {
  id: string;
  /** short code to share, e.g. "K3X9Q" */
  code: string;
  mode: RoomMode;
  /** any id resolveScenario() accepts: main:0042, daily:…, custom:…, endless:… */
  scenarioId: string;
  mods: string[];
  maxPlayers: number;
  public: boolean;
  state: RoomState;
  /** Incremented for each shift in the same room. */
  round: number;
  /** slot of the host (may start the game, change the scenario) */
  host: number;
  players: PlayerInfo[];
  spectators: number;
}

export interface RaceStanding {
  slot: number;
  name: string;
  status: 'running' | 'won' | 'lost';
  score: number;
  /** the server re-simulated the replay and got the same result */
  verified: boolean;
  time: number;
}

// ------------------------------------------------------------------ client → server

export type ClientMsg =
  | { t: 'hello'; v: number; playerId: string; name: string }
  | { t: 'resume'; session: string }
  | { t: 'create'; mode: RoomMode; scenarioId: string; mods: string[]; maxPlayers: number; public: boolean }
  /** join by code; spectate joins without a slot (also allowed while running) */
  | { t: 'join'; code: string; spectate?: boolean }
  /** matchmaking: band is a campaign chapter whose systems the player has met */
  | { t: 'quick'; mode: RoomMode; band: number }
  | { t: 'unqueue' }
  /** host only, in the lobby */
  | { t: 'setup'; scenarioId: string; mods: string[] }
  | { t: 'ready'; ready: boolean }
  /** host only: start when everyone connected is ready */
  | { t: 'start' }
  | { t: 'leave' }
  /** coop: an action to run. `seq` is echoed in `reject`. */
  | { t: 'act'; seq: number; action: Action }
  | { t: 'cursor'; x: number; y: number }
  | { t: 'ping'; x: number; y: number; kind: 'look' | 'help' | 'mine' | 'danger'; label?: string }
  /** coop: state hash at a tick that is a multiple of HASH_EVERY_TICKS */
  | { t: 'hash'; tick: number; h: number }
  /** race: the finished run */
  | { t: 'result'; replay: ReplayData }
  | { t: 'pong'; at: number };

// ------------------------------------------------------------------ server → client

export type ServerMsg =
  | { t: 'welcome'; v: number; session: string; time: number }
  /** room state changed; `you` is your slot, or -1 when spectating */
  | { t: 'room'; room: RoomInfo; you: number }
  | { t: 'left' }
  | { t: 'queued'; mode: RoomMode; band: number; waiting: number }
  /**
   * The game begins. Build the simulation with
   * createGame(resolveScenario(scenarioId).def, mods, {}, players) and wait
   * for `step` (or `sync`, when joining a running game).
   */
  | { t: 'start'; mode: RoomMode; scenarioId: string; mods: string[]; players: number; you: number }
  /**
   * coop: every action that runs at a tick <= upTo is in this message or an
   * earlier one; the client may simulate up to and including tick upTo - 1
   * (so that `sim.tick` reaches upTo). Actions are listed in execution order.
   */
  | { t: 'step'; upTo: number; acts: TimedAction[] }
  /** coop: full state, for a late join, a resume or after a hash mismatch */
  | { t: 'sync'; snap: Snapshot; upTo: number }
  | { t: 'reject'; seq: number; reason: string }
  | { t: 'presence'; cursors: { slot: number; x: number; y: number }[]; pings: { slot: number; x: number; y: number; kind: 'look' | 'help' | 'mine' | 'danger'; label?: string; age: number }[] }
  | { t: 'race'; standings: RaceStanding[] }
  | { t: 'end'; status: 'won' | 'lost'; reason: string }
  | { t: 'error'; code: ErrorCode; text: string }
  | { t: 'ping'; at: number };

export type ErrorCode =
  | 'version'      // NET_VERSION differs: update the client
  | 'bad-message'  // could not parse or validate a frame
  | 'no-room'      // unknown code, or the room is gone
  | 'full'
  | 'not-host'
  | 'not-ready'
  | 'bad-scenario' // the server cannot build this scenario id
  | 'resume-failed'
  | 'rate';        // too many messages

// ------------------------------------------------------------------ helpers

/** Fixed slot colors, chosen to stay apart from the status colors. */
export const SLOT_COLORS = ['#2de2e6', '#ff4fd8', '#ffd166', '#7cff6b', '#b388ff', '#ff9f43', '#4da3ff', '#f0f0f0'];

export function encode(m: ClientMsg | ServerMsg): string {
  return JSON.stringify(m);
}

/** Parse a frame; returns null for anything that is not an object with a string `t`. */
export function decode<T extends { t: string }>(raw: string | ArrayBuffer | Uint8Array, limit = MAX_FRAME_BYTES): T | null {
  try {
    const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
    if (text.length > limit) return null;
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && typeof (v as { t?: unknown }).t === 'string' ? (v as T) : null;
  } catch {
    return null;
  }
}

/** Short room code from a number: 5 characters, no 0/O/1/I. */
export function roomCode(n: number): string {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  let x = Math.floor(Math.abs(n));
  for (let i = 0; i < 5; i++) {
    s += A[x % A.length];
    x = Math.floor(x / A.length);
  }
  return s;
}

// ------------------------------------------------------------------ HTTP API
//
// Served by the same process as the WebSocket. JSON bodies. Requests that
// need an identity send `Authorization: Bearer <token>` and `X-Player: <playerId>`.
//
//   POST /api/register   RegisterRequest → RegisterReply
//        First contact for a save. Creates the account for playerId and
//        returns its token. The server stores only a hash of the token.
//        Registering an existing playerId fails with 409.
//   GET  /api/save       → SaveData, or 404 when nothing is stored yet
//   PUT  /api/save       SaveData → SaveData
//        The server merges the upload with what it has (mergeSaves), stores
//        the result and returns it; the client replaces its save with it.
//   POST /api/results    ResultRequest → ResultReply
//        Daily, weekly and challenge results. The server rebuilds the level
//        from replay.scenarioId, re-simulates the replay and stores the
//        score only when the final hash and status match.
//   GET  /api/board?scenario=<id>&mods=<comma-separated ids>&limit=<n>  → BoardReply (verified results only, best per player)
//   GET  /healthz        → "ok"
//
// Linking a second device: the player copies a link code (linkCode) from
// the first device and enters it on the second, which then uses the same
// playerId and token and pulls the save.

export interface RegisterRequest {
  playerId: string;
  name: string;
}
export interface RegisterReply {
  token: string;
}
export interface ResultRequest {
  replay: ReplayData;
  name: string;
}
export interface ResultReply {
  verified: boolean;
  score: number;
  /** 1-based place among verified results for this scenario, or null when not verified */
  rank: number | null;
}
export interface BoardEntry {
  name: string;
  score: number;
  status: string;
  /** seconds survived */
  time: number;
  /** ms since epoch */
  date: number;
}
export interface BoardReply {
  scenario: string;
  entries: BoardEntry[];
}

/** "E1L-<playerId>-<token>": what a player copies to link another device. */
export function linkCode(playerId: string, token: string): string {
  return `E1L-${playerId}-${token}`;
}

export function parseLinkCode(code: string): { playerId: string; token: string } | null {
  const m = /^E1L-([0-9a-f]{8,64})-([A-Za-z0-9_-]{16,128})$/.exec(code.trim());
  return m ? { playerId: m[1]!, token: m[2]! } : null;
}
