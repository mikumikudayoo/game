/**
 * Structural and behavioural validation of a scenario definition.
 *
 * Structural: ids, references, bounds, spacing, known types and mechanics.
 * Behavioural: with its incidents removed, the level must settle into a
 * healthy state (everyone served, no incidents). A level that starts broken
 * is a generator bug, not a challenge.
 *
 * Also used for community level packs: everything here works on plain data.
 */
import { registry, Sim, type ScenarioDef } from '@entropy/engine';

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** average service in the quiet run */
  baseline?: number;
}

const ID = /^[A-Za-z0-9_.:\-]{1,64}$/;

export function validateStructure(def: ScenarioDef): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const reg = registry();
  if (def.format !== 1) errors.push(`unsupported format ${String(def.format)}`);
  if (typeof def.id !== 'string' || !ID.test(def.id)) errors.push('bad scenario id');
  if (!def.world || !(def.world.w > 0) || !(def.world.h > 0) || def.world.w > 20000 || def.world.h > 20000) errors.push('bad world size');
  if (!Array.isArray(def.nodes) || def.nodes.length === 0) errors.push('no nodes');
  if (def.nodes?.length > 600) errors.push('too many nodes (max 600)');
  if (def.links?.length > 2000) errors.push('too many links (max 2000)');
  if (!(def.duration >= 0 && def.duration <= 3600)) errors.push('bad duration');
  if (!(def.crews >= 1 && def.crews <= 16)) errors.push('crews must be 1..16');
  const ids = new Set<string>();
  for (const n of def.nodes ?? []) {
    if (!ID.test(n.id)) errors.push(`bad node id '${n.id}'`);
    if (ids.has(n.id)) errors.push(`duplicate node id '${n.id}'`);
    ids.add(n.id);
    if (!reg.types.has(n.type)) errors.push(`unknown node type '${n.type}'`);
    if (!(n.x >= 0 && n.y >= 0 && n.x <= def.world.w && n.y <= def.world.h)) errors.push(`node '${n.id}' is outside the world`);
    if (n.scale !== undefined && !(n.scale > 0 && n.scale <= 10)) errors.push(`node '${n.id}' has a bad scale`);
    if (n.perf !== undefined && !(n.perf > 0 && n.perf <= 100)) errors.push(`node '${n.id}' has a bad perf multiplier`);
    for (const u of n.units ?? []) if (!reg.services.has(u.svc)) errors.push(`node '${n.id}' runs unknown service '${u.svc}'`);
    if (n.issuer && !def.nodes.some((m) => m.id === n.issuer)) errors.push(`node '${n.id}' names a missing issuer`);
  }
  const lids = new Set<string>();
  for (const l of def.links ?? []) {
    if (l.id && lids.has(l.id)) errors.push(`duplicate link id '${l.id}'`);
    if (l.id) lids.add(l.id);
    if (!ids.has(l.a) || !ids.has(l.b)) errors.push(`link '${l.id ?? '?'}' references a missing node`);
    if (l.a === l.b) errors.push(`link '${l.id ?? '?'}' connects a node to itself`);
    if (!reg.links.has(l.kind)) errors.push(`unknown link kind '${l.kind}'`);
  }
  for (const m of def.mechanics ?? []) if (!reg.mechanics.has(m) && m !== 'basics') warnings.push(`unknown mechanic '${m}'`);
  for (const e of def.events ?? []) {
    if (!(e.t >= 0)) errors.push('event with a bad time');
    if ('link' in e && !lids.has(e.link)) errors.push(`event targets missing link '${e.link}'`);
    if ('node' in e && !ids.has(e.node)) errors.push(`event targets missing node '${e.node}'`);
    if ('region' in e && e.region !== -1 && !def.regions.some((r) => r.id === e.region)) errors.push(`event targets missing region ${e.region}`);
  }
  for (const o of def.objectives ?? []) {
    if ('nodes' in o) for (const id of o.nodes) if (!ids.has(id)) errors.push(`objective names missing node '${id}'`);
  }
  if (!Array.isArray(def.regions) || def.regions.some((r) => !r || typeof r.id !== 'number')) errors.push('bad regions');
  // spacing: overlapping nodes are unreadable and untappable
  const ns = def.nodes ?? [];
  let close = 0;
  for (let i = 0; i < ns.length; i++) {
    for (let j = i + 1; j < ns.length; j++) {
      if (Math.hypot(ns[i]!.x - ns[j]!.x, ns[i]!.y - ns[j]!.y) < 40) close++;
    }
  }
  if (close) warnings.push(`${close} node pair(s) closer than 40 units`);
  return { ok: errors.length === 0, errors, warnings };
}

/** Run the level with no incidents for `seconds`; it must stay healthy. */
export function validateQuiet(def: ScenarioDef, seconds = 12): ValidationResult {
  const st = validateStructure(def);
  if (!st.ok) return st;
  // designed timers (certificates set to lapse mid-level) are content, like events
  const quiet: ScenarioDef = { ...def, events: [], nodes: def.nodes.map((n) => (n.certExp !== undefined ? { ...n, certExp: 1e6 } : n)) };
  let sim: Sim;
  try {
    sim = new Sim(quiet, { params: { hazardMult: 0 } });
  } catch (e) {
    return { ok: false, errors: [`simulation failed to start: ${String(e)}`], warnings: st.warnings };
  }
  const ticks = Math.round(seconds * sim.params.tickRate);
  let worst = 1;
  for (let i = 0; i < ticks; i++) {
    sim.step();
    if (i > ticks / 2) worst = Math.min(worst, sim.avgHappy);
  }
  const errors: string[] = [];
  if (worst < 0.92) errors.push(`baseline service only ${Math.round(worst * 100)}% with no incidents`);
  if (sim.incidents.size) {
    const list = [...sim.incidents.values()].slice(0, 4).map((i) => `${sim.refName(i.target)}`);
    errors.push(`${sim.incidents.size} incident(s) with no events: ${list.join(', ')}`);
  }
  if (sim.status !== 'running') errors.push(`quiet run ended: ${sim.status}`);
  return { ok: errors.length === 0, errors, warnings: st.warnings, baseline: worst };
}
