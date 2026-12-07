/**
 * Full-state snapshots (for multiplayer join/resync and save-in-progress)
 * and a compact state hash (for lockstep desync detection and replay checks).
 */
import { Sim, type SimOptions } from './sim.ts';
import type { ScenarioDef } from './types.ts';
import type { RngState } from './rng.ts';
import { recomputeNominal, growRouting } from './systems/routing.ts';
import { createObjectiveStates } from './systems/objectives.ts';

export interface Snapshot {
  v: 1;
  id: string;
  tick: number;
  data: Record<string, unknown>;
}

const arr = (a: ArrayLike<number>): number[] => Array.from(a);

export function snapshot(s: Sim): Snapshot {
  const r = s.routing;
  const tables: [string, number[], number[], number[]][] = [];
  for (const [k, t] of r.tables) tables.push([k, arr(t.dist).map((x) => (x === Infinity ? -1 : x)), arr(t.next), arr(t.prov)]);
  const data: Record<string, unknown> = {
    status: s.status,
    endReason: s.endReason,
    rng: s.rng.getState(),
    nodes: s.nodes,
    units: s.units,
    links: s.links,
    crews: s.crews,
    budget: s.budget,
    trust: s.trust,
    activeEvents: s.activeEvents,
    eventCursor: s.eventCursor,
    forecasted: s.forecasted,
    incidents: [...s.incidents.values()],
    history: s.history,
    nextIncidentId: s.nextIncidentId,
    score: s.score,
    objectives: s.objectives.map((o) => ({ done: o.done, failed: o.failed, progress: o.progress, acc: o.acc, n: o.n, breach: o.breach })),
    pending: s.pending,
    log: s.log,
    fixes: s.fixes,
    claims: [...s.claims.entries()],
    touched: [...s.touched.entries()],
    collapse: [...s.collapse.entries()],
    avgHappy: s.avgHappy,
    stableTicks: s.stableTicks,
    elections: s.elections,
    director: s.director,
    routing: {
      dirty: r.dirty, lastTick: r.lastTick, lastHealth: r.lastHealth, recomputes: r.recomputes,
      tables, spread: [...r.spread.entries()], comp: arr(r.comp), penalty: arr(r.penalty), healthy: arr(r.healthy),
    },
    built: s.links.slice(s.def.links.length).filter((l) => l.virt === 0 && l.id.startsWith('built-')).map((l) => ({ a: s.nodes[l.a]!.id, b: s.nodes[l.b]!.id, k: l.k, id: l.id })),
  };
  // deep copy through JSON so later mutation does not leak into the snapshot
  return { v: 1, id: s.def.id, tick: s.tick, data: JSON.parse(JSON.stringify(data)) };
}

export function restore(def: ScenarioDef, snap: Snapshot, opts: SimOptions = {}): Sim {
  const s = new Sim(def, opts);
  // Two clients can restore the same checkpoint and then advance independently.
  const d = structuredClone(snap.data) as Record<string, any>;
  // re-create links and units that were added during play
  const physicalBase = s.links.length;
  void physicalBase;
  for (const b of d.built as { a: string; b: string; k: string; id: string }[]) {
    if (!s.linkIndex.has(b.id)) s.addLink(b.a, b.b, b.k, undefined, b.id, '', false, 1, 0);
  }
  const units = d.units as any[];
  for (let k = s.units.length; k < units.length; k++) {
    const u = units[k];
    s.addUnit(u.node, u.svc, u.capBase, u.cluster, u.standalone, u.hosted, u.policy);
  }
  s.tick = snap.tick;
  s.status = d.status;
  s.endReason = d.endReason;
  s.rng.setState(d.rng as RngState);
  d.nodes.forEach((n: any, i: number) => Object.assign(s.nodes[i]!, n));
  units.forEach((u: any, i: number) => Object.assign(s.units[i]!, u));
  d.links.forEach((l: any, i: number) => Object.assign(s.links[i]!, l));
  d.crews.forEach((c: any, i: number) => Object.assign(s.crews[i]!, c));
  s.clusters.clear();
  for (const u of s.units) {
    if (!u.cluster) continue;
    const list = s.clusters.get(u.cluster) ?? [];
    list.push(u.i);
    s.clusters.set(u.cluster, list);
  }
  s.budget = d.budget;
  s.trust = d.trust;
  s.activeEvents = d.activeEvents;
  s.eventCursor = d.eventCursor;
  s.forecasted = d.forecasted;
  s.incidents = new Map((d.incidents as any[]).map((x) => [x.id, x]));
  s.history = d.history;
  s.nextIncidentId = d.nextIncidentId;
  s.score = d.score;
  s.objectives = createObjectiveStates(s);
  (d.objectives as any[]).forEach((o, i) => Object.assign(s.objectives[i]!, o));
  s.pending = d.pending;
  s.log = d.log;
  s.fixes = d.fixes;
  s.claims = new Map(d.claims);
  s.touched = new Map(d.touched);
  s.collapse = new Map(d.collapse);
  s.avgHappy = d.avgHappy;
  s.stableTicks = d.stableTicks;
  s.elections = d.elections;
  s.director = d.director;
  s.out = [];
  const r = s.routing;
  growRouting(s);
  const rd = d.routing;
  r.dirty = rd.dirty;
  r.lastTick = rd.lastTick;
  r.lastHealth = rd.lastHealth;
  r.recomputes = rd.recomputes;
  r.tables.clear();
  for (const [svc, dist, next, prov] of rd.tables as [string, number[], number[], number[]][]) {
    r.tables.set(svc, {
      svc,
      dist: Float64Array.from(dist.map((x) => (x === -1 ? Infinity : x))),
      next: Int32Array.from(next),
      prov: Int32Array.from(prov),
    });
  }
  r.spread = new Map(rd.spread);
  r.comp = Int32Array.from(rd.comp);
  r.penalty = Float64Array.from(rd.penalty);
  r.healthy = Uint8Array.from(rd.healthy);
  recomputeNominal(s);
  s.computePowerParents();
  return s;
}

/**
 * Put a running sim back to an earlier snapshot, in place. The action log is
 * cut to the snapshot tick and queued actions are dropped, so a replay
 * recorded afterwards describes the surviving timeline only. Params survive.
 */
export function restoreInto(sim: Sim, snap: Snapshot): void {
  const fresh = restore(sim.def, snap, { params: sim.params, registry: sim.reg });
  fresh.log = fresh.log.filter((a) => a.tick < snap.tick);
  fresh.pending = [];
  sim.adopt(fresh);
}

/** FNV-1a over quantised dynamic state. Identical sims give identical hashes. */
export function stateHash(s: Sim): number {
  let h = 0x811c9dc5;
  const mixInt = (v: number): void => {
    h ^= v & 0xffff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 16) & 0xffff;
    h = Math.imul(h, 0x01000193);
  };
  const mix = (v: number): void => mixInt(Math.round(v * 4096) | 0);
  mixInt(s.tick);
  for (const x of s.rng.getState()) mixInt(x);
  for (const n of s.nodes) {
    mix(n.hp);
    mix(n.pwr);
    mix(n.temp);
    mix(n.skew);
    mix(n.happy);
    mix(n.gOut);
    mix(n.soc);
    mix(n.fuel);
    mix(n.mem);
    if (n.journalFill > 0) mix(n.journalFill);
    mixInt(n.gState | (n.faults << 4) | (n.on ? 1 << 12 : 0));
  }
  for (const u of s.units) {
    mix(u.queue);
    mix(u.q);
    mix(u.keyAge);
    mixInt(u.state | (u.node << 4) | (u.role << 20));
  }
  for (const l of s.links) {
    mix(l.hp);
    mix(l.util);
    mixInt(l.faults | (l.closed ? 16 : 0));
  }
  for (const c of s.crews) {
    mix(c.x);
    mix(c.y);
    mixInt(c.mode | (c.target << 3));
  }
  mix(s.budget);
  mix(s.trust);
  return h >>> 0;
}
