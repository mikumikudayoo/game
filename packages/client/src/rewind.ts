/**
 * Rewind for introductory levels: a ring of full-state snapshots, one every
 * 5 s of sim time, the last 12 kept (a minute of history). Restoring goes
 * through the engine's `restoreInto`, which cuts the action log back, so a
 * replay of a rewound run describes the final timeline only.
 *
 * Measured (bun, 1200 ticks into the level, snapshot() cost 1 to 4 ms):
 *   level   1:   5 nodes,  3 links,  1 unit :   6 KB as JSON
 *   level  50:  10 nodes,  9 links,  3 units:  13 KB
 *   level 300:  32 nodes, 69 links, 12 units:  55 KB
 *   level 900: 134 nodes, 361 links, 53 units: 273 KB; 12 of them hold about 4 MB of heap
 * So 12 snapshots of the largest level cost a few MB. As a guard for bigger
 * maps the buffer also drops its oldest snapshots once the JSON size of all
 * of them passes MAX_BYTES (always keeping at least 2).
 */
import { restoreInto, snapshot, type ScenarioDef, type Sim, type Snapshot } from '@entropy/engine';
import type { Mode } from './game.ts';

export const SNAP_EVERY_S = 5;
export const MAX_SNAPS = 12;
export const MAX_BYTES = 12 * 1024 * 1024;
/** how far back "Rewind 15 s" goes */
export const REWIND_S = 15;

/**
 * Where rewind is offered: intro-tagged levels and all of chapter 1. Never in
 * endless (no defeat to soften), sandbox (no defeat), iron runs, replays,
 * multiplayer, or the shared daily, weekly and challenge runs.
 */
export function rewindAllowed(def: ScenarioDef, mods: string[], mode: Mode, opts: { watch?: boolean; remote?: boolean; sandbox?: boolean } = {}): boolean {
  if (opts.watch || opts.remote || opts.sandbox) return false;
  if (mods.includes('iron')) return false;
  if (mode !== 'campaign' && mode !== 'quick') return false;
  const tags = def.tags ?? [];
  if (tags.includes('endless') || tags.includes('sandbox')) return false;
  return tags.includes('intro') || (def.level !== undefined && def.level <= 50);
}

interface Entry {
  snap: Snapshot;
  bytes: number;
}

export class RewindBuffer {
  private entries: Entry[] = [];
  private nextTick = 0;
  private every: number;
  /** how many times the player rewound this run */
  count = 0;

  constructor(private sim: Sim) {
    this.every = Math.round(SNAP_EVERY_S * sim.params.tickRate);
  }

  /** Call every frame; takes a snapshot when one is due and the sim is running. */
  sample(): void {
    const s = this.sim;
    if (s.status !== 'running' || s.tick < this.nextTick) return;
    this.nextTick = s.tick + this.every;
    const snap = snapshot(s);
    this.entries.push({ snap, bytes: JSON.stringify(snap).length });
    let total = this.entries.reduce((a, e) => a + e.bytes, 0);
    while (this.entries.length > MAX_SNAPS || (this.entries.length > 2 && total > MAX_BYTES)) total -= this.entries.shift()!.bytes;
  }

  get size(): number {
    return this.entries.length;
  }

  /** Sim time of the snapshot a rewind from now would use, or null when there is none. */
  target(seconds = REWIND_S): Entry | null {
    if (!this.entries.length) return null;
    const want = this.sim.tick - Math.round(seconds * this.sim.params.tickRate);
    let best = this.entries[0]!;
    for (const e of this.entries) if (e.snap.tick <= want) best = e;
    return best;
  }

  /** Restore the snapshot at least `seconds` back (or the oldest). Returns the new sim time in seconds. */
  rewind(seconds = REWIND_S): number | null {
    const e = this.target(seconds);
    if (!e) return null;
    restoreInto(this.sim, e.snap);
    // snapshots from the abandoned future are gone; the next one is due a full interval from here
    this.entries = this.entries.filter((x) => x.snap.tick <= e.snap.tick);
    this.nextTick = this.sim.tick + this.every;
    this.count++;
    return this.sim.time;
  }
}
