/**
 * Player save data: shared by the client (local storage) and the server
 * (cloud sync). Versioned; old saves are migrated step by step on load, and
 * unknown or damaged fields fall back to defaults rather than failing.
 *
 * History:
 *  v1  prototype: settings with a single volume, progress map.
 *  v2  per-bus volumes, accessibility settings, stats, capsules, replays.
 */

export const SAVE_VERSION = 2;

export interface Volumes {
  master: number;
  sfx: number;
  alerts: number;
  ambience: number;
  ui: number;
}

export interface Settings {
  volumes: Volumes;
  muted: boolean;
  /** null follows the operating system preference */
  reducedMotion: boolean | null;
  colorblind: boolean;
  textScale: number;
  haptics: boolean;
  screenShake: boolean;
  /** 'auto' uses each level's default */
  hints: 'auto' | 'full' | 'partial' | 'none';
  leftHanded: boolean;
  showFps: boolean;
  server: string;
  cloudSync: boolean;
}

export interface LevelRecord {
  best: number;
  stars: number;
  wins: number;
  plays: number;
  /** best score per modifier set key ("" = none) */
  byMods: Record<string, number>;
  bestTime?: number;
}

export interface Stats {
  played: number;
  won: number;
  combos: number;
  bestCombo: number;
  prevented: number;
  rootFixes: number;
  playSeconds: number;
  endlessBest: number;
}

export interface CapsuleState {
  /** earned by playing; never purchasable */
  tokens: number;
  opened: number;
  /** cosmetic id -> copies opened (duplicates convert to shards) */
  owned: Record<string, number>;
  shards: number;
  /** opens since the last epic-or-better: drives the pity guarantee */
  pity: number;
  equipped: Record<string, string>;
}

export interface SavedReplay {
  id: string;
  scenarioId: string;
  title: string;
  date: number;
  score: number;
  status: string;
  /** ReplayData JSON */
  data: unknown;
  /** fingerprint of the level as it was built, to notice a level that changed since */
  fingerprint?: number;
}

export interface SaveData {
  v: typeof SAVE_VERSION;
  playerId: string;
  name: string;
  created: number;
  updated: number;
  settings: Settings;
  progress: Record<string, LevelRecord>;
  stats: Stats;
  capsules: CapsuleState;
  replays: SavedReplay[];
  daily: Record<string, number>;
  /** highest campaign manifest size seen, to announce new levels */
  manifestSeen: number;
  /** node types and link kinds the player has played with; others get a small "new" glint */
  seen: string[];
}

export function defaultSettings(): Settings {
  return {
    volumes: { master: 0.8, sfx: 0.8, alerts: 0.7, ambience: 0.35, ui: 0.5 },
    muted: false,
    reducedMotion: null,
    colorblind: false,
    textScale: 1,
    haptics: true,
    screenShake: true,
    hints: 'auto',
    leftHanded: false,
    showFps: false,
    server: '',
    cloudSync: false,
  };
}

export function randomId(): string {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function defaultSave(now = Date.now()): SaveData {
  return {
    v: SAVE_VERSION,
    playerId: randomId(),
    name: `Operator-${Math.floor(1000 + Math.random() * 9000)}`,
    created: now,
    updated: now,
    settings: defaultSettings(),
    progress: {},
    stats: { played: 0, won: 0, combos: 0, bestCombo: 0, prevented: 0, rootFixes: 0, playSeconds: 0, endlessBest: 0 },
    capsules: { tokens: 1, opened: 0, owned: {}, shards: 0, pity: 0, equipped: {} },
    replays: [],
    daily: {},
    manifestSeen: 0,
    seen: [],
  };
}

type Json = Record<string, unknown>;

/** Each entry upgrades a save from version k to k+1. */
const MIGRATIONS: Record<number, (s: Json) => Json> = {
  1: (s) => {
    const old = (s.settings ?? {}) as Json;
    const vol = typeof old.volume === 'number' ? old.volume : 0.8;
    const settings = { ...defaultSettings(), volumes: { ...defaultSettings().volumes, master: vol }, muted: !!old.muted };
    const d = defaultSave();
    return { ...d, ...s, v: 2, settings, stats: d.stats, capsules: d.capsules, replays: [], daily: {} };
  },
};

function num(v: unknown, d: number, lo = -Infinity, hi = Infinity): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;
}

/** Fill missing or invalid fields from defaults, field by field. */
function sanitize(raw: Json): SaveData {
  const d = defaultSave();
  const st = (raw.settings ?? {}) as Json;
  const vol = (st.volumes ?? {}) as Json;
  const settings: Settings = {
    volumes: {
      master: num(vol.master, d.settings.volumes.master, 0, 1),
      sfx: num(vol.sfx, d.settings.volumes.sfx, 0, 1),
      alerts: num(vol.alerts, d.settings.volumes.alerts, 0, 1),
      ambience: num(vol.ambience, d.settings.volumes.ambience, 0, 1),
      ui: num(vol.ui, d.settings.volumes.ui, 0, 1),
    },
    muted: typeof st.muted === 'boolean' ? st.muted : false,
    reducedMotion: typeof st.reducedMotion === 'boolean' ? st.reducedMotion : null,
    colorblind: !!st.colorblind,
    textScale: num(st.textScale, 1, 0.8, 1.6),
    haptics: st.haptics !== false,
    screenShake: st.screenShake !== false,
    hints: (['auto', 'full', 'partial', 'none'] as const).includes(st.hints as never) ? (st.hints as Settings['hints']) : 'auto',
    leftHanded: !!st.leftHanded,
    showFps: !!st.showFps,
    server: typeof st.server === 'string' ? st.server : '',
    cloudSync: !!st.cloudSync,
  };
  const progress: Record<string, LevelRecord> = {};
  const rp = (raw.progress ?? {}) as Record<string, Json>;
  for (const [id, r] of Object.entries(rp)) {
    if (!r || typeof r !== 'object') continue;
    progress[id] = {
      best: num(r.best, 0, 0),
      stars: num(r.stars, 0, 0, 3),
      wins: num(r.wins, 0, 0),
      plays: num(r.plays, 0, 0),
      byMods: typeof r.byMods === 'object' && r.byMods ? (r.byMods as Record<string, number>) : {},
      bestTime: typeof r.bestTime === 'number' ? r.bestTime : undefined,
    };
  }
  const s = (raw.stats ?? {}) as Json;
  const c = (raw.capsules ?? {}) as Json;
  return {
    v: SAVE_VERSION,
    playerId: typeof raw.playerId === 'string' && raw.playerId.length >= 8 ? raw.playerId : d.playerId,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.slice(0, 24) : d.name,
    created: num(raw.created, d.created),
    updated: num(raw.updated, d.updated),
    settings,
    progress,
    stats: {
      played: num(s.played, 0, 0), won: num(s.won, 0, 0), combos: num(s.combos, 0, 0), bestCombo: num(s.bestCombo, 0, 0),
      prevented: num(s.prevented, 0, 0), rootFixes: num(s.rootFixes, 0, 0), playSeconds: num(s.playSeconds, 0, 0), endlessBest: num(s.endlessBest, 0, 0),
    },
    capsules: {
      tokens: num(c.tokens, d.capsules.tokens, 0),
      opened: num(c.opened, 0, 0),
      owned: typeof c.owned === 'object' && c.owned ? (c.owned as Record<string, number>) : {},
      shards: num(c.shards, 0, 0),
      pity: num(c.pity, 0, 0),
      equipped: typeof c.equipped === 'object' && c.equipped ? (c.equipped as Record<string, string>) : {},
    },
    replays: Array.isArray(raw.replays) ? (raw.replays as SavedReplay[]).filter((r) => r && typeof r.id === 'string').slice(0, 30) : [],
    daily: typeof raw.daily === 'object' && raw.daily ? (raw.daily as Record<string, number>) : {},
    manifestSeen: num(raw.manifestSeen, 0, 0),
    seen: Array.isArray(raw.seen) ? [...new Set((raw.seen as unknown[]).filter((x): x is string => typeof x === 'string' && x.length <= 40))].slice(0, 400) : [],
  };
}

/** Parse any stored save (any version, or garbage) into the current format. */
export function loadSave(raw: unknown): SaveData {
  if (!raw || typeof raw !== 'object') return defaultSave();
  let s = raw as Json;
  let v = typeof s.v === 'number' ? s.v : 1;
  if (v > SAVE_VERSION) {
    // written by a newer build: keep what we understand
    return sanitize(s);
  }
  while (v < SAVE_VERSION) {
    const m = MIGRATIONS[v];
    if (!m) break;
    s = m(s);
    v++;
  }
  return sanitize(s);
}

/**
 * Merge two saves (local and cloud). Progress keeps the best of each level,
 * counters take the maximum, settings come from the most recently updated.
 */
export function mergeSaves(a: SaveData, b: SaveData): SaveData {
  const newer = a.updated >= b.updated ? a : b;
  const out: SaveData = structuredClone(newer);
  for (const src of [a, b]) {
    for (const [id, r] of Object.entries(src.progress)) {
      const cur = out.progress[id];
      if (!cur) out.progress[id] = structuredClone(r);
      else {
        cur.best = Math.max(cur.best, r.best);
        cur.stars = Math.max(cur.stars, r.stars);
        cur.wins = Math.max(cur.wins, r.wins);
        cur.plays = Math.max(cur.plays, r.plays);
        if (r.bestTime !== undefined) cur.bestTime = Math.max(cur.bestTime ?? 0, r.bestTime);
        for (const [k, v] of Object.entries(r.byMods)) cur.byMods[k] = Math.max(cur.byMods[k] ?? 0, v);
      }
    }
    for (const k of Object.keys(out.stats) as (keyof Stats)[]) out.stats[k] = Math.max(out.stats[k], src.stats[k]);
    for (const [id, n] of Object.entries(src.capsules.owned)) out.capsules.owned[id] = Math.max(out.capsules.owned[id] ?? 0, n);
    for (const [k, v] of Object.entries(src.daily)) out.daily[k] = Math.max(out.daily[k] ?? 0, v);
  }
  out.capsules.opened = Math.max(a.capsules.opened, b.capsules.opened);
  out.manifestSeen = Math.max(a.manifestSeen, b.manifestSeen);
  out.seen = [...new Set([...a.seen, ...b.seen])];
  out.v = SAVE_VERSION;
  return out;
}
