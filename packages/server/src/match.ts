/** Quick match: queues keyed by (mode, band) that turn into public rooms. */
import { chapterMapLevel, chapterOf, newSeed, systemsLevel } from '@entropy/procgen';
import { encode, type RoomMode, type ServerMsg } from '@entropy/protocol';
import type { Hub, Peer } from './rooms.ts';

const FULL_AT = 4;
const MIN_PLAYERS = 2;

interface Waiter {
  peer: Peer;
  since: number;
}

export interface MatchOptions {
  /** how long two or more players wait before a room is made */
  waitMs: number;
  /** delay between the room being announced and the game starting */
  countdownMs: number;
}

const sendTo = (p: Peer, m: ServerMsg): void => p.sendRaw(encode(m));

export class Matchmaker {
  private queues = new Map<string, { mode: RoomMode; band: number; list: Waiter[] }>();

  constructor(
    private hub: Hub,
    private opts: MatchOptions,
  ) {}

  add(peer: Peer, mode: RoomMode, band: number, now: number): void {
    // A listed lobby shares the newcomer's chapter and mode. Its host still controls the ready check.
    for (const room of this.hub.rooms.values()) {
      const level = systemsLevel(room.scenarioId);
      if (room.isPublic && room.mode === mode && room.state === 'lobby' && room.members.length < room.maxPlayers
        && level !== null && chapterOf(level).id === band) {
        room.join(peer, false, true);
        return;
      }
    }
    const key = `${mode}:${band}`;
    let q = this.queues.get(key);
    if (!q) this.queues.set(key, (q = { mode, band, list: [] }));
    q.list.push({ peer, since: now });
    this.announce(q);
    this.check(key, now);
  }

  remove(peer: Peer, notify = false): void {
    for (const [key, q] of this.queues) {
      const i = q.list.findIndex((w) => w.peer === peer);
      if (i < 0) continue;
      q.list.splice(i, 1);
      if (notify) sendTo(peer, { t: 'left' });
      if (q.list.length === 0) this.queues.delete(key);
      else this.announce(q);
    }
  }

  tick(now: number): void {
    for (const key of [...this.queues.keys()]) this.check(key, now);
  }

  private announce(q: { mode: RoomMode; band: number; list: Waiter[] }): void {
    for (const w of q.list) sendTo(w.peer, { t: 'queued', mode: q.mode, band: q.band, waiting: q.list.length });
  }

  private check(key: string, now: number): void {
    const q = this.queues.get(key);
    if (!q) return;
    const oldest = q.list[0];
    if (!oldest) return;
    const ready = q.list.length >= FULL_AT || (q.list.length >= MIN_PLAYERS && now - oldest.since >= this.opts.waitMs);
    if (!ready) return;
    const group = q.list.splice(0, FULL_AT);
    if (q.list.length === 0) this.queues.delete(key);
    else this.announce(q);
    this.makeRoom(q.mode, q.band, group.map((w) => w.peer));
  }

  private makeRoom(mode: RoomMode, band: number, peers: Peer[]): void {
    const n = chapterMapLevel(band);
    const scenarioId = `custom:${String(n).padStart(4, '0')}:${newSeed()}`;
    const room = this.hub.createRoom({ mode, scenarioId, mods: [], maxPlayers: FULL_AT, public: true });
    if (!room) {
      for (const p of peers) sendTo(p, { t: 'error', code: 'bad-scenario', text: 'Could not build a match' });
      return;
    }
    for (const p of peers) room.join(p, false, true);
    this.hub.later(this.opts.countdownMs, () => room.startMatched());
  }
}
