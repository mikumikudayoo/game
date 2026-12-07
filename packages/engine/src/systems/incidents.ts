/**
 * Incidents are symptoms the operator can see. Each one is traced through the
 * blame chain to a root cause. When a fix at a root resolves several
 * incidents, that counts as a chain repair (combo).
 */
import type { Sim } from '../sim.ts';
import { type Incident, LINK_BASE, NF, NONE, Reason, type Ref, UnitRun } from '../types.ts';
import { GEN_OFF } from './power.ts';

export interface Status {
  sev: number;
  kind: number;
}

const OK: Status = { sev: 0, kind: 0 };

export function nodeStatus(s: Sim, i: number): Status {
  const n = s.nodes[i]!;
  const t = s.types[i]!;
  // Customer service and physical faults have priority over advisory diagnostics.
  let advisory = OK;
  if (n.on && n.alive) {
    if (n.cold > 0) advisory = { sev: 1, kind: Reason.ColdStart };
    else if (n.reason === Reason.Unmonitored || n.reason === Reason.NoControl) advisory = { sev: 1, kind: n.reason };
  }
  if (t.consumes) {
    // a district is an incident when service is bad now AND has been for a
    // moment (happy lags quality): sub-second blips such as a GC pause
    // upstream do not count, and a district that is recovering is not one
    const q = Math.max(n.qual, n.happy);
    if (q < 0.5) return { sev: 2, kind: n.reason || Reason.DepFailure };
    if (q < 0.8) return { sev: 1, kind: n.reason || Reason.DepFailure };
    return advisory;
  }
  if (t.depot) return OK;
  if (!n.on) return OK;
  if (t.gen) {
    if (n.faults & (NF.HW | NF.TRIPPED)) return { sev: 2, kind: n.faults & NF.HW ? Reason.HwFailure : Reason.Tripped };
    if (n.faults & NF.NOFUEL) return { sev: 2, kind: Reason.NoFuel };
    if (t.gen.kind === 'genset' && n.gState !== GEN_OFF && n.fuel < (t.gen.fuel ?? 1) * 0.25) return { sev: 1, kind: Reason.NoFuel };
    if (t.gen.kind === 'battery' && n.soc < (t.gen.storage ?? 1) * n.scale * 0.15 && n.gOut > 0) return { sev: 1, kind: Reason.PowerDeficit };
    if (n.freq < 0.97 && n.gOut > 0) return { sev: 1, kind: Reason.Brownout };
    if (n.hp < 0.5) return { sev: 1, kind: Reason.HwFailure };
    return advisory;
  }
  if (!n.alive) return { sev: 2, kind: n.reason || Reason.HwFailure };
  let st: Status = OK;
  const bump = (sev: number, kind: number): void => {
    if (sev > st.sev) st = { sev, kind };
  };
  if (n.hp < 0.5) bump(1, Reason.HwFailure);
  if (t.hub && n.load > 1) bump(1, Reason.Overload);
  if (t.power && n.pwr < 0.85 && n.ups > 0) bump(1, Reason.NoPower);
  if (s.has('cooling') && t.heat && n.temp > 0.85) bump(1, Reason.Overheat);
  // one GC pause is normal; spending a quarter of the time paused is thrashing
  const thrash = s.has('memory') && t.compute && (n.gcDuty > 0.25 || n.mem > 0.97);
  const pausing = n.gc > 0 && !thrash;
  if (thrash) bump(1, Reason.GcThrash);
  if (t.router && n.xload > 1.05) bump(1, Reason.Congestion);
  const hasSecure = n.units.some((u) => s.reg.service(s.units[u]!.svc).secure);
  if (s.has('certs') && (hasSecure || t.issuer === 'intermediate')) {
    const left = n.certExp - s.time;
    if (left <= 0) bump(2, Reason.CertExpired);
    else if (left < 30) bump(1, Reason.CertExpiring);
    if (n.revoked) bump(2, Reason.ChainBroken);
  }
  if (s.has('time') && t.clock && Math.abs(n.skew) > s.params.replayWindow * 0.6) {
    bump(Math.abs(n.skew) > s.params.replayWindow ? 2 : 1, Reason.ClockSkew);
  }
  if (n.journalFill >= 0.85) bump(n.journalFill >= 1 ? 2 : 1, Reason.StorageFull);
  if (s.has('integrity') && n.corrupt > 0.2) bump(n.corrupt > 0.3 ? 2 : 1, Reason.Corruption);
  for (const u of n.units) {
    const unit = s.units[u]!;
    if (unit.state === UnitRun.Stopped) continue;
    if (unit.state === UnitRun.Crashed) bump(2, unit.reason || Reason.Crashed);
    else if (unit.deadlock) bump(2, Reason.Deadlock);
    else if (s.has('keys') && s.reg.service(unit.svc).secure && unit.keyAge >= 0.8) bump(unit.keyAge >= 1 ? 2 : 1, Reason.KeyFatigue);
    if (unit.reason === Reason.Stale) bump(1, Reason.Stale);
    if (pausing) continue;
    // like districts: a dip has to last a moment to count
    const uq = Math.max(unit.q, unit.qs);
    if (uq < 0.4) bump(2, unit.reason || Reason.DepFailure);
    else if (uq < 0.75) bump(1, unit.reason || Reason.Overload);
  }
  return st.sev ? st : advisory;
}

export function linkStatus(s: Sim, j: number): Status {
  const l = s.links[j]!;
  if (l.virt !== 0) {
    if (l.virt === 1 && l.fade >= 0.5) return { sev: 1, kind: Reason.Fade };
    return OK;
  }
  if (!l.closed) return OK;
  if (l.faults & (1 | 2) || l.hp <= 0.05) return { sev: 2, kind: l.faults & 2 ? Reason.Tripped : Reason.LinkDown };
  const k = s.kinds[j]!;
  if (k.medium === 'power' && s.has('flow') && l.util > 1.02) return { sev: 1, kind: Reason.Overload };
  if (k.medium === 'data' && l.util > 1.05) return { sev: 1, kind: Reason.Congestion };
  if (l.fade >= 0.5) return { sev: 1, kind: Reason.Fade };
  return OK;
}

export function blameOf(s: Sim, r: Ref): Ref {
  if (r >= LINK_BASE) return s.links[r - LINK_BASE]?.blame ?? NONE;
  return s.nodes[r]?.blame ?? NONE;
}

export function reasonOf(s: Sim, r: Ref): number {
  if (r >= LINK_BASE) return s.links[r - LINK_BASE]?.reason ?? 0;
  return s.nodes[r]?.reason ?? 0;
}

/** Follow the blame chain to its root. Returns the chain (symptom first, root last). */
export function traceChain(s: Sim, start: Ref): { chain: Ref[]; root: Ref; reason: number } {
  const chain: Ref[] = [start];
  let cur = start;
  let reason = reasonOf(s, start);
  for (let hop = 0; hop < 24; hop++) {
    const b = blameOf(s, cur);
    if (b === NONE || b === cur || chain.includes(b)) break;
    reason = reasonOf(s, cur) || reason;
    chain.push(b);
    cur = b;
  }
  const own = reasonOf(s, cur);
  if (blameOf(s, cur) === cur && own) reason = own;
  return { chain, root: cur, reason };
}

export function incidentSystem(s: Sim): void {
  const now = s.time;
  const active = new Map<Ref, Incident>();
  for (const inc of s.incidents.values()) active.set(inc.target, inc);
  const seen = new Set<Ref>();
  const check = (ref: Ref, st: Status): void => {
    const inc = active.get(ref);
    if (st.sev > 0) {
      seen.add(ref);
      const { root, reason } = traceChain(s, ref);
      if (!inc) {
        const ni: Incident = {
          id: s.nextIncidentId++, kind: st.kind, target: ref, sev: st.sev, start: now, end: -1,
          root, rootReason: reason || st.kind, escalated: false, combo: 0,
        };
        s.incidents.set(ni.id, ni);
        s.emit({ type: 'incident', id: ni.id, ref, sev: st.sev });
      } else {
        if (st.sev > inc.sev) {
          if (inc.sev === 1) {
            inc.escalated = true;
            s.score.failures++;
            s.emit({ type: 'escalated', id: inc.id, ref, sev: st.sev });
          }
        }
        inc.sev = st.sev;
        inc.kind = st.kind;
        inc.root = root;
        inc.rootReason = reason || st.kind;
      }
    }
  };
  for (let i = 0; i < s.nodes.length; i++) check(i, nodeStatus(s, i));
  for (let j = 0; j < s.links.length; j++) {
    if (s.links[j]!.virt !== 0 && s.links[j]!.virt !== 1) continue;
    check(LINK_BASE + j, linkStatus(s, j));
  }
  // resolve incidents that cleared
  for (const inc of [...s.incidents.values()]) {
    if (seen.has(inc.target)) continue;
    inc.end = now;
    s.incidents.delete(inc.id);
    s.history.push(inc);
    if (s.history.length > 500) s.history.splice(0, s.history.length - 400);
    const dur = inc.end - inc.start;
    s.score.mttrSum += dur;
    s.score.mttrCount++;
    // prevention: a warning that never became a failure, after operator action nearby
    const touched = Math.max(s.touched.get(inc.target) ?? -1e9, s.touched.get(inc.root) ?? -1e9);
    if (!inc.escalated && inc.sev === 1 && touched >= (inc.start - 2) * s.params.tickRate) {
      s.score.prevented++;
      s.emit({ type: 'prevented', ref: inc.target });
    }
    // chain repair credit
    for (const f of s.fixes) {
      if ((f.ref === inc.root || f.ref === inc.target) && s.tick - f.tick < 12 * s.params.tickRate) {
        f.n++;
        inc.combo = f.n;
        if (f.n >= 2) s.emit({ type: 'combo', n: f.n, ref: f.ref, player: f.player });
        break;
      }
    }
    s.emit({ type: 'resolved', id: inc.id, ref: inc.target });
  }
  // finalize old fixes
  const limit = 12 * s.params.tickRate;
  for (let k = s.fixes.length - 1; k >= 0; k--) {
    const f = s.fixes[k]!;
    if (s.tick - f.tick >= limit) {
      if (f.n >= 3) {
        s.score.combos++;
        s.score.comboPoints += f.n * f.n * 5;
        if (f.n > s.score.bestCombo) s.score.bestCombo = f.n;
      }
      s.fixes.splice(k, 1);
    }
  }
  // stabilisation cue
  if (s.incidents.size === 0) {
    s.stableTicks++;
    if (s.stableTicks === 3) s.emit({ type: 'stabilized' });
  } else s.stableTicks = 0;
}

/** Is this entity currently the root of an active incident? */
export function isActiveRoot(s: Sim, r: Ref): boolean {
  for (const inc of s.incidents.values()) if (inc.root === r) return true;
  return false;
}

export function hasSymptom(s: Sim, r: Ref): boolean {
  for (const inc of s.incidents.values()) if (inc.target === r && inc.root !== r) return true;
  return false;
}
