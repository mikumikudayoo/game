/**
 * The service mesh: every request in the world, every tick.
 *
 * Pass A (top-down over the service dependency order):
 *   consumers create demand flows; each flow is routed along live links to a
 *   provider (adding load to links and routers); providers serve what their
 *   capacity allows through a queue; what they serve creates demand on the
 *   services they depend on.
 * Pass B (bottom-up):
 *   provider quality = useful fraction served x dependency quality (with grace
 *   periods for caches/holdover); flow quality = provider quality x network
 *   delivery x latency x trust checks. Consumers end up with a satisfaction
 *   per service, which drives retries next tick and public trust.
 *
 * Blame is recorded along the way so any symptom can be traced to its root.
 */
import type { Sim } from '../sim.ts';
import { approach, clamp01, dayDemand } from '../math.ts';
import { LINK_BASE, LIFO, NONE, Reason, type Ref, type ServiceDef, UnitRun } from '../types.ts';
import { thermalFactor } from './thermal.ts';
import { nominalCapacity, unitUp } from './routing.ts';

export interface Flow {
  svc: string;
  sdef: ServiceDef;
  src: number;
  srcUnit: number;
  slot: number;
  amount: number;
  prio: boolean;
  prov: number;
  delivery: number;
  lat: number;
  q: number;
  fixed: number;
  path: number[] | null;
  parent: number;
  maint: number;
  worstLink: number;
  worstLoss: number;
  blame: Ref;
  reason: number;
}

export interface FlowPool {
  flows: Flow[];
  count: number;
  bySvc: Map<string, number[]>;
  usefulN: Float64Array;
  usefulP: Float64Array;
  linkLoad: Float64Array;
  transit: Float64Array;
  unitFlows: number[][];
  consumerFlows: number[][];
}

export function createFlowPool(): FlowPool {
  return {
    flows: [], count: 0, bySvc: new Map(), usefulN: new Float64Array(0), usefulP: new Float64Array(0),
    linkLoad: new Float64Array(0), transit: new Float64Array(0), unitFlows: [], consumerFlows: [],
  };
}

const MAINT_TIME = 1;
const MAINT_MON = 2;
const MAINT_SCADA = 3;

function newFlow(pool: FlowPool, sdef: ServiceDef, src: number, srcUnit: number, slot: number, amount: number, prio: boolean, parent: number, maint: number): number {
  let f = pool.flows[pool.count];
  if (!f) {
    f = {
      svc: '', sdef, src: 0, srcUnit: -1, slot: 0, amount: 0, prio: false, prov: -1, delivery: 1, lat: 0, q: 0,
      fixed: -1, path: null, parent: -1, maint: 0, worstLink: -1, worstLoss: 0, blame: NONE, reason: 0,
    };
    pool.flows.push(f);
  }
  f.svc = sdef.id;
  f.sdef = sdef;
  f.src = src;
  f.srcUnit = srcUnit;
  f.slot = slot;
  f.amount = amount;
  f.prio = prio;
  f.prov = -1;
  f.delivery = 1;
  f.lat = 0;
  f.q = 0;
  f.fixed = -1;
  f.path = null;
  f.parent = parent;
  f.maint = maint;
  f.worstLink = -1;
  f.worstLoss = 0;
  f.blame = NONE;
  f.reason = 0;
  const idx = pool.count++;
  let list = pool.bySvc.get(sdef.id);
  if (!list) {
    list = [];
    pool.bySvc.set(sdef.id, list);
  }
  list.push(idx);
  return idx;
}

function nodeLoss(s: Sim, i: number): number {
  const x = s.nodes[i]!.xload;
  return x > 1 ? 1 - 1 / x : 0;
}

/** Route a flow along the nearest-provider table or its fixed path, adding load. */
function routeFlow(s: Sim, pool: FlowPool, f: Flow): void {
  const bw = f.amount * f.sdef.bw;
  if (f.fixed >= 0 && f.path) {
    const u = s.units[f.fixed]!;
    let cur = f.src;
    let del = 1;
    let lat = 0;
    for (const j of f.path) {
      const l = s.links[j]!;
      if (!l.alive) {
        f.prov = f.fixed;
        f.delivery = 0;
        f.worstLink = j;
        f.worstLoss = 1;
        return;
      }
      pool.linkLoad[j]! += bw / Math.max(0.05, 1 - l.loss);
      del *= 1 - l.loss;
      lat += l.lat * (l.util > 0.8 ? 1 + 5 * (l.util - 0.8) : 1);
      if (l.loss > f.worstLoss) {
        f.worstLoss = l.loss;
        f.worstLink = j;
      }
      cur = l.a === cur ? l.b : l.a;
      if (cur !== u.node && s.types[cur]!.router) {
        pool.transit[cur]! += bw;
        del *= 1 - nodeLoss(s, cur);
      }
    }
    f.prov = f.fixed;
    f.delivery = del;
    f.lat = lat;
    return;
  }
  const table = s.routing.tables.get(f.svc);
  if (!table) return;
  let cur = f.src;
  let del = 1;
  let lat = 0;
  for (let hops = 0; hops < 96; hops++) {
    const pu = table.prov[cur]!;
    if (pu < 0) {
      f.prov = -1;
      return;
    }
    if (s.units[pu]!.node === cur) {
      f.prov = pu;
      f.delivery = del;
      f.lat = lat;
      return;
    }
    const j = table.next[cur]!;
    if (j < 0) {
      f.prov = -1;
      return;
    }
    const l = s.links[j]!;
    pool.linkLoad[j]! += bw / Math.max(0.05, 1 - l.loss);
    del *= 1 - l.loss;
    lat += l.lat * (l.util > 0.8 ? 1 + 5 * (l.util - 0.8) : 1);
    if (l.loss > f.worstLoss) {
      f.worstLoss = l.loss;
      f.worstLink = j;
    }
    if (!l.alive) {
      // stale table between recomputes: traffic is lost on a dead link
      f.prov = pu;
      f.delivery = 0;
      f.worstLink = j;
      f.worstLoss = 1;
      return;
    }
    const nxt = l.a === cur ? l.b : l.a;
    if (s.units[pu]!.node !== nxt && s.types[nxt]!.router) {
      pool.transit[nxt]! += bw;
      const nl = nodeLoss(s, nxt);
      del *= 1 - nl;
      if (nl > f.worstLoss) {
        f.worstLoss = nl;
        f.worstLink = -2 - nxt;
      }
    }
    cur = nxt;
  }
  f.prov = -1;
}

function latencyFactor(lat: number, timeout: number): number {
  if (timeout <= 0) return 1;
  const soft = timeout * 0.5;
  if (lat <= soft) return 1;
  return clamp01(1 - (lat - soft) / (timeout * 0.75));
}

/** Trust checks for a secure connection from `client` node to provider unit `u`. Returns a Reason or 0. */
export function trustCheck(s: Sim, client: number, u: number): number {
  const unit = s.units[u]!;
  const p = s.nodes[unit.node]!;
  const c = s.nodes[client]!;
  const now = s.time;
  const view = now + (s.types[client]!.clock ? c.skew : 0);
  if (s.has('certs')) {
    if (view >= p.certExp) return Reason.CertExpired;
    if (s.has('chain') && p.issuer >= 0) {
      const iss = s.nodes[p.issuer]!;
      if (iss.revoked || view >= iss.certExp) return Reason.ChainBroken;
    }
  }
  if (s.has('keys') && unit.keyAge >= 1) return Reason.KeyFatigue;
  if (s.has('time') && s.types[client]!.clock && s.types[unit.node]!.clock) {
    if (Math.abs(c.skew - p.skew) > s.params.replayWindow) return Reason.ClockSkew;
  }
  return 0;
}

/** Capacity of a unit this tick, in requests per second. */
export function unitCapacity(s: Sim, u: number): number {
  const unit = s.units[u]!;
  const n = s.nodes[unit.node]!;
  if (!n.alive) return 0;
  if (unit.state !== UnitRun.Running && unit.state !== UnitRun.Migrating) return 0;
  const t = s.types[unit.node]!;
  if (unit.svc === 'gps' && s.activeEvents.length && s.eventActive('gpsLoss', -1)) return 0;
  let c: number;
  if (unit.hosted) c = unit.cap;
  else {
    c = unit.capBase * (n.hp < 0.5 ? 0.4 + n.hp : 1);
    if (t.heat && s.has('cooling')) c *= thermalFactor(n.temp);
  }
  c *= unit.warm;
  if (n.gc > 0) c *= 0.5;
  if (unit.deadlock) c = 0;
  if (unit.rotating > 0) c *= 0.5;
  if (unit.state === UnitRun.Migrating) c *= 0.5;
  return c;
}

/** Weighted max-min CPU allocation among a host's units (work conserving). */
function allocateCpu(s: Sim): void {
  for (const n of s.nodes) {
    const t = s.types[n.i]!;
    if (!t.compute || !n.units.length) continue;
    let C = t.compute.cpu * n.scale * n.perf * (n.hp < 0.5 ? 0.4 + n.hp : 1);
    if (s.has('cooling') && t.heat) C *= thermalFactor(n.temp);
    if (!n.alive) C = 0;
    const ids = n.units.filter((u) => {
      const st = s.units[u]!.state;
      return st === UnitRun.Running || st === UnitRun.Migrating;
    });
    const needs = ids.map((u) => {
      const unit = s.units[u]!;
      const def = s.reg.service(unit.svc);
      const hs = unit.handshake > 0 ? 1.6 : 1;
      return (unit.demand + unit.prioDemand + unit.queue / 2) * Math.max(0.05, def.cpu) * hs;
    });
    const alloc = new Array(ids.length).fill(0);
    let remaining = C;
    let active = ids.map((_, k) => k);
    // progressive filling
    for (let round = 0; round < 8 && remaining > 1e-9 && active.length; round++) {
      let wsum = 0;
      for (const k of active) wsum += s.units[ids[k]!]!.share;
      const next: number[] = [];
      let used = 0;
      for (const k of active) {
        const give = (remaining * s.units[ids[k]!]!.share) / wsum;
        const want = needs[k]! - alloc[k]!;
        if (want <= give) {
          alloc[k] += want;
          used += want;
        } else {
          alloc[k] += give;
          used += give;
          next.push(k);
        }
      }
      remaining -= used;
      if (next.length === active.length) break;
      active = next;
    }
    // idle capacity is shared out so units can absorb new demand next tick
    if (remaining > 1e-9) {
      let wsum = 0;
      for (const u of ids) wsum += s.units[u]!.share;
      ids.forEach((u, k) => (alloc[k] += (remaining * s.units[u]!.share) / Math.max(1e-9, wsum)));
    }
    let used = 0;
    ids.forEach((u, k) => {
      const unit = s.units[u]!;
      const def = s.reg.service(unit.svc);
      const hs = unit.handshake > 0 ? 1.6 : 1;
      unit.cap = alloc[k]! / (Math.max(0.05, def.cpu) * hs);
      used += Math.min(alloc[k]!, needs[k]!);
    });
    n.cpuUse = C > 0 ? used / C : 0;
    n.load = C > 0 ? Math.min(1.5, used / C) : n.alive ? 0 : n.load;
  }
}

function unitTimers(s: Sim): void {
  const dt = s.dt;
  for (const u of s.units) {
    if (u.state === UnitRun.Starting) {
      u.timer -= dt;
      if (u.timer <= 0) {
        u.state = UnitRun.Running;
        s.routing.dirty = true;
      }
    } else if (u.state === UnitRun.Migrating) {
      u.timer -= dt;
      if (u.timer <= 0) {
        const to = u.migrateTo;
        const from = u.node;
        s.nodes[from]!.units = s.nodes[from]!.units.filter((x) => x !== u.i);
        s.nodes[to]!.units.push(u.i);
        u.node = to;
        u.migrateTo = -1;
        u.state = UnitRun.Running;
        u.warm = Math.min(u.warm, 0.85);
        u.queue = 0;
        s.routing.dirty = true;
        s.emit({ type: 'repaired', ref: to, text: `${u.svc} migrated to ${s.nodes[to]!.name}` });
      }
    } else if (u.state === UnitRun.Crashed && s.params.supervisorDelay > 0 && s.auto.has('supervisor')) {
      u.timer += dt;
      if (u.timer >= s.params.supervisorDelay) restartUnit(s, u.i);
    }
    if (u.state === UnitRun.Running && s.nodes[u.node]!.alive) u.warm = approach(u.warm, 1, dt, 8);
    if (u.rotating > 0) u.rotating -= dt;
    if (u.handshake > 0) u.handshake -= dt;
    if (u.leakRate > 0 && u.state === UnitRun.Running) u.leak += u.leakRate * dt * s.params.memMult;
  }
}

export function restartUnit(s: Sim, u: number): void {
  const unit = s.units[u]!;
  unit.state = UnitRun.Starting;
  unit.timer = 3;
  unit.queue = 0;
  unit.warm = 0.3;
  unit.leak = 0;
  unit.leakRate = 0;
  unit.deadlock = false;
  unit.mem = 0.05;
  if (unit.svc === 'cache') unit.hit = 0;
  s.routing.dirty = true;
}

const GC_PAUSE = 0.45;
const GC_TRIGGER = 0.78;

function memorySystem(s: Sim): void {
  if (!s.has('memory')) return;
  const dt = s.dt;
  for (const n of s.nodes) {
    const t = s.types[n.i]!;
    if (!t.compute) continue;
    if (!n.alive) {
      n.mem = 0.1;
      n.garbage = 0;
      n.gc = 0;
      continue;
    }
    let live = 0;
    for (const u of n.units) {
      const unit = s.units[u]!;
      if (unit.state === UnitRun.Running || unit.state === UnitRun.Migrating) live += unit.mem;
    }
    if (n.gc > 0) {
      // collection frees garbage over the pause, not all at the end: a pause
      // that only released memory once it finished would let the queue it
      // causes push the host into the OOM killer
      n.gc -= dt;
      n.garbage *= Math.pow(0.08, Math.min(dt, n.gc + dt) / GC_PAUSE);
    }
    n.mem = 0.08 + live + n.garbage;
    if (n.gc <= 0 && n.mem > GC_TRIGGER) n.gc = GC_PAUSE;
    n.gcDuty += ((n.gc > 0 ? 1 : 0) - n.gcDuty) * Math.min(1, dt / 6);
    if (n.mem >= 1) {
      // OOM killer: the largest process dies
      let worst = -1;
      let wm = -1;
      for (const u of n.units) {
        const unit = s.units[u]!;
        if (unit.state !== UnitRun.Running) continue;
        if (unit.mem > wm) {
          wm = unit.mem;
          worst = u;
        }
      }
      if (worst >= 0) {
        const unit = s.units[worst]!;
        unit.state = UnitRun.Crashed;
        unit.timer = 0;
        unit.queue = 0;
        unit.blame = n.i;
        unit.reason = unit.leak > 0.15 ? Reason.MemLeak : Reason.Crashed;
        s.routing.dirty = true;
        s.emit({ type: 'trip', ref: n.i, text: `${unit.svc} on ${n.name} killed: out of memory` });
      }
      n.garbage = 0;
      n.gc = 0;
    }
  }
}

/** Serve demand at every provider of one service. */
function serveService(s: Sim, pool: FlowPool, svc: string): void {
  const sdef = s.reg.service(svc);
  const dt = s.dt;
  for (const u of s.units) {
    if (u.svc !== svc) continue;
    const C = unitCapacity(s, u.i);
    let Dn = u.demand;
    let Dp = u.prioDemand;
    const D = Dn + Dp;
    const nominal = u.hosted ? nominalCapacity(s, u.i) : u.capBase;
    if (u.admit < 1) {
      const lim = u.admit * nominal;
      if (D > lim) {
        // admission control rejects normal traffic first
        const keepP = Math.min(Dp, lim);
        const keepN = Math.min(Dn, lim - keepP);
        Dn = keepN;
        Dp = keepP;
      }
    }
    const A = Dn + Dp;
    let served = 0;
    let qN = 1;
    let qP = 1;
    if (sdef.kind === 'circuit') {
      const sp = Math.min(Dp, C);
      const sn = Math.min(Dn, Math.max(0, C - sp));
      served = sp + sn;
      qP = u.prioDemand > 0 ? sp / u.prioDemand : C > 0 ? 1 : 0;
      qN = u.demand > 0 ? sn / u.demand : C > 0 ? 1 : 0;
      u.queue = 0;
      u.lat = 0;
    } else {
      const q0 = u.queue;
      let q = q0 + (A - C) * dt;
      if (q < 0) q = 0;
      const qMax = Math.max(C, nominal * 0.5) * Math.max(0.5, sdef.timeout) * 2.5;
      if (q > qMax) q = qMax;
      served = Math.min(C, A + q0 / dt);
      const lat = C > 1e-6 ? q / C : q > 0 ? 99 : 0;
      const T = Math.max(0.2, sdef.timeout);
      let fresh: number;
      if (u.policy === LIFO) {
        fresh = 0.96;
        u.lat = Math.min(lat, 0.15);
      } else {
        fresh = lat <= T * 0.8 ? 1 : clamp01(1 - (lat - T * 0.8) / (T * 1.2));
        u.lat = lat;
      }
      u.queue = q;
      const sp = Math.min(Dp, served);
      const sn = served - sp;
      qP = u.prioDemand > 0 ? sp / u.prioDemand : C > 0 ? 1 : 0;
      qN = u.demand > 0 ? (sn / u.demand) * fresh : C > 0 ? fresh : 0;
    }
    if (C <= 1e-9) {
      qN = 0;
      qP = 0;
    }
    u.served = served;
    pool.usefulN[u.i] = clamp01(qN);
    pool.usefulP[u.i] = clamp01(qP);
    // per-unit memory, key wear, cache warmth
    if (u.hosted) {
      u.mem = 0.04 + u.queue * sdef.mem * s.params.memMult + u.leak;
      const n = s.nodes[u.node]!;
      if (s.has('memory')) n.garbage += served * sdef.mem * 0.22 * s.params.memMult * dt;
    }
    if (sdef.secure && s.has('keys')) u.keyAge += served * s.params.keyRate * dt;
    if (svc === 'cache' && served > 0 && C > 0) u.hit = approach(u.hit, 0.85, dt, 10);
    if (svc === 'db' && s.has('deadlock') && C > 0 && !u.deadlock) {
      const contention = (served / Math.max(1e-6, C)) * (sdef.writes ?? 0.3) * 2.5;
      const over = contention - 0.55;
      if (over > 0) {
        const hazard = 0.5 * over * over * s.params.hazardMult;
        if (s.rng.float() < hazard * dt) {
          u.deadlock = true;
          u.blame = u.node;
          u.reason = Reason.Deadlock;
          s.emit({ type: 'trip', ref: u.node, text: `deadlock in ${s.nodes[u.node]!.name} database` });
        }
      }
    }
    // dependent demand
    if (u.standalone) continue;
    if (C <= 1e-9 && served <= 0) {
      // still probe deps so dependency quality stays measurable
    }
    let cacheHit = 0;
    sdef.deps.forEach((dep, di) => {
      if (!s.svcPresent.has(dep.svc)) return;
      const dsdef = s.reg.service(dep.svc);
      let amount = Math.max(0.02, served * dep.frac);
      if (dep.mode === 'accelerate') {
        // cache lookups; the hit rate cuts database load
        const table = s.routing.tables.get(dep.svc);
        const cu = table ? table.prov[u.node]! : -1;
        if (cu >= 0) cacheHit = s.units[cu]!.hit * clamp01(u.depQ[di]!);
        const fi = newFlow(pool, dsdef, u.node, u.i, di, amount, false, -1, 0);
        pool.unitFlows[u.i]!.push(fi);
        return;
      }
      if (dep.svc === 'db') amount = Math.max(0.02, amount * (1 - cacheHit));
      if (dep.mode === 'spread') {
        const entries = s.routing.spread.get(u.i);
        if (!entries || !entries.length) {
          const fi = newFlow(pool, dsdef, u.node, u.i, di, amount, false, -1, 0);
          pool.unitFlows[u.i]!.push(fi);
          return;
        }
        let wsum = 0;
        for (const e of entries) wsum += e.w;
        for (const e of entries) {
          const fi = newFlow(pool, dsdef, u.node, u.i, di, (amount * e.w) / Math.max(1e-9, wsum), false, -1, 0);
          const f = pool.flows[fi]!;
          f.fixed = e.u;
          f.path = e.path;
          pool.unitFlows[u.i]!.push(fi);
        }
        return;
      }
      const fi = newFlow(pool, dsdef, u.node, u.i, di, amount, false, -1, 0);
      pool.unitFlows[u.i]!.push(fi);
    });
  }
}

/** Resolve a provider's quality from its useful work and its dependencies. */
function resolveService(s: Sim, pool: FlowPool, svc: string): void {
  const sdef = s.reg.service(svc);
  const dt = s.dt;
  for (const u of s.units) {
    if (u.svc !== svc) continue;
    const n = s.nodes[u.node]!;
    let q = pool.usefulN[u.i]!;
    let qp = pool.usefulP[u.i]!;
    let worstDep = -1;
    let worstVal = 1;
    if (!u.standalone) {
      const flows = pool.unitFlows[u.i]!;
      sdef.deps.forEach((dep, di) => {
        if (!s.svcPresent.has(dep.svc)) {
          u.depQ[di] = 1;
          return;
        }
        let amt = 0;
        let acc = 0;
        let worstF = -1;
        let wq = 2;
        for (const fi of flows) {
          const f = pool.flows[fi]!;
          if (f.slot !== di) continue;
          amt += f.amount;
          acc += f.amount * f.q;
          if (f.q < wq) {
            wq = f.q;
            worstF = fi;
          }
        }
        const raw = amt > 0 ? acc / amt : 1;
        u.depQ[di] = raw;
        if (dep.weight <= 0) return;
        let eff = raw;
        if (dep.grace) {
          if (raw < 0.6) {
            u.grace[di] = (u.grace[di] ?? 0) - dt;
            if (u.grace[di]! > 0) eff = 1;
          } else u.grace[di] = dep.grace;
        }
        // weight blends dependency quality into own quality
        const factor = 1 - dep.weight * (1 - eff);
        q *= factor;
        qp *= factor;
        if (factor < worstVal && worstF >= 0) {
          worstVal = factor;
          worstDep = worstF;
        }
      });
    }
    const stale = svc === 'db' && !!u.cluster && s.has('replication') && u.lag > 3;
    if (svc === 'db' && u.cluster && s.has('consensus')) {
      const w = sdef.writes ?? 0.35;
      const f = (1 - w) * (stale ? 0.7 : 1) + w * u.wq;
      q *= f;
      qp *= f;
    }
    const storageFull = svc === 'storage' && s.has('integrity') && n.journalFill >= 1;
    if (storageFull) {
      // The DB's normal read share continues; the write share cannot commit.
      const readable = 1 - (s.reg.service('db').writes ?? 0.35);
      q *= readable;
      qp *= readable;
    }
    if (svc === 'storage' && s.has('integrity') && n.corrupt > 0.3) {
      const f = Math.max(0, 1 - (n.corrupt - 0.3) * 1.4);
      q *= f;
      qp *= f;
    }
    u.q = clamp01(q);
    u.qs = approach(u.qs, u.q, s.dt, 0.8);
    u.qp = clamp01(qp);
    // blame
    if (u.q >= 0.8 && !stale) {
      if (u.reason !== Reason.Deadlock || !u.deadlock) {
        u.blame = NONE;
        u.reason = Reason.None;
      }
      continue;
    }
    if (!n.alive) {
      u.blame = n.blame >= 0 ? n.blame : u.node;
      u.reason = n.reason || Reason.HwFailure;
    } else if (u.svc === 'gps' && s.eventActive('gpsLoss', -1)) {
      u.blame = u.node;
      u.reason = Reason.SignalLost;
    } else if (u.deadlock) {
      u.blame = u.node;
      u.reason = Reason.Deadlock;
    } else if (u.state === UnitRun.Crashed) {
      u.blame = u.node;
      u.reason = u.leak > 0.15 ? Reason.MemLeak : Reason.Crashed;
    } else if (u.state === UnitRun.Starting) {
      u.blame = u.node;
      u.reason = Reason.Starting;
    } else if (n.gc > 0 || n.mem > 0.8) {
      u.blame = u.node;
      let leaky = false;
      for (const x of n.units) if (s.units[x]!.leak > 0.15) leaky = true;
      u.reason = leaky ? Reason.MemLeak : Reason.GcThrash;
    } else if (pool.usefulN[u.i]! < 0.75) {
      // overload: thermal throttling, a cold cache, or just too much demand
      if (s.has('cooling') && s.types[u.node]!.heat && n.temp > 0.8) {
        u.blame = n.coolGot < n.coolNeed * 0.7 ? n.blame : u.node;
        u.reason = n.coolGot < n.coolNeed * 0.7 ? Reason.NoCooling : Reason.Overheat;
        if (u.blame < 0) u.blame = u.node;
      } else {
        u.blame = u.node;
        u.reason = Reason.Overload;
      }
    } else if (storageFull) {
      u.blame = u.node;
      u.reason = Reason.StorageFull;
    } else if (stale && (s.elections[u.cluster] ?? 0) === 0) {
      u.blame = u.node;
      u.reason = Reason.Stale;
    } else if (svc === 'db' && u.wq < 0.5 && s.has('consensus')) {
      u.blame = u.blame >= 0 && u.reason === Reason.NoQuorum ? u.blame : u.node;
      u.reason = u.reason === Reason.Election ? Reason.Election : Reason.NoQuorum;
    } else if (svc === 'storage' && n.corrupt > 0.3) {
      u.blame = u.node;
      u.reason = Reason.Corruption;
    } else if (worstDep >= 0) {
      const f = pool.flows[worstDep]!;
      u.blame = f.blame >= 0 ? f.blame : u.node;
      u.reason = f.reason || Reason.DepFailure;
    } else {
      u.blame = u.node;
      u.reason = Reason.Overload;
    }
  }
  // flows of this service
  const list = pool.bySvc.get(svc);
  if (!list) return;
  for (const fi of list) {
    const f = pool.flows[fi]!;
    if (f.prov < 0) {
      f.q = 0;
      f.reason = Reason.NoRoute;
      f.blame = noRouteBlame(s, f);
      continue;
    }
    const p = s.units[f.prov]!;
    let q = (f.prio ? p.qp : p.q) * f.delivery;
    const lf = latencyFactor(f.lat + p.lat, sdef.timeout);
    q *= lf;
    let trust = 0;
    if ((sdef.secure || (s.params.strictTrust && p.hosted)) && f.srcUnit >= 0) {
      trust = trustCheck(s, f.src, f.prov);
      if (trust) q = 0;
    }
    f.q = clamp01(q);
    if (f.q >= 0.8) {
      f.blame = NONE;
      f.reason = 0;
      continue;
    }
    if (trust) {
      f.reason = trust;
      if (trust === Reason.ClockSkew) {
        const c = s.nodes[f.src]!;
        const pn = s.nodes[p.node]!;
        f.blame = Math.abs(c.skew) > Math.abs(pn.skew) ? timeBlame(s, f.src) : timeBlame(s, p.node);
      } else if (trust === Reason.ChainBroken) f.blame = s.nodes[p.node]!.issuer;
      else f.blame = p.node;
    } else if (f.delivery < 0.75 && f.worstLink !== -1) {
      if (f.worstLink <= -2) {
        f.blame = -2 - f.worstLink;
        f.reason = Reason.Congestion;
      } else {
        const l = s.links[f.worstLink]!;
        f.blame = l.blame >= 0 ? l.blame : LINK_BASE + f.worstLink;
        f.reason = l.reason || Reason.Congestion;
      }
    } else if (lf < 0.75) {
      f.blame = f.worstLink >= 0 ? LINK_BASE + f.worstLink : p.node;
      f.reason = f.worstLink >= 0 ? Reason.Congestion : Reason.Overload;
    } else {
      f.blame = p.blame >= 0 ? p.blame : p.node;
      f.reason = p.reason || Reason.DepFailure;
    }
  }
}

/** When there is no live route, follow the nominal route to the first broken element. */
function noRouteBlame(s: Sim, f: Flow): Ref {
  const nominal = s.routing.nominal.get(f.svc);
  if (!nominal) return f.src;
  let cur = f.src;
  for (let hops = 0; hops < 96; hops++) {
    const j = nominal[cur]!;
    if (j < 0) {
      // reached a provider location (or no provider at all)
      for (const u of s.nodes[cur]!.units) {
        const unit = s.units[u]!;
        if (unit.svc === f.svc) return unit.blame >= 0 ? unit.blame : s.nodes[cur]!.blame >= 0 ? s.nodes[cur]!.blame : cur;
      }
      return cur;
    }
    const l = s.links[j]!;
    if (!l.alive) {
      if (l.blame >= 0) return l.blame;
      return LINK_BASE + j;
    }
    const nxt = l.a === cur ? l.b : l.a;
    const n = s.nodes[nxt]!;
    if (!n.alive) return n.blame >= 0 ? n.blame : nxt;
    cur = nxt;
  }
  return f.src;
}

/** A skewed clock is the fault of whatever cut it off from time. */
function timeBlame(s: Sim, i: number): Ref {
  const n = s.nodes[i]!;
  if (n.tsrc >= 0 && n.tsrc !== i) {
    const ts = s.nodes[n.tsrc]!;
    if (Math.abs(ts.skew) > s.params.replayWindow * 0.5) return ts.blame >= 0 ? ts.blame : n.tsrc;
  }
  return n.blame >= 0 && n.reason === Reason.ClockSkew ? n.blame : i;
}

export function servicesSystem(s: Sim): void {
  const pool = s.flows;
  const N = s.nodes.length;
  const U = s.units.length;
  const L = s.links.length;
  const dt = s.dt;
  if (pool.usefulN.length < U) {
    pool.usefulN = new Float64Array(U);
    pool.usefulP = new Float64Array(U);
  }
  if (pool.linkLoad.length < L) pool.linkLoad = new Float64Array(L);
  if (pool.transit.length < N) pool.transit = new Float64Array(N);
  while (pool.unitFlows.length < U) pool.unitFlows.push([]);
  while (pool.consumerFlows.length < N) pool.consumerFlows.push([]);

  unitTimers(s);
  allocateCpu(s);
  for (const u of s.units) {
    u.demand = 0;
    u.prioDemand = 0;
    pool.unitFlows[u.i]!.length = 0;
  }
  pool.count = 0;
  for (const list of pool.bySvc.values()) list.length = 0;
  pool.linkLoad.fill(0);
  pool.transit.fill(0);

  // ---- consumer demand ---------------------------------------------
  const hour = s.hour();
  for (const c of s.consumers) {
    const n = s.nodes[c]!;
    const t = s.types[c]!;
    const flows = pool.consumerFlows[c]!;
    flows.length = 0;
    const curve = dayDemand(hour, n.biz) * s.params.demandMult * (s.def.demand ?? 1);
    t.consumes!.forEach((cd, k) => {
      if (!s.svcPresent.has(cd.svc)) {
        n.sat[k] = 1;
        return;
      }
      if (cd.during && !s.eventActive(cd.during, n.reg)) {
        n.sat[k] = 1;
        return;
      }
      const sdef = s.reg.service(cd.svc);
      let d = cd.base * n.scale * curve;
      for (const e of s.activeEvents) {
        if (e.kind === 'surge' && (e.region < 0 || e.region === n.reg) && (!e.svc || e.svc === cd.svc)) d *= e.mult;
      }
      const retry = 1 + (sdef.kind === 'request' ? 1.2 : 0.6) * s.params.retryMult * (1 - n.sat[k]!);
      d *= retry;
      const prio = n.prio >= 2 && s.has('priority');
      const fi = newFlow(pool, sdef, c, -1, k, d, prio, -1, 0);
      flows.push(fi);
      for (const cdep of sdef.clientDeps) {
        if (!s.svcPresent.has(cdep.svc)) continue;
        const ci = newFlow(pool, s.reg.service(cdep.svc), c, -1, k, d * cdep.frac, prio, fi, 0);
        flows.push(ci);
      }
    });
  }
  // ---- maintenance traffic: time sync, telemetry, grid control ------
  const timeOn = s.has('time') && s.svcPresent.has('time');
  const monOn = s.has('monitoring') && s.svcPresent.has('mon');
  const scadaOn = s.has('scada') && s.svcPresent.has('scada');
  const maint: number[] = [];
  for (let i = 0; i < N; i++) {
    const t = s.types[i]!;
    if (timeOn && t.clock && !t.builtin?.some((b) => b.svc === 'time')) maint.push(newFlow(pool, s.reg.service('time'), i, -1, 0, 0.05, false, -1, MAINT_TIME));
    if (monOn && t.physical && !t.noc) maint.push(newFlow(pool, s.reg.service('mon'), i, -1, 0, 0.02, false, -1, MAINT_MON));
    if (scadaOn && t.scada) maint.push(newFlow(pool, s.reg.service('scada'), i, -1, 0, 0.03, false, -1, MAINT_SCADA));
  }

  // ---- pass A: route and serve, top-down ----------------------------
  const order = s.reg.serviceOrder();
  for (const svc of order) {
    if (!s.svcPresent.has(svc)) continue;
    const list = pool.bySvc.get(svc);
    if (list) {
      for (let k = 0; k < list.length; k++) {
        const f = pool.flows[list[k]!]!;
        routeFlow(s, pool, f);
        if (f.prov >= 0) {
          const u = s.units[f.prov]!;
          const arrived = f.amount * f.delivery * (u.handshake > 0 && f.srcUnit >= 0 ? 1.3 : 1);
          if (f.prio) u.prioDemand += arrived;
          else u.demand += arrived;
        }
      }
    }
    serveService(s, pool, svc);
  }
  memorySystem(s);

  // ---- link and router utilisation (used next tick) -----------------
  for (let j = 0; j < L; j++) {
    if (s.kinds[j]!.medium !== 'data') continue;
    const l = s.links[j]!;
    const eff = l.cap * (1 - l.fade) * (l.hp < 1 ? 0.5 + 0.5 * l.hp : 1);
    l.load = pool.linkLoad[j]!;
    l.util = eff > 1e-9 ? l.load / eff : l.load > 0 ? 9 : 0;
    let loss = l.util > 1 ? 1 - 1 / l.util : 0;
    if (l.hp < 1) loss += (1 - l.hp) * 0.25;
    l.loss = l.alive ? Math.min(0.95, loss) : 1;
  }
  for (let i = 0; i < N; i++) {
    const t = s.types[i]!;
    if (!t.router) continue;
    const n = s.nodes[i]!;
    n.xload = pool.transit[i]! / (t.router.cap * n.scale * n.perf * (n.hp < 0.5 ? 0.4 + n.hp : 1));
  }
  // appliance load
  for (const u of s.units) {
    if (u.hosted) continue;
    const n = s.nodes[u.node]!;
    const c = u.capBase;
    const l = c > 0 ? (u.demand + u.prioDemand) / c : 0;
    if (!s.types[u.node]!.compute) n.load = s.types[u.node]!.router ? Math.max(l, n.xload) : l;
  }

  // ---- pass B: quality, bottom-up ----------------------------------
  for (let k = order.length - 1; k >= 0; k--) {
    const svc = order[k]!;
    if (!s.svcPresent.has(svc)) continue;
    resolveService(s, pool, svc);
  }

  // ---- maintenance results ------------------------------------------
  for (const fi of maint) {
    const f = pool.flows[fi]!;
    const n = s.nodes[f.src]!;
    if (f.maint === MAINT_TIME) {
      n.timeQ = f.q;
      n.tsrc = f.prov >= 0 ? s.units[f.prov]!.node : -1;
    } else if (f.maint === MAINT_MON) {
      if (f.q > 0.5 && n.alive) n.telem = 0;
      else n.telem += dt;
    } else if (f.maint === MAINT_SCADA) {
      n.scadaQ = f.q;
    }
  }
  if (!monOn) for (const n of s.nodes) n.telem = 0;

  // ---- consumer satisfaction ----------------------------------------
  const waterOn = s.has('water');
  for (const c of s.consumers) {
    const n = s.nodes[c]!;
    const t = s.types[c]!;
    const flows = pool.consumerFlows[c]!;
    let worst = 2;
    let worstBlame: Ref = NONE;
    let worstReason = 0;
    // per-slot satisfaction
    const slotQ = new Map<number, number>();
    for (const fi of flows) {
      const f = pool.flows[fi]!;
      if (f.parent >= 0) continue;
      slotQ.set(f.slot, f.q);
    }
    for (const fi of flows) {
      const f = pool.flows[fi]!;
      if (f.parent < 0) continue;
      const dep = f.sdef;
      const parentSvc = pool.flows[f.parent]!.sdef;
      const cd = parentSvc.clientDeps.find((d) => d.svc === dep.id);
      const w = cd?.weight ?? 1;
      slotQ.set(f.slot, (slotQ.get(f.slot) ?? 1) * (1 - w * (1 - f.q)));
    }
    let total = 0;
    let wsum = 0;
    const add = (q: number, w: number, blame: Ref, reason: number): void => {
      total += q * w;
      wsum += w;
      if (q < worst) {
        worst = q;
        worstBlame = blame;
        worstReason = reason;
      }
    };
    if (t.power && s.has('power')) add(n.pwr, 0.35, n.pwr < 0.85 ? n.blame : NONE, n.pwr < 0.85 ? n.reason : 0);
    t.consumes!.forEach((cd, k) => {
      if (!slotQ.has(k)) return;
      const q = clamp01(slotQ.get(k)!);
      n.sat[k] = q;
      // find blame from the worst flow in this slot
      let fb: Ref = NONE;
      let fr = 0;
      let fq = 2;
      for (const fi of flows) {
        const f = pool.flows[fi]!;
        if (f.slot !== k) continue;
        if (f.q < fq) {
          fq = f.q;
          fb = f.blame;
          fr = f.reason;
        }
      }
      const w = cd.svc === 'alert' ? 0.4 : cd.svc === 'voice' ? 0.28 : 0.28;
      add(q, w, fb, fr);
    });
    if (waterOn && t.water?.demand) add(n.waterQ, 0.15, NONE, 0);
    const qual = wsum > 0 ? total / wsum : 1;
    n.qual = qual;
    n.happy = approach(n.happy, qual, dt, 2.5);
    if (worst < 0.8) {
      n.blame = worstBlame;
      n.reason = worstReason || Reason.DepFailure;
    } else {
      n.blame = NONE;
      n.reason = 0;
    }
  }

  // ---- node-level blame from units (for alive nodes) ----------------
  for (const n of s.nodes) {
    if (!n.alive || s.types[n.i]!.consumes || n.blame >= 0) continue;
    let worstQ = 0.8;
    for (const u of n.units) {
      const unit = s.units[u]!;
      if (unit.q < worstQ && unit.blame >= 0) {
        worstQ = unit.q;
        n.blame = unit.blame;
        n.reason = unit.reason;
      }
    }
    if (n.blame < 0 && n.units.length) {
      let q = 1;
      for (const u of n.units) q = Math.min(q, s.units[u]!.q);
      n.qual = q;
    }
  }
  for (const n of s.nodes) {
    if (s.types[n.i]!.consumes) continue;
    if (n.units.length) {
      let q = 1;
      for (const u of n.units) q = Math.min(q, s.units[u]!.q);
      n.qual = n.alive ? q : 0;
    } else n.qual = n.alive ? 1 : 0;
  }
  // A missing management channel blocks remote operation, even while customer traffic is fine.
  // A site designed to run locally has no nominal management path to lose.
  for (const fi of maint) {
    const f = pool.flows[fi]!;
    const n = s.nodes[f.src]!;
    if (!n.alive || !n.on || n.blame >= 0 || (s.routing.nominal.get(f.svc)?.[n.i] ?? -1) < 0) continue;
    if (f.maint === MAINT_SCADA && n.scadaQ < 0.5) {
      n.reason = Reason.NoControl;
    } else if (f.maint === MAINT_MON && n.telem > 2 && !s.types[n.i]!.scada) {
      n.reason = Reason.Unmonitored;
    } else continue;
    n.blame = f.blame >= 0 ? f.blame : n.i;
  }
  void unitUp;
}
