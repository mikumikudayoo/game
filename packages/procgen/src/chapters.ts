/**
 * Campaign structure: chapters, the level at which each mechanic is
 * introduced, and the difficulty curve. Levels are numbered from 1 with no
 * upper limit: adding chapter 13 adds levels 1001 onward without touching
 * existing identifiers or progress.
 */

export interface ChapterDef {
  id: number;
  from: number;
  to: number;
  title: string;
  theme: string;
  /** mechanic id -> level that introduces it */
  intro: Record<string, number>;
  /** regions on the map */
  regions: [number, number];
  /** difficulty range across the chapter (0..1) */
  diff: [number, number];
}

export const CHAPTERS: ChapterDef[] = [
  { id: 1, from: 1, to: 50, title: 'Party Lines', theme: 'Simple connections and telephone circuits', intro: { basics: 1, trunks: 18, cells: 34 }, regions: [1, 1], diff: [0, 0.12] },
  { id: 2, from: 51, to: 100, title: 'Packets', theme: 'Internet routing and basic resource management', intro: { routing: 51, web: 55, dns: 68, monitoring: 84 }, regions: [1, 1], diff: [0.08, 0.2] },
  { id: 3, from: 101, to: 200, title: 'Live Wires', theme: 'Power distribution and infrastructure dependencies', intro: { power: 101, storage: 110, shedding: 120, priority: 128, backup: 136, flow: 146, wear: 165, blackstart: 178 }, regions: [1, 1], diff: [0.15, 0.32] },
  { id: 4, from: 201, to: 300, title: 'Hot Aisle', theme: 'Computing systems and more complex networks', intro: { compute: 201, cooling: 208, queues: 220, memory: 234, virtualization: 248, cache: 262, lb: 276 }, regions: [1, 1], diff: [0.28, 0.42] },
  { id: 5, from: 301, to: 400, title: 'Chain of Trust', theme: 'Cryptography and authentication', intro: { certs: 301, auth: 314, keys: 328, chain: 345, time: 362, satellite: 380 }, regions: [1, 2], diff: [0.38, 0.52] },
  { id: 6, from: 401, to: 500, title: 'Quorum', theme: 'Telecommunications, concurrency and distributed services', intro: { broadcast: 401, consensus: 415, replication: 435, deadlock: 455, integrity: 475 }, regions: [1, 2], diff: [0.48, 0.6] },
  { id: 7, from: 501, to: 600, title: 'Domino', theme: 'Fault tolerance and compound incidents', intro: { scada: 501, srlg: 520 }, regions: [2, 2], diff: [0.56, 0.68] },
  { id: 8, from: 601, to: 700, title: 'Regional Grid', theme: 'Large regional infrastructure systems', intro: { water: 620 }, regions: [2, 3], diff: [0.64, 0.75] },
  { id: 9, from: 701, to: 800, title: 'Undersea', theme: 'International connectivity and cross-domain failures', intro: { international: 701 }, regions: [2, 3], diff: [0.72, 0.82] },
  { id: 10, from: 801, to: 900, title: 'Wildfire Season', theme: 'Complex, evolving emergencies', intro: {}, regions: [3, 3], diff: [0.8, 0.9] },
  { id: 11, from: 901, to: 999, title: 'Everything Is Down', theme: 'Extremely demanding global simulations', intro: {}, regions: [3, 4], diff: [0.88, 0.98] },
  { id: 12, from: 1000, to: 1000, title: 'Entropy', theme: 'The final shift: every domain at once', intro: {}, regions: [4, 4], diff: [1, 1] },
];

/** The main campaign currently has this many levels. Not a hard limit. */
export const MAIN_LEVELS = CHAPTERS[CHAPTERS.length - 1]!.to;

export function chapterOf(n: number): ChapterDef {
  for (const c of CHAPTERS) if (n >= c.from && n <= c.to) return c;
  // past the last defined chapter: reuse the hardest chapter's rules
  return CHAPTERS[CHAPTERS.length - 2]!;
}

const INTRO: [string, number][] = CHAPTERS.flatMap((c) => Object.entries(c.intro)).sort((a, b) => a[1] - b[1]);

/** Mechanics active at level n (cumulative). */
export function mechanicsAt(n: number): string[] {
  return INTRO.filter(([, lv]) => lv <= n).map(([m]) => m);
}

/** Mechanics introduced exactly at level n. */
export function introducedAt(n: number): string[] {
  return INTRO.filter(([, lv]) => lv === n).map(([m]) => m);
}

/** Level that introduces a mechanic, if any. */
export function introLevel(mechanic: string): number | null {
  const e = INTRO.find(([m]) => m === mechanic);
  return e ? e[1] : null;
}

export type LevelKind = 'normal' | 'intro' | 'milestone' | 'crisis' | 'finale';

export function levelKind(n: number): LevelKind {
  const c = chapterOf(n);
  if (n === 1000) return 'finale';
  if (introducedAt(n).length) return 'intro';
  if (n === c.to) return 'crisis';
  if (n % 10 === 0) return 'milestone';
  return 'normal';
}

/**
 * Difficulty 0..1. Rises through each chapter; each new chapter starts a
 * little below where the last ended, so new mechanics are learned at a
 * slightly gentler pace. Milestones and crises spike; intro levels dip.
 */
export function difficultyAt(n: number): number {
  const c = chapterOf(n);
  const span = Math.max(1, c.to - c.from);
  const pos = Math.min(1, Math.max(0, (n - c.from) / span));
  let d = c.diff[0] + (c.diff[1] - c.diff[0]) * pos;
  const k = levelKind(n);
  if (k === 'intro') d -= 0.06;
  else if (k === 'milestone') d += 0.04;
  else if (k === 'crisis') d += 0.08;
  if (n > MAIN_LEVELS) d = Math.min(1, 0.98 + (n - MAIN_LEVELS) * 0.0005);
  return Math.max(0, Math.min(1, d));
}
