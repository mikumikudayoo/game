/**
 * Introduction order: a level may only contain systems the player has
 * already met. A level at number n may use the mechanics introduced at or
 * before n, and every node type, link kind, service, event and objective in
 * it must belong to one of those mechanics.
 *
 * The engine ignores systems whose mechanic is inactive, so a violation here
 * usually means a confusing level (a component that does nothing, or an
 * incident with no explanation) rather than a crash. Either way it is a
 * generator bug.
 */
import { type EventDef, type ObjectiveDef, registry, type ScenarioDef } from '@entropy/engine';
import { CHAPTERS, introLevel, mechanicsAt } from './chapters.ts';

/** Mechanics an event needs (any one of them) before it can appear. */
export const EVENT_MECHANICS: Record<EventDef['kind'], string[]> = {
  cut: ['basics'],
  damage: ['basics'],
  storm: ['basics'],
  quake: ['basics'],
  message: [],
  trip: ['power'],
  heatwave: ['power', 'cooling'],
  surge: ['basics'],
  deploy: ['memory'],
  leak: ['memory'],
  gpsLoss: ['time'],
  flare: ['satellite'],
  revoke: ['chain'],
  srlgCut: ['srlg'],
  corrupt: ['integrity'],
};

/** Mechanics an objective needs before it can be set. */
export const OBJECTIVE_MECHANICS: Record<ObjectiveDef['kind'], string[]> = {
  uptime: ['basics'],
  restore: ['basics'],
  recover: ['basics'],
  budget: ['basics'],
  noRootLoss: ['basics'],
  protect: ['priority'],
  renew: ['certs'],
  quorum: ['consensus'],
};

export interface OrderIssue {
  what: string;
  needs: string;
}

/**
 * Check one definition against the mechanics available at a level number.
 * `allowed` defaults to the campaign's mechanics at `level`.
 */
export function checkIntroOrder(def: ScenarioDef, level: number, allowed: readonly string[] = mechanicsAt(level)): OrderIssue[] {
  const reg = registry();
  const ok = new Set(allowed);
  const active = new Set(def.mechanics);
  const out: OrderIssue[] = [];
  const add = (what: string, needs: string) => out.push({ what, needs });
  for (const m of def.mechanics) if (!ok.has(m)) add(`mechanic ${m}`, m);
  const seenType = new Set<string>();
  for (const n of def.nodes) {
    if (!seenType.has(n.type)) {
      seenType.add(n.type);
      const t = reg.types.get(n.type);
      if (t && !active.has(t.mechanic)) add(`node type ${n.type}`, t.mechanic);
    }
    for (const u of n.units ?? []) {
      const svc = reg.services.get(u.svc);
      if (svc && !active.has(svc.mechanic)) add(`service ${u.svc} on ${n.id}`, svc.mechanic);
    }
  }
  const seenKind = new Set<string>();
  for (const l of def.links) {
    if (seenKind.has(l.kind)) continue;
    seenKind.add(l.kind);
    const k = reg.links.get(l.kind);
    if (k && !active.has(k.mechanic)) add(`link kind ${l.kind}`, k.mechanic);
  }
  for (const e of def.events) {
    // A general surge multiplies the demand for the services already on the
    // map. A service-specific surge also requires that service's mechanic.
    const service = e.kind === 'surge' && e.svc ? reg.services.get(e.svc) : undefined;
    if (e.kind === 'surge' && e.svc && !service) add(`surge for unknown service ${e.svc}`, 'registered service');
    const need = service ? [service.mechanic] : EVENT_MECHANICS[e.kind];
    if (need.length && !need.some((m) => active.has(m))) add(`event ${e.kind} at ${e.t}s`, need.join(' or '));
  }
  for (const o of def.objectives) {
    if (o.primary === false) continue;
    const need = OBJECTIVE_MECHANICS[o.kind] ?? [];
    if (need.length && !need.some((m) => active.has(m))) add(`objective ${o.kind}`, need.join(' or '));
  }
  // de-duplicate repeated event kinds
  const seen = new Set<string>();
  return out.filter((x) => {
    const k = `${x.what.replace(/ at [\d.]+s$/, '')}|${x.needs}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** The chapter table must introduce every mechanic after the ones it builds on. */
export function checkIntroTable(): string[] {
  const reg = registry();
  const errors: string[] = [];
  const listed = new Set(CHAPTERS.flatMap((c) => Object.keys(c.intro)));
  for (const m of reg.mechanics.values()) {
    const at = introLevel(m.id);
    if (at === null) {
      errors.push(`mechanic ${m.id} is never introduced`);
      continue;
    }
    for (const dep of m.after ?? []) {
      const d = introLevel(dep);
      if (d === null || d >= at) errors.push(`${m.id} (level ${at}) is introduced before ${dep} (level ${d ?? 'never'})`);
    }
  }
  for (const id of listed) if (!reg.mechanics.has(id)) errors.push(`chapter table names unknown mechanic ${id}`);
  return errors;
}
