/**
 * Levels for the modes outside the campaign: endless, sandbox, daily and
 * weekly shifts, and custom challenges shared as short codes.
 *
 * Every definition here is rebuilt from its id alone, so a replay, a shared
 * code or a co-op join only needs the id string:
 *
 *   main:0042                 campaign level (tuned layout)
 *   daily:2026-12-07          the daily shift for a UTC date
 *   weekly:2026-W49           the weekly crisis for an ISO week
 *   endless:05:k3x9           endless map, chapter 5 systems, seed k3x9
 *   sandbox:05:k3x9           the same map with no failure and chaos tools
 *   custom:0420:k3x9          a fresh layout at level 420's difficulty
 */
import { checkModifiers, hashString, MODIFIERS, Rng, type ScenarioDef } from '@entropy/engine';
import { CHAPTERS, introLevel, levelKind, MAIN_LEVELS, mechanicsAt as mechanicsFor } from './chapters.ts';
import { GEN_VERSION, generateLevel } from './generate.ts';
import { levelNumber, loadLevel, tuningFor } from './manifest.ts';
import modeData from '../data/modes.validation.json' with { type: 'json' };

/** Old entries store only intensity. A reroll is recorded when layout zero cannot be won. */
type ShiftTuning = number | { a: number; i: number };
export interface ModeTuning {
  genVersion: number;
  daily: Record<string, ShiftTuning>;
  weekly: Record<string, ShiftTuning>;
  checkedAt?: string;
}

const MODE_TUNING = modeData as ModeTuning;

export interface ModeLevel {
  def: ScenarioDef;
  /** modifiers that are part of the level (daily and weekly twists) */
  mods: string[];
}

// ------------------------------------------------------------------ dates

/** UTC calendar day, e.g. 2026-12-07. Everyone gets the same daily at the same moment. */
export function dayKey(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

/** ISO-8601 week of a UTC date, e.g. 2026-W49. */
export function weekKey(d: Date = new Date()): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - y0.getTime()) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const WEEK_RE = /^\d{4}-W\d{2}$/;

// ------------------------------------------------------------------ helpers

/** The highest ordinary (not intro, crisis or milestone) level in a range. */
function ordinaryNear(n: number, lo: number): number {
  for (let k = n; k >= lo; k--) if (levelKind(k) === 'normal') return k;
  return n;
}

/** Pick twist modifiers for a level: ranked, relevant to its systems, mutually compatible. */
function pickTwists(def: ScenarioDef, rng: Rng, count: number, maxWeight: number, budget: number): string[] {
  const banned = new Set(['iron', 'tunnel', 'entropy', 'hyperdrive']);
  const pool = MODIFIERS.filter(
    (m) => m.ranked && !banned.has(m.id) && m.weight > 0 && m.weight <= maxWeight && (!m.requires || m.requires.some((r) => def.mechanics.includes(r))),
  ).map((m) => m.id).sort();
  const out: string[] = [];
  let spent = 0;
  for (const id of rng.shuffle(pool)) {
    if (out.length >= count) break;
    const w = MODIFIERS.find((m) => m.id === id)!.weight;
    if (spent + w > budget) continue;
    // Draw from the same shuffle so only shifts which rolled this untaught
    // mechanic need a different twist. Obsolete Hardware activates wear.
    if (id === 'obsolete' && !def.mechanics.includes('wear')) continue;
    if (!checkModifiers([...out, id], def.mechanics).ok) continue;
    out.push(id);
    spent += w;
  }
  return out.sort();
}

/** Strip a generated level down to a map: no script, no clock, no objectives. */
function asOpenMap(def: ScenarioDef, tag: 'endless' | 'sandbox'): ScenarioDef {
  def.events = [];
  def.duration = 0;
  def.objectives = [];
  delete def.par;
  def.tutorial = undefined;
  def.tags = [...(def.tags ?? []).filter((t) => t !== 'crisis' && t !== 'milestone' && t !== 'intro'), tag];
  return def;
}

const SEED_RE = /^[a-z0-9]{1,8}$/;

/** A short random seed for a new endless, sandbox or custom map. */
export function newSeed(): string {
  return Math.floor(Math.random() * 36 ** 6).toString(36).padStart(6, '0');
}

// ------------------------------------------------------------------ modes

/**
 * Fallback intensity for a shift the offline check has not covered: the
 * median the campaign needed around level n, less the weight of the twists.
 */
function guessIntensity(n: number, twistWeight: number): number {
  const near: number[] = [];
  for (let k = Math.max(1, n - 12); k <= Math.min(MAIN_LEVELS - 1, n + 12); k++) {
    const t = tuningFor(k);
    if (t.ok) near.push(t.i ?? 0);
  }
  near.sort((a, b) => a - b);
  const med = near.length ? near[Math.floor(near.length / 2)]! : 0;
  return Math.max(-3, Math.min(4, Math.round(med - twistWeight)));
}

const twistWeight = (mods: string[]) => mods.reduce((a, id) => a + (MODIFIERS.find((m) => m.id === id)?.weight ?? 0), 0);

export interface ShiftPlan {
  n: number;
  mods: string[];
  /** the intensity used when none is given: recorded offline, or guessed */
  intensity: number;
  attempt: number;
  checked: boolean;
}

function applyShiftTuning(n: number, mods: string[], tuning?: ShiftTuning): ShiftPlan {
  if (typeof tuning === 'object') return { n, mods, intensity: tuning.i, attempt: tuning.a, checked: true };
  const intensity = tuning ?? guessIntensity(n, twistWeight(mods));
  return { n, mods, intensity, attempt: 0, checked: tuning !== undefined };
}

/** Which level, twists and intensity a daily shift uses. Cheap: builds nothing. */
export function dailyPlan(day: string): ShiftPlan {
  if (!DAY_RE.test(day)) throw new Error(`not a day: ${day}`);
  const rng = new Rng(`daily:${day}:g${GEN_VERSION}`);
  // chapters 1 to 3: short and approachable, and open to most players within a few sessions
  const n = ordinaryNear(15 + rng.int(186), 12);
  const mods = pickTwists({ mechanics: mechanicsFor(n) } as ScenarioDef, rng, 1, 1.4, 1.4);
  const rec = MODE_TUNING.genVersion === GEN_VERSION ? MODE_TUNING.daily[day] : undefined;
  return applyShiftTuning(n, mods, rec);
}

export function weeklyPlan(week: string): ShiftPlan {
  if (!WEEK_RE.test(week)) throw new Error(`not a week: ${week}`);
  const rng = new Rng(`weekly:${week}:g${GEN_VERSION}`);
  const n = ordinaryNear(300 + rng.int(640), 280);
  const mods = pickTwists({ mechanics: mechanicsFor(n) } as ScenarioDef, rng, 2, 2, 3);
  const rec = MODE_TUNING.genVersion === GEN_VERSION ? MODE_TUNING.weekly[week] : undefined;
  return applyShiftTuning(n, mods, rec);
}

export function dailyLevel(day: string, opts: { intensity?: number; attempt?: number; preview?: boolean } = {}): ModeLevel {
  const plan = dailyPlan(day);
  const attempt = opts.attempt ?? plan.attempt;
  const seed = `daily:${day}:g${GEN_VERSION}${attempt ? `:a${attempt}` : ''}`;
  const def = generateLevel(plan.n, { campaign: 'daily', seed, id: `daily:${day}`, intensity: opts.intensity ?? plan.intensity, preview: opts.preview });
  def.title = `Daily · ${def.title}`;
  def.tags = [...(def.tags ?? []), 'daily'];
  return { def, mods: plan.mods };
}

export function weeklyLevel(week: string, opts: { intensity?: number; attempt?: number; preview?: boolean } = {}): ModeLevel {
  const plan = weeklyPlan(week);
  const attempt = opts.attempt ?? plan.attempt;
  const seed = `weekly:${week}:g${GEN_VERSION}${attempt ? `:a${attempt}` : ''}`;
  const def = generateLevel(plan.n, { campaign: 'weekly', seed, id: `weekly:${week}`, intensity: opts.intensity ?? plan.intensity, preview: opts.preview });
  def.title = `Weekly · ${def.title}`;
  def.tags = [...(def.tags ?? []), 'weekly'];
  return { def, mods: plan.mods };
}

/** The level whose systems an endless or sandbox map on this chapter uses. */
export function chapterMapLevel(chapter: number): number {
  const c = CHAPTERS[Math.max(0, Math.min(CHAPTERS.length - 1, chapter - 1))]!;
  return ordinaryNear(Math.min(c.to, MAIN_LEVELS - 1), c.from);
}

export function endlessLevel(chapter: number, seed: string): ScenarioDef {
  const n = chapterMapLevel(chapter);
  const id = `endless:${String(chapter).padStart(2, '0')}:${seed}`;
  const def = generateLevel(n, { campaign: 'endless', seed: `${id}:g${GEN_VERSION}`, id });
  def.title = `Endless · ${def.title}`;
  def.brief = 'No clock. Incidents keep coming, faster while you keep up. Hold on as long as you can.';
  return asOpenMap(def, 'endless');
}

export function sandboxLevel(chapter: number, seed: string): ScenarioDef {
  const n = chapterMapLevel(chapter);
  const id = `sandbox:${String(chapter).padStart(2, '0')}:${seed}`;
  const def = generateLevel(n, { campaign: 'sandbox', seed: `${id}:g${GEN_VERSION}`, id });
  def.title = `Sandbox · ${def.title}`;
  def.brief = 'Nothing fails you here. Break things on purpose and watch what depends on what.';
  def.pressure = 0;
  return asOpenMap(def, 'sandbox');
}

/** A fresh layout at a campaign level's difficulty and systems. */
export function customLevel(n: number, seed: string): ScenarioDef {
  const id = `custom:${String(n).padStart(4, '0')}:${seed}`;
  const def = generateLevel(n, { campaign: 'custom', seed: `${id}:g${GEN_VERSION}`, id });
  def.tags = [...(def.tags ?? []), 'custom'];
  return def;
}

/**
 * Rebuild any playable definition from its id. Returns null for ids this
 * build cannot reproduce (community packs, unknown prefixes, bad input).
 */
export function resolveScenario(id: string): ModeLevel | null {
  try {
    const [kind, a, b] = id.split(':');
    switch (kind) {
      case 'main': {
        const n = levelNumber(id);
        return n && n >= 1 && n <= MAIN_LEVELS ? { def: loadLevel(n), mods: [] } : null;
      }
      case 'daily':
        return a && DAY_RE.test(a) ? dailyLevel(a) : null;
      case 'weekly':
        return a && WEEK_RE.test(a) ? weeklyLevel(a) : null;
      case 'endless':
      case 'sandbox': {
        const c = Number(a);
        if (!Number.isInteger(c) || c < 1 || c > CHAPTERS.length || !b || !SEED_RE.test(b)) return null;
        return { def: kind === 'endless' ? endlessLevel(c, b) : sandboxLevel(c, b), mods: [] };
      }
      case 'custom': {
        const n = Number(a);
        if (!Number.isInteger(n) || n < 1 || n > MAIN_LEVELS || !b || !SEED_RE.test(b)) return null;
        return { def: customLevel(n, b), mods: [] };
      }
    }
  } catch {
    return null;
  }
  return null;
}

// ------------------------------------------------------------------ share codes

/**
 * A custom challenge: a level and a modifier set, written as a short code
 * people can read aloud or paste into chat.
 *
 *   E1-L42                  campaign level 42, no modifiers
 *   E1-L420-blind.murphy    level 420 with two modifiers
 *   E1-G420K3X9-domino      a fresh layout at level 420's difficulty, seed k3x9
 *   E1-D20261207            a daily shift
 *   E1-W2026W49-overclock   a weekly crisis, plus a modifier on top
 */
export interface Challenge {
  /** the scenario id it resolves to */
  id: string;
  /** extra modifiers chosen by whoever made the code */
  mods: string[];
}

export function encodeChallenge(c: Challenge): string {
  const [kind, a, b] = c.id.split(':');
  let src: string;
  switch (kind) {
    case 'main':
      src = `L${Number(a)}`;
      break;
    case 'custom':
      src = `G${Number(a)}_${b!.toUpperCase()}`;
      break;
    case 'daily':
      src = `D${a!.replace(/-/g, '')}`;
      break;
    case 'weekly':
      src = `W${a!.replace('-', '')}`;
      break;
    default:
      throw new Error(`cannot share ${c.id}`);
  }
  const mods = [...new Set(c.mods)].sort();
  return ['E1', src, ...(mods.length ? [mods.join('.')] : [])].join('-');
}

export interface DecodedChallenge extends Challenge {
  ok: boolean;
  error?: string;
}

export function decodeChallenge(code: string): DecodedChallenge {
  const fail = (error: string): DecodedChallenge => ({ ok: false, error, id: '', mods: [] });
  const parts = code.trim().replace(/\s+/g, '').split('-');
  if (parts[0]?.toUpperCase() !== 'E1') return fail('Codes start with E1-');
  const src = (parts[1] ?? '').toUpperCase();
  if (parts.length > 3) return fail('Too many parts in the code');
  let id: string;
  let m: RegExpExecArray | null;
  if ((m = /^L(\d+)$/.exec(src))) {
    const n = Number(m[1]);
    if (n < 1 || n > MAIN_LEVELS) return fail(`There is no level ${n}`);
    id = `main:${String(n).padStart(4, '0')}`;
  } else if ((m = /^G(\d+)_([A-Z0-9]{1,8})$/.exec(src) ?? /^G(\d{1,4})([A-Z0-9]{1,8})$/.exec(src))) {
    const n = Number(m[1]);
    if (n < 1 || n > MAIN_LEVELS) return fail(`There is no level ${n}`);
    id = `custom:${String(n).padStart(4, '0')}:${m[2]!.toLowerCase()}`;
  } else if ((m = /^D(\d{4})(\d{2})(\d{2})$/.exec(src))) {
    id = `daily:${m[1]}-${m[2]}-${m[3]}`;
    if (Number.isNaN(Date.parse(id.slice(6))) || dayKey(new Date(id.slice(6))) !== id.slice(6)) return fail('Not a real date');
  } else if ((m = /^W(\d{4})W(\d{2})$/.exec(src))) {
    if (Number(m[2]) < 1 || Number(m[2]) > 53) return fail('Not a real week');
    id = `weekly:${m[1]}-W${m[2]}`;
  } else {
    return fail('Unknown level in the code');
  }
  const mods = parts[2] ? [...new Set(parts[2].toLowerCase().split('.').filter(Boolean))].sort() : [];
  const chk = checkModifiers(mods);
  if (!chk.ok) return fail(chk.errors[0]!);
  return { ok: true, id, mods };
}

/** Level number whose systems a scenario id uses (for gating and labels). */
export function systemsLevel(id: string): number | null {
  const [kind, a] = id.split(':');
  if (kind === 'main' || kind === 'custom') return Number(a) || null;
  if (kind === 'endless' || kind === 'sandbox') return chapterMapLevel(Number(a));
  if (kind === 'daily' && a && DAY_RE.test(a)) return dailyPlan(a).n;
  if (kind === 'weekly' && a && WEEK_RE.test(a)) return weeklyPlan(a).n;
  return null;
}

// ------------------------------------------------------------------ gating

/**
 * The player has met a system once they have won the campaign level that
 * introduces it. Returns the latest introduction at or before level n that
 * is not won yet, or null when every system at n has been met.
 *
 * Modes outside the campaign use this so they never put a system in front
 * of a player before the campaign has taught it.
 */
export function unmetIntro(n: number, wonLevel: (n: number) => boolean): number | null {
  let need: number | null = null;
  for (const m of mechanicsFor(n)) {
    const at = introLevel(m);
    if (at !== null && at <= n && !wonLevel(at)) need = Math.max(need ?? 0, at);
  }
  return need;
}

/** The campaign level to win before a mode id can be played, or null when it is open. */
export function modeLock(id: string, wonLevel: (n: number) => boolean): number | null {
  const n = systemsLevel(id);
  return n === null ? null : unmetIntro(n, wonLevel);
}

/** Stable, cheap fingerprint of a definition, to notice when a rebuilt level differs from a recording. */
export function defFingerprint(def: ScenarioDef): number {
  // Object keys can arrive in another order after export or import.
  return hashString(JSON.stringify(def, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])) : value));
}

