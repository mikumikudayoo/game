/**
 * The campaign manifest: which levels exist, in what order, where each one
 * comes from, and when it unlocks.
 *
 * Identifiers are stable strings ("main:0042") and never reused. Progress is
 * keyed by them, so a later content version can regenerate, rebalance or
 * replace a level without losing anyone's records; a level that is retired
 * or renumbered gets an alias so old records follow it.
 *
 * The manifest describes levels; it does not hold 1000 level definitions.
 * Generated levels are rebuilt on demand from (campaign, number, generator
 * version, attempt), and the attempt per level comes from validation data
 * recorded offline by the reference bot.
 */
import { brownout, datacenter, firstCall, deadlockLesson, queuesLesson, replicationLesson, timeLesson } from '@entropy/content';
import type { ScenarioDef } from '@entropy/engine';
import { CHAPTERS, type ChapterDef, chapterOf, difficultyAt, introducedAt, type LevelKind, levelKind, MAIN_LEVELS } from './chapters.ts';
import { finale } from './finale.ts';
import { GEN_VERSION, generateLevel, levelId } from './generate.ts';
import validation from '../data/main.validation.json' with { type: 'json' };

/** Bump when existing level content changes in a way records should notice. */
export const CONTENT_VERSION = 2;

export type LevelSource =
  | { type: 'generated'; gen: number; attempt: number; intensity: number }
  | { type: 'handcrafted'; scenario: string };

export interface LevelEntry {
  id: string;
  n: number;
  chapter: number;
  kind: LevelKind;
  difficulty: number;
  /** mechanics this level introduces */
  introduces: string[];
  source: LevelSource;
}

/** What the offline tuning run recorded for one level. */
export interface LevelTuning {
  /** layout re-roll index (0 = first) */
  a?: number;
  /** intensity knob */
  i?: number;
  /** uptime the reference controller reached */
  par?: number;
  /** did the run end with an accepted level (expert wins, idle loses) */
  ok?: boolean;
}

export interface ValidationData {
  campaign: string;
  genVersion: number;
  /** level number -> tuning, for levels that have been through the tuner */
  levels: Record<string, LevelTuning>;
  checkedAt?: string;
}

const VALIDATION = validation as ValidationData;

const HANDCRAFTED: Record<number, { scenario: string; make: () => ScenarioDef }> = {
  1: { scenario: 'first-call', make: firstCall },
  150: { scenario: 'brownout', make: brownout },
  220: { scenario: 'lesson-queues', make: queuesLesson },
  362: { scenario: 'lesson-time', make: timeLesson },
  435: { scenario: 'lesson-replication', make: replicationLesson },
  455: { scenario: 'lesson-deadlock', make: deadlockLesson },
  850: { scenario: 'datacenter', make: datacenter },
  1000: { scenario: 'finale', make: finale },
};

/** Old id -> current id. Empty for content version 1. */
export const ALIASES: Record<string, string> = {};

export function resolveAlias(id: string): string {
  let cur = id;
  for (let hop = 0; hop < 8 && ALIASES[cur]; hop++) cur = ALIASES[cur]!;
  return cur;
}

export function tuningFor(n: number): LevelTuning {
  if (VALIDATION.genVersion !== GEN_VERSION) return {};
  return VALIDATION.levels[String(n)] ?? {};
}

export function levelEntry(n: number, campaign = 'main'): LevelEntry {
  const hc = campaign === 'main' ? HANDCRAFTED[n] : undefined;
  return {
    id: levelId(n, campaign),
    n,
    chapter: chapterOf(n).id,
    kind: levelKind(n),
    difficulty: difficultyAt(n),
    introduces: introducedAt(n),
    source: hc ? { type: 'handcrafted', scenario: hc.scenario } : { type: 'generated', gen: GEN_VERSION, attempt: tuningFor(n).a ?? 0, intensity: tuningFor(n).i ?? 0 },
  };
}

export interface CampaignManifest {
  id: string;
  name: string;
  contentVersion: number;
  genVersion: number;
  chapters: ChapterDef[];
  count: number;
  entry(n: number): LevelEntry;
}

export const MAIN: CampaignManifest = {
  id: 'main',
  name: 'Everything Is Down',
  contentVersion: CONTENT_VERSION,
  genVersion: GEN_VERSION,
  chapters: CHAPTERS,
  count: MAIN_LEVELS,
  entry: (n) => levelEntry(n, 'main'),
};

const cache = new Map<string, ScenarioDef>();

/** Build the playable definition for a level. Deterministic; cached. */
export function loadLevel(n: number, campaign = 'main'): ScenarioDef {
  const e = levelEntry(n, campaign);
  const key = `${e.id}:${e.source.type === 'generated' ? `g${e.source.gen}a${e.source.attempt}i${e.source.intensity}` : e.source.scenario}`;
  const hit = cache.get(key);
  if (hit) return structuredClone(hit);
  let def: ScenarioDef;
  if (e.source.type === 'handcrafted') {
    def = HANDCRAFTED[n]!.make();
    // records are keyed by the campaign id, whatever the scenario calls itself
    def = { ...def, id: e.id, level: n, chapter: e.chapter, contentVersion: CONTENT_VERSION };
  } else {
    def = generateLevel(n, { campaign, attempt: e.source.attempt, intensity: e.source.intensity });
  }
  const par = campaign === 'main' ? tuningFor(n).par : undefined;
  if (par !== undefined) def.par = par;
  if (cache.size > 24) cache.delete(cache.keys().next().value!);
  cache.set(key, def);
  return structuredClone(def);
}

/** Level number from an id like "main:0042". */
export function levelNumber(id: string): number | null {
  const m = /^[a-z0-9-]+:(\d+)$/.exec(resolveAlias(id));
  return m ? Number(m[1]) : null;
}

// ------------------------------------------------------------------ unlocks

/**
 * Unlock rules, kept forgiving on purpose:
 *  - levels open in order, but you may run one level ahead of your last win,
 *    so a single hard level never stops you cold;
 *  - a new chapter opens when the previous chapter's crisis is won, or when
 *    three quarters of that chapter is won;
 *  - an intro level is never skippable: it is the only place a mechanic is
 *    taught, so the level after it waits for it.
 */
export function unlockedLevels(won: (id: string) => boolean, m: CampaignManifest = MAIN, upTo = m.count): Set<number> {
  const out = new Set<number>();
  const wonN = (n: number) => won(levelId(n, m.id));
  let chapterWins = 0;
  let chapterId = 0;
  for (let n = 1; n <= upTo; n++) {
    const ch = chapterOf(n);
    if (ch.id !== chapterId) {
      if (n > 1) {
        const prev = chapterOf(n - 1);
        const total = prev.to - prev.from + 1;
        const crisisWon = wonN(prev.to);
        if (!crisisWon && chapterWins < Math.ceil(total * 0.75)) break;
      }
      chapterId = ch.id;
      chapterWins = 0;
    }
    let open = n === 1 || wonN(n - 1);
    if (!open && n > 2 && out.has(n - 1) && wonN(n - 2) && levelKind(n - 1) !== 'intro') open = true;
    if (!open && n > 1 && ch.from === n) open = true; // first level of an opened chapter
    if (!open) break;
    out.add(n);
    if (wonN(n)) chapterWins++;
  }
  return out;
}

/** The level a player should be pointed at next. */
export function nextLevel(won: (id: string) => boolean, m: CampaignManifest = MAIN): number {
  const open = unlockedLevels(won, m);
  for (const n of open) if (!won(levelId(n, m.id))) return n;
  return Math.max(1, ...open);
}

export interface LevelPreview {
  entry: LevelEntry;
  title: string;
  brief: string;
  duration: number;
  regions: number;
  nodes: number;
  crews: number;
  mechanics: string[];
}

const previews = new Map<string, LevelPreview>();

/** Title, brief and size of a level without the cost of building it. */
export function previewLevel(n: number, campaign = 'main'): LevelPreview {
  const e = levelEntry(n, campaign);
  const hit = previews.get(e.id);
  if (hit) return hit;
  const def =
    e.source.type === 'handcrafted'
      ? HANDCRAFTED[n]!.make()
      : generateLevel(n, { campaign, attempt: e.source.attempt, intensity: e.source.intensity, preview: true });
  const p: LevelPreview = {
    entry: e,
    title: def.title,
    brief: def.brief,
    duration: def.duration,
    regions: def.regions.length,
    nodes: def.nodes.length,
    crews: def.crews,
    mechanics: def.mechanics,
  };
  if (previews.size > 400) previews.clear();
  previews.set(e.id, p);
  return p;
}
