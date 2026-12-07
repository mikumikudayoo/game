/**
 * Community level packs.
 *
 * A pack is a JSON document: metadata plus a list of scenario definitions.
 * It is data only. Nothing in a pack is ever executed: there is no script
 * field, text is rendered as text, and every level must pass the same
 * structural and quiet-run validation as generated content before it can be
 * played. Unknown fields are dropped on load.
 */
import { safeParse } from 'valibot';
import { levelSchema } from './pack-schema.ts';
import { registry, type ScenarioDef } from '@entropy/engine';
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

/**
 * Parse and validate a pack. `quiet` also runs each level briefly with its
 * events removed; it costs a few hundred milliseconds for a large pack.
 */
export function loadPack(json: string, opts: { quiet?: boolean } = {}): PackReport {
  const errors: string[] = [];
  if (json.length > PACK_LIMITS.bytes || new TextEncoder().encode(json).length > PACK_LIMITS.bytes) return { ok: false, pack: null, errors: ['pack is larger than 4 MB'], levels: [] };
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
  if (r.version !== undefined && (!Number.isSafeInteger(r.version) || Number(r.version) < 1)) errors.push('version must be a positive integer');
  if (!id) errors.push('pack id must be 2-41 lowercase letters, digits or dashes');
  if (!Array.isArray(r.levels) || r.levels.length === 0) errors.push('pack has no levels');
  else if (r.levels.length > PACK_LIMITS.levels) errors.push(`pack has more than ${PACK_LIMITS.levels} levels`);
  if (errors.length) return { ok: false, pack: null, errors, levels: [] };
  const levels: ScenarioDef[] = [];
  const reports: PackReport['levels'] = [];
  const reg = registry();
  for (const [k, rawLevel] of (r.levels as unknown[]).entries()) {
    const parsed = safeParse(levelSchema, rawLevel, { abortEarly: true });
    if (!parsed.success) {
      const issue = parsed.issues[0];
      const field = issue.path?.map((part) => part.key).join('.') ?? 'definition';
      errors.push(`Level ${k + 1}, ${field}: invalid value`);
      continue;
    }
    const level = parsed.output;
    const def: ScenarioDef = { ...level, id: `pack-${id}:${level.id ?? `level-${k + 1}`}`,
      title: level.title || `Level ${k + 1}`, tags: ['community'] };
    const issues = def.mechanics.filter((m) => !reg.mechanics.has(m)).map((m) => `unknown mechanic ${m}`);
    const regionIds = new Set(def.regions.map((r) => r.id));
    if (regionIds.size !== def.regions.length) issues.push('duplicate region id');
    for (const n of def.nodes) if (n.region !== undefined && !regionIds.has(n.region)) issues.push(`unknown region on ${n.id}`);
    const clusterIds = new Set(def.nodes.flatMap((n) => n.units?.map((u) => u.cluster) ?? []));
    for (const entry of [...def.objectives, ...def.events]) {
      if ('svc' in entry && entry.svc && !reg.services.has(entry.svc)) issues.push(`unknown service ${entry.svc}`);
      if (entry.kind === 'quorum' && !clusterIds.has(entry.cluster)) issues.push(`unknown cluster ${entry.cluster}`);
      if (entry.kind === 'recover') {
        const exists = entry.condition === 'line' ? def.links.some((l) => l.id === entry.target)
          : entry.condition === 'majority' ? clusterIds.has(entry.target) : def.nodes.some((n) => n.id === entry.target);
        if (!exists) issues.push(`unknown recovery target ${entry.target}`);
      }
    }
    levels.push(def);
    const result = issues.length ? { ok: false, errors: issues, warnings: [] }
      : opts.quiet ? validateQuiet(def) : validateStructure(def);
    reports.push({ id: def.id, result });
  }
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
  return { ok: errors.length === 0, pack: errors.length ? null : pack, errors, levels: reports };
}

/** Serialise a pack for sharing. */
export function exportPack(meta: Omit<LevelPack, 'format' | 'levels'>, levels: ScenarioDef[]): string {
  const strip = (d: ScenarioDef) => {
    const { tutorial: _t, ...rest } = d;
    return { ...rest, id: d.id.split(':').pop() };
  };
  return JSON.stringify({ format: PACK_FORMAT, ...meta, levels: levels.map(strip) }, null, 1);
}
