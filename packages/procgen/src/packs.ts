/**
 * Community level packs.
 *
 * A pack is a JSON document: metadata plus a list of scenario definitions.
 * It is data only. Nothing in a pack is ever executed: there is no script
 * field, text is rendered as text, and every level must pass the same
 * structural and quiet-run validation as generated content before it can be
 * played. Unknown fields are dropped on load.
 */
import type { ScenarioDef } from '@entropy/engine';
import { validateQuiet, validateStructure, type ValidationResult } from './validate.ts';

export const PACK_FORMAT = 1;
export const PACK_LIMITS = { levels: 200, bytes: 4 * 1024 * 1024, text: 400 };

export interface LevelPack {
  format: 1;
  id: string;
  name: string;
  author: string;
  version: number;
  description: string;
  levels: ScenarioDef[];
}

export interface PackReport {
  ok: boolean;
  pack: LevelPack | null;
  errors: string[];
  levels: { id: string; result: ValidationResult }[];
}

const PACK_ID = /^[a-z0-9][a-z0-9-]{1,40}$/;

function text(v: unknown, max = PACK_LIMITS.text): string {
  if (typeof v !== 'string') return '';
  // strip control characters; markup is harmless because the client never renders it as HTML
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);
}

/** Keep only the fields the engine knows. */
function cleanLevel(raw: Record<string, unknown>, packId: string, k: number): ScenarioDef {
  const pick = <T>(v: unknown, d: T): T => (v === undefined ? d : (v as T));
  const localId = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(raw.id) ? raw.id : `level-${k + 1}`;
  return {
    format: 1,
    id: `pack-${packId}:${localId}`,
    title: text(raw.title, 60) || `Level ${k + 1}`,
    brief: text(raw.brief),
    seed: Number.isInteger(raw.seed) ? (raw.seed as number) : 1,
    contentVersion: 1,
    world: pick(raw.world, { w: 1400, h: 800 }),
    duration: Number(raw.duration ?? 120),
    startHour: Number(raw.startHour ?? 10),
    dayLength: Number(raw.dayLength ?? 480),
    crews: Number(raw.crews ?? 2),
    budget: Number(raw.budget ?? 200),
    hints: (['full', 'partial', 'none'] as const).includes(raw.hints as never) ? (raw.hints as 'full') : 'partial',
    pressure: raw.pressure === undefined ? undefined : Number(raw.pressure),
    mechanics: Array.isArray(raw.mechanics) ? (raw.mechanics as unknown[]).filter((m) => typeof m === 'string').slice(0, 64) as string[] : ['basics'],
    regions: Array.isArray(raw.regions) ? (raw.regions as ScenarioDef['regions']) : [{ id: 0, name: 'Region', x: 0, y: 0, w: 1400, h: 800 }],
    nodes: Array.isArray(raw.nodes) ? (raw.nodes as ScenarioDef['nodes']).map((n) => ({ ...n, name: n.name === undefined ? undefined : text(n.name, 40) })) : [],
    links: Array.isArray(raw.links) ? (raw.links as ScenarioDef['links']) : [],
    events: Array.isArray(raw.events)
      ? (raw.events as ScenarioDef['events']).map((e) => (e.kind === 'message' ? { ...e, text: text(e.text, 160) } : e))
      : [],
    objectives: Array.isArray(raw.objectives) ? (raw.objectives as ScenarioDef['objectives']).map((o) => ({ ...o, label: o.label === undefined ? undefined : text(o.label, 80) })) : [],
    tutorial: undefined,
    automation: Array.isArray(raw.automation) ? (raw.automation as unknown[]).filter((a): a is string => typeof a === 'string').slice(0, 16) : [],
    tags: ['community'],
  } as ScenarioDef;
}

/**
 * Parse and validate a pack. `quiet` also runs each level briefly with its
 * events removed; it costs a few hundred milliseconds for a large pack.
 */
export function loadPack(json: string, opts: { quiet?: boolean } = {}): PackReport {
  const errors: string[] = [];
  if (json.length > PACK_LIMITS.bytes) return { ok: false, pack: null, errors: ['pack is larger than 4 MB'], levels: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ok: false, pack: null, errors: ['not valid JSON'], levels: [] };
  }
  if (!raw || typeof raw !== 'object') return { ok: false, pack: null, errors: ['not a pack'], levels: [] };
  const r = raw as Record<string, unknown>;
  if (r.format !== PACK_FORMAT) errors.push(`unsupported pack format ${String(r.format)}`);
  const id = typeof r.id === 'string' && PACK_ID.test(r.id) ? r.id : '';
  if (!id) errors.push('pack id must be 2-41 lowercase letters, digits or dashes');
  if (!Array.isArray(r.levels) || r.levels.length === 0) errors.push('pack has no levels');
  else if (r.levels.length > PACK_LIMITS.levels) errors.push(`pack has more than ${PACK_LIMITS.levels} levels`);
  if (errors.length) return { ok: false, pack: null, errors, levels: [] };
  const levels = (r.levels as Record<string, unknown>[]).map((l, k) => cleanLevel(l && typeof l === 'object' ? l : {}, id, k));
  const reports = levels.map((def) => ({ id: def.id, result: opts.quiet ? validateQuiet(def) : validateStructure(def) }));
  const ids = new Set<string>();
  for (const l of levels) {
    if (ids.has(l.id)) errors.push(`duplicate level id ${l.id}`);
    ids.add(l.id);
  }
  const bad = reports.filter((x) => !x.result.ok);
  if (bad.length) errors.push(`${bad.length} level(s) failed validation`);
  const pack: LevelPack = {
    format: 1,
    id,
    name: text(r.name, 60) || id,
    author: text(r.author, 60) || 'unknown',
    version: Number.isInteger(r.version) ? (r.version as number) : 1,
    description: text(r.description),
    levels,
  };
  return { ok: errors.length === 0, pack, errors, levels: reports };
}

/** Serialise a pack for sharing. */
export function exportPack(meta: Omit<LevelPack, 'format' | 'levels'>, levels: ScenarioDef[]): string {
  const strip = (d: ScenarioDef) => {
    const { tutorial: _t, ...rest } = d;
    return { ...rest, id: d.id.split(':').pop() };
  };
  return JSON.stringify({ format: PACK_FORMAT, ...meta, levels: levels.map(strip) }, null, 1);
}
