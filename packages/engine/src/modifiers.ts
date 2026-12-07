/**
 * Difficulty modifiers. Each one changes how you have to reason, not how many
 * times you have to tap. They stack; incompatible pairs are declared, and the
 * combined set is checked for obvious infeasibility before a run.
 */
import type { SimParams } from './params.ts';
import type { EventDef, ScenarioDef } from './types.ts';
import { Rng } from './rng.ts';

export type ModCategory = 'tempo' | 'information' | 'resources' | 'reliability' | 'trust' | 'compute' | 'demand' | 'meta';

export interface ModifierDef {
  id: string;
  name: string;
  desc: string;
  category: ModCategory;
  /** score multiplier */
  mult: number;
  /** speed multiplier applied by the client's fixed-step clock */
  speed?: number;
  params?: Partial<SimParams>;
  /** multiplicative params (applied after additive ones) */
  scale?: Partial<Record<keyof SimParams, number>>;
  incompatible?: string[];
  /** only meaningful if the scenario has one of these mechanics */
  requires?: string[];
  /** counts toward leaderboard categories; unranked mods produce practice runs */
  ranked: boolean;
  /** rough difficulty contribution for feasibility warnings */
  weight: number;
  transform?: (def: ScenarioDef, rng: Rng) => void;
}

const addEvents = (def: ScenarioDef, events: EventDef[]): void => {
  def.events = [...def.events, ...events].sort((a, b) => a.t - b.t);
};

function reserveIds(def: ScenarioDef): Set<string> {
  return new Set(def.nodes.filter(n => n.type === 'genset' || n.type === 'battery').map(n => n.id));
}

export const MODIFIERS: ModifierDef[] = [
  // tempo
  { id: 'overclock', name: 'Overclock', desc: 'The world runs 1.5x faster.', category: 'tempo', mult: 1.25, speed: 1.5, incompatible: ['hyperdrive', 'calm'], ranked: true, weight: 1 },
  { id: 'hyperdrive', name: 'Hyperdrive', desc: 'The world runs 2.5x faster.', category: 'tempo', mult: 1.8, speed: 2.5, incompatible: ['overclock', 'calm'], ranked: true, weight: 2.5 },
  { id: 'calm', name: 'Calm Shift', desc: 'The world runs at 0.6x speed. Practice only.', category: 'tempo', mult: 0.5, speed: 0.6, incompatible: ['overclock', 'hyperdrive'], ranked: false, weight: -1 },
  // information
  { id: 'blind', name: 'Blind Diagnosis', desc: 'No root-cause trails or labels. Infer causes from symptoms.', category: 'information', mult: 1.4, params: { hintOverride: 2 }, ranked: true, weight: 1.5 },
  { id: 'decay', name: 'Information Decay', desc: 'Board warnings arrive 3 seconds late. Watch the signal paths between reports.', category: 'information', mult: 1.35, params: { telemetryDelay: 3 }, ranked: true, weight: 1.3 },
  { id: 'tunnel', name: 'Tunnel Vision', desc: 'No off-screen incident indicators.', category: 'information', mult: 1.15, ranked: true, weight: 0.6 },
  // resources
  { id: 'budget', name: 'Budget Cuts', desc: 'Half the starting budget. Teams lose one crew, down to a minimum of one.', category: 'resources', mult: 1.3, params: { crewDelta: -1 }, scale: { budgetMult: 0.5 }, incompatible: ['unlimited'], ranked: true, weight: 1.4 },
  { id: 'trucks', name: 'Old Trucks', desc: 'Crews drive 40% slower.', category: 'resources', mult: 1.2, scale: { crewSpeed: 0.6 }, ranked: true, weight: 1 },
  { id: 'bureaucracy', name: 'Bureaucracy', desc: 'Crews wait for permits on site; repairs take longer.', category: 'resources', mult: 1.25, params: { permitDelay: 4 }, scale: { repairMult: 1.3 }, ranked: true, weight: 1.1 },
  { id: 'austerity', name: 'Austerity', desc: 'No income during the shift.', category: 'resources', mult: 1.15, scale: { incomeMult: 0 }, incompatible: ['unlimited'], ranked: true, weight: 0.6 },
  { id: 'unlimited', name: 'Open Checkbook', desc: 'Start with 100 times the normal budget. Practice only.', category: 'resources', mult: 0, scale: { budgetMult: 100 }, incompatible: ['budget', 'austerity'], ranked: false, weight: -2 },
  // reliability
  { id: 'obsolete', name: 'Obsolete Hardware', desc: 'Equipment fails about twice as often.', category: 'reliability', mult: 1.3, scale: { hazardMult: 2.2 }, ranked: true, weight: 1.3,
    transform: (def) => { def.mechanics = [...new Set([...def.mechanics, 'wear'])]; for (const n of def.nodes) n.wear = Math.max(n.wear ?? 0, 0.35); } },
  { id: 'domino', name: 'Domino Effect', desc: 'Overloads trip faster and restored loads surge harder.', category: 'reliability', mult: 1.35, scale: { cascadeMult: 1.8 }, requires: ['flow', 'blackstart', 'shedding'], ranked: true, weight: 1.4 },
  { id: 'permanent', name: 'Permanent Damage', desc: 'Some hardware failures cannot be repaired. Route around them.', category: 'reliability', mult: 1.3, params: { permanentDamage: 0.3 }, ranked: true, weight: 1.4 },
  { id: 'murphy', name: "Murphy's Law", desc: 'Incidents arrive in pairs.', category: 'reliability', mult: 1.35, scale: { compoundMult: 2 }, ranked: true, weight: 1.6,
    transform: (def, rng) => {
      const extra: EventDef[] = [];
      const links = def.links.filter((l) => l.kind !== 'coolant');
      for (const e of def.events) {
        if (e.kind === 'message' || !links.length) continue;
        const other = links.filter((l) => e.kind !== 'cut' || l.id !== e.link);
        const l = rng.pick(other.length ? other : links);
        extra.push({ t: e.t + 1 + rng.float() * 6, kind: 'cut', link: l.id ?? `${l.a}~${l.b}~${l.kind}` });
      }
      addEvents(def, extra);
    } },
  { id: 'noredundancy', name: 'No Redundancy', desc: 'No UPS, no backup generators, no grid batteries.', category: 'reliability', mult: 1.35, params: { noBackup: true }, requires: ['power'], ranked: true, weight: 1.5,
    transform: (def) => {
      const drop = reserveIds(def);
      def.nodes = def.nodes.filter((n) => !drop.has(n.id));
      def.links = def.links.filter((l) => !drop.has(l.a) && !drop.has(l.b));
    } },
  { id: 'margins', name: 'Thin Margins', desc: 'Generation capacity down 15%.', category: 'reliability', mult: 1.2, scale: { genMult: 0.85 }, requires: ['power'], ranked: true, weight: 1 },
  { id: 'heatdome', name: 'Heat Dome', desc: 'Cooling is 25% weaker and a heatwave sits over the map.', category: 'reliability', mult: 1.2, scale: { coolMult: 0.75 }, requires: ['cooling'], ranked: true, weight: 1,
    transform: (def) => addEvents(def, def.regions.map((r) => ({ t: def.duration * 0.25, kind: 'heatwave' as const, region: r.id, dur: def.duration * 0.5, power: 0.7, warn: 15 }))) },
  { id: 'stormseason', name: 'Storm Season', desc: 'Weather hits harder and more often.', category: 'reliability', mult: 1.25, scale: { weatherMult: 1.6 }, ranked: true, weight: 1.2,
    transform: (def, rng) => {
      if (!def.regions.length) return;
      const ev: EventDef[] = [];
      for (let k = 0; k < 2; k++) ev.push({ t: def.duration * (0.2 + 0.4 * k) + rng.float() * 10, kind: 'storm', region: rng.pick(def.regions).id, dur: 40, power: 0.8, warn: 12 });
      addEvents(def, ev);
    } },
  // trust
  { id: 'trustnobody', name: 'Trust Nobody', desc: 'Every hop between hosts needs a valid certificate, and the replay window is tighter.', category: 'trust', mult: 1.3, params: { strictTrust: true }, scale: { replayWindow: 0.6 }, requires: ['certs'], ranked: true, weight: 1.4 },
  { id: 'shortcerts', name: 'Short-Lived Certs', desc: 'Renewed certificates last half as long.', category: 'trust', mult: 1.2, scale: { certLifetime: 0.5 }, requires: ['certs'], ranked: true, weight: 1 },
  { id: 'keyburn', name: 'Key Burn', desc: 'Session keys wear out twice as fast.', category: 'trust', mult: 1.2, scale: { keyRate: 2 }, requires: ['keys'], ranked: true, weight: 1 },
  { id: 'drift', name: 'Drifting Clocks', desc: 'Clocks drift 2.5x faster without time sync.', category: 'trust', mult: 1.2, scale: { driftMult: 2.5 }, requires: ['time'], ranked: true, weight: 1 },
  // compute
  { id: 'mempressure', name: 'Memory Pressure', desc: 'Processes use 60% more memory.', category: 'compute', mult: 1.2, scale: { memMult: 1.6 }, requires: ['memory'], ranked: true, weight: 1 },
  { id: 'retrystorm', name: 'Retry Storms', desc: 'Clients retry failed requests twice as hard.', category: 'compute', mult: 1.2, scale: { retryMult: 2 }, ranked: true, weight: 1 },
  { id: 'slowhealth', name: 'Lazy Health Checks', desc: 'Load balancers notice dead backends after 6 seconds.', category: 'compute', mult: 1.1, params: { healthInterval: 6 }, requires: ['lb'], ranked: true, weight: 0.5 },
  { id: 'splitvote', name: 'Split Votes', desc: 'Database elections take 8 seconds.', category: 'compute', mult: 1.15, params: { electionTime: 8 }, requires: ['consensus'], ranked: true, weight: 0.7 },
  // demand
  { id: 'rushhour', name: 'Rush Hour', desc: 'Demand is 35% higher all shift.', category: 'demand', mult: 1.25, scale: { demandMult: 1.35 }, ranked: true, weight: 1.2 },
  { id: 'viral', name: 'Gone Viral', desc: 'Sudden demand surges across the map.', category: 'demand', mult: 1.2, ranked: true, weight: 1,
    transform: (def, rng) => {
      const ev: EventDef[] = [];
      for (let k = 0; k < 3; k++) ev.push({ t: def.duration * (0.15 + 0.25 * k) + rng.float() * 8, kind: 'surge', region: -1, dur: 25, mult: 1.6 });
      addEvents(def, ev);
    } },
  // meta
  { id: 'iron', name: 'Iron Operator', desc: 'The shift keeps moving through menus. Pausing and checkpoint rewinds are disabled.', category: 'meta', mult: 1.2, params: { iron: true }, incompatible: ['gentle'], ranked: true, weight: 0.4 },
  { id: 'entropy', name: 'Entropy Incarnate', desc: 'A director keeps adding crises, faster the better you do.', category: 'meta', mult: 1.6, params: { adaptive: true }, ranked: true, weight: 2.5 },
  { id: 'gentle', name: 'Gentle Shift', desc: 'Public trust drains half as fast. Practice only.', category: 'meta', mult: 0.6, scale: { pressureMult: 0.5 }, incompatible: ['iron'], ranked: false, weight: -1 },
];

export const MODIFIER_PRESETS = [
  { name: 'Short staffed', ids: ['budget', 'trucks'] },
  { name: 'Network rush', ids: ['overclock', 'rushhour', 'retrystorm'] },
  { name: 'Blackout watch', ids: ['blind', 'domino', 'margins', 'noredundancy'] },
  { name: 'Crisis shift', ids: ['bureaucracy', 'domino', 'entropy', 'murphy', 'rushhour'] },
];

const BY_ID = new Map(MODIFIERS.map((m) => [m.id, m]));

export function modifier(id: string): ModifierDef {
  const m = BY_ID.get(id);
  if (!m) throw new Error(`unknown modifier '${id}'`);
  return m;
}

export function registerModifier(m: ModifierDef): void {
  if (BY_ID.has(m.id)) throw new Error(`modifier '${m.id}' already registered`);
  MODIFIERS.push(m);
  BY_ID.set(m.id, m);
}

export interface ModCheck {
  ok: boolean;
  errors: string[];
  warnings: string[];
  mult: number;
  speed: number;
  ranked: boolean;
  /** canonical key for leaderboard categories */
  key: string;
}

export function checkModifiers(ids: string[], context?: string[] | ScenarioDef): ModCheck {
  const def = context && !Array.isArray(context) ? context : undefined;
  const mechanics = Array.isArray(context) ? context : def?.mechanics;
  const errors: string[] = [];
  const warnings: string[] = [];
  const uniq = [...new Set(ids)].sort();
  let mult = 1;
  let speed = 1;
  let ranked = true;
  let weight = 0;
  for (const id of uniq) {
    const m = BY_ID.get(id);
    if (!m) {
      errors.push(`unknown modifier '${id}'`);
      continue;
    }
    for (const other of m.incompatible ?? []) {
      if (uniq.includes(other) && (id < other || !BY_ID.get(other)?.incompatible?.includes(id))) {
        errors.push(`${m.name} cannot be combined with ${modifier(other).name}`);
      }
    }
    const applicable = !mechanics || !m.requires || m.requires.some((r) => mechanics.includes(r));
    if (applicable) mult *= m.mult;
    else warnings.push(`${m.name} has no effect here and earns no score bonus.`);
    speed *= m.speed ?? 1;
    if (!m.ranked) ranked = false;
    if (applicable) weight += m.weight;
  }
  if (def && uniq.includes('noredundancy')) {
    const reserves = reserveIds(def);
    const removed = new Set(reserves);
    for (const l of def.links) {
      if (reserves.has(l.a) || reserves.has(l.b)) removed.add(l.id ?? `${l.a}~${l.b}~${l.kind}`);
    }
    for (const o of def.objectives) {
      const targets = o.kind === 'recover' ? [o.target] : 'nodes' in o ? o.nodes : [];
      const missing = targets.find(target => removed.has(target));
      if (!missing) continue;
      const name = def.nodes.find(node => node.id === missing)?.name ?? missing;
      const conflict = `No Redundancy removes ${name}, which this objective needs.`;
      if (o.primary === false) warnings.push(conflict);
      else errors.push(conflict);
    }
  }
  if (weight >= 7) warnings.push('This combination is extreme. It may be impossible on later levels.');
  else if (weight >= 4.5) warnings.push('This combination is very demanding.');
  const crewCut = uniq.includes('budget');
  if (crewCut && uniq.includes('trucks') && uniq.includes('bureaucracy')) warnings.push('Crews will be very scarce and slow: physical repairs may not keep up.');
  return { ok: errors.length === 0, errors, warnings, mult: Math.min(8, Math.round(mult * 100) / 100), speed, ranked, key: uniq.join('+') || 'none' };
}

export function applyModifierParams(ids: string[], base: SimParams): SimParams {
  const p: SimParams = { ...base };
  for (const id of [...new Set(ids)].sort()) {
    const m = modifier(id);
    if (m.params) Object.assign(p, m.params);
  }
  for (const id of [...new Set(ids)].sort()) {
    const m = modifier(id);
    if (!m.scale) continue;
    for (const [k, v] of Object.entries(m.scale)) {
      const key = k as keyof SimParams;
      (p as any)[key] = (p[key] as number) * (v as number);
    }
  }
  return p;
}

/** Returns a transformed copy of the scenario (deterministic per modifier set). */
export function applyModifierTransforms(def: ScenarioDef, ids: string[]): ScenarioDef {
  const out: ScenarioDef = JSON.parse(JSON.stringify(def));
  const sorted = [...new Set(ids)].sort();
  for (const id of sorted) {
    const m = modifier(id);
    if (m.transform) m.transform(out, new Rng(`${def.seed}:${def.id}:${id}`));
  }
  out.modifiers = sorted;
  return out;
}
