/**
 * Public trust, objectives, scoring and the end of a level.
 */
import type { Sim } from '../sim.ts';
import { clamp01 } from '../math.ts';
import { LF, NF, UnitRun, type ObjectiveDef } from '../types.ts';
import { GEN_ON } from './power.ts';

export interface ObjectiveState {
  def: ObjectiveDef;
  label: string;
  primary: boolean;
  done: boolean;
  failed: boolean;
  /** 0..1 display progress */
  progress: number;
  acc: number;
  n: number;
  breach: number;
}

function label(s: Sim, d: ObjectiveDef): string {
  if (d.label) return d.label;
  switch (d.kind) {
    case 'uptime': {
      const scope = d.region !== undefined ? ` in ${s.def.regions.find((r) => r.id === d.region)?.name ?? 'region'}` : '';
      const svc = d.svc ? `${s.reg.service(d.svc).name.toLowerCase()} ` : '';
      return `Keep ${svc}service at ${Math.round(d.target * 100)}%${scope}`;
    }
    case 'recover':
      return `Restore ${nodeName(s, d.target)}`;
    case 'restore':
      return d.what === 'power' ? `Restore power everywhere by ${fmtT(d.by)}` : `Restore all service by ${fmtT(d.by)}`;
    case 'protect':
      return `Keep ${d.nodes.length > 1 ? `${d.nodes.length} critical sites` : nodeName(s, d.nodes[0]!)} above ${Math.round(d.min * 100)}% (no outage over ${Math.round(d.grace)}s)`;
    case 'renew':
      return `Renew ${d.nodes.length} certificate${d.nodes.length > 1 ? 's' : ''} by ${fmtT(d.by)}`;
    case 'budget':
      return `Spend at most ${d.max} credits`;
    case 'quorum':
      return `Database ${d.cluster} keeps a leader`;
    case 'noRootLoss':
      return 'No priority breaches';
  }
}

function nodeName(s: Sim, id: string): string {
  const i = s.nodeIndex.get(id);
  return i === undefined ? id : s.nodes[i]!.name;
}

export function fmtT(sec: number): string {
  const m = Math.floor(sec / 60);
  const ss = Math.floor(sec % 60);
  return `${m}:${ss < 10 ? '0' : ''}${ss}`;
}

export function createObjectiveStates(s: Sim): ObjectiveState[] {
  return s.def.objectives.map((d) => ({
    def: d, label: label(s, d), primary: d.primary !== false, done: false, failed: false, progress: 0, acc: 0, n: 0, breach: 0,
  }));
}

export function consumerWeight(s: Sim, i: number): number {
  const t = s.types[i]!;
  return (t.weight ?? 1) * s.nodes[i]!.scale;
}

/** Judge the service or equipment itself, after the scripted fault has occurred. */
function recovered(s: Sim, o: ObjectiveState, d: Extract<ObjectiveDef, { kind: 'recover' }>): boolean {
  if (d.condition === 'line') {
    const j = s.linkIndex.get(d.target);
    return j !== undefined && s.links[j]!.alive && !(s.links[j]!.faults & (LF.CUT | LF.TRIPPED));
  }
  if (d.condition === 'majority') return (s.clusters.get(d.target) ?? []).some(i => s.units[i]!.role === 1);
  const i = s.nodeIndex.get(d.target);
  if (i === undefined) return false;
  const n = s.nodes[i]!;
  const units = n.units.map(u => s.units[u]!).filter(u => !d.svc || u.svc === d.svc);
  switch (d.condition) {
    case 'online': return n.alive && n.hp > 0.5 && !(n.faults & (NF.HW | NF.TRIPPED));
    case 'generating': return n.alive && n.gState === GEN_ON && !(n.faults & NF.TRIPPED);
    case 'freshKey': return units.some(u => u.keyAge < 0.3 && u.rotating <= 0 && u.state === UnitRun.Running);
    case 'cleanMemory': return units.some(u => u.leakRate === 0 && u.leak < 0.1 && u.state === UnitRun.Running);
    case 'workload': return n.alive && units.some(u => u.state === UnitRun.Running);
    case 'integrity': return n.alive && n.corrupt < 0.1 && n.scrub <= 0;
    case 'issuer': return n.alive && !n.revoked && n.certExp > s.time;
    case 'shed': return n.prio === 0;
    case 'priority': return n.prio === 2;
    case 'queue': return units.some(u => u.state === UnitRun.Running && (u.policy === 1 || u.admit < 1));
    case 'unlocked':
      if (units.some(u => u.deadlock)) o.acc = 1;
      return o.acc === 1 && units.some(u => u.state === UnitRun.Running && !u.deadlock);
  }
}

export function objectiveSystem(s: Sim): void {
  const dt = s.dt;
  const now = s.time;
  let served = 0;
  let total = 0;
  let deficit = 0;
  for (const c of s.consumers) {
    const n = s.nodes[c]!;
    const w = consumerWeight(s, c);
    served += w * n.happy;
    total += w;
    deficit += w * Math.max(0, 0.92 - n.happy) / 0.92;
    if (s.types[c]!.weight && s.types[c]!.weight! > 1 && n.happy < 0.7) s.score.priorityBreachTime += dt;
    if (n.happy < 0.5) s.score.outageSeconds += dt;
  }
  const avg = total > 0 ? served / total : 1;
  s.avgHappy = avg;
  s.score.servedWeighted += served * dt;
  s.score.demandWeighted += total * dt;
  s.score.uptimeSamples++;
  // public trust
  const drain = total > 0 ? deficit / total : 0;
  const pressure = (s.def.pressure ?? 1) * s.params.pressureMult;
  s.trust -= dt * 4.2 * pressure * drain;
  if (avg > 0.9) s.trust += dt * Math.min(1.5, (avg - 0.9) * 15);
  s.trust = Math.max(0, Math.min(100, s.trust));

  for (const o of s.objectives) {
    if (o.done && o.def.kind !== 'uptime') continue;
    const d = o.def;
    switch (d.kind) {
      case 'uptime': {
        let sv = 0;
        let tt = 0;
        for (const c of s.consumers) {
          const n = s.nodes[c]!;
          if (d.region !== undefined && n.reg !== d.region) continue;
          const w = consumerWeight(s, c);
          let q = n.happy;
          if (d.svc) {
            const k = s.types[c]!.consumes!.findIndex((x) => x.svc === d.svc);
            if (k < 0) continue;
            q = n.sat[k]!;
          }
          sv += w * q;
          tt += w;
        }
        o.acc += (tt > 0 ? sv / tt : 1) * dt;
        o.n += dt;
        const v = o.n > 0 ? o.acc / o.n : 1;
        o.progress = clamp01(v / d.target);
        break;
      }
      case 'recover':
        if (now >= d.after && recovered(s, o, d)) {
          o.done = true;
          o.progress = 1;
          s.emit({ type: 'objective', text: `${o.label}: done` });
        }
        break;
      case 'restore': {
        if (now < (d.after ?? 0)) break;
        let ok = true;
        let good = 0;
        for (const c of s.consumers) {
          const n = s.nodes[c]!;
          const fine = d.what === 'power' ? n.pwr > 0.9 : n.happy > 0.85;
          if (fine) good++;
          else ok = false;
        }
        o.progress = s.consumers.length ? good / s.consumers.length : 1;
        if (ok && now <= d.by) {
          o.done = true;
          s.emit({ type: 'objective', text: `${o.label}: done` });
        } else if (now > d.by && !o.done) o.failed = true;
        break;
      }
      case 'protect': {
        let low = false;
        for (const id of d.nodes) {
          const i = s.nodeIndex.get(id);
          if (i !== undefined && s.nodes[i]!.happy < d.min) low = true;
        }
        // an outage is measured while it lasts; once service is back the
        // clock drains, so separate short dips do not add up to a failure
        if (low) o.breach += dt;
        else o.breach = Math.max(0, o.breach - dt * 0.5);
        if (o.breach > d.grace && !o.failed) {
          o.failed = true;
          s.emit({ type: 'objective', text: `${o.label}: failed` });
        }
        o.progress = clamp01(1 - o.breach / Math.max(0.1, d.grace));
        break;
      }
      case 'renew': {
        let good = 0;
        for (const id of d.nodes) {
          const i = s.nodeIndex.get(id);
          if (i !== undefined && s.nodes[i]!.certExp > now + 60) good++;
        }
        o.progress = d.nodes.length ? good / d.nodes.length : 1;
        if (good === d.nodes.length && now <= d.by) {
          o.done = true;
          s.emit({ type: 'objective', text: `${o.label}: done` });
        } else if (now > d.by && !o.done) o.failed = true;
        break;
      }
      case 'budget':
        o.progress = clamp01(1 - s.score.budgetSpent / Math.max(1, d.max));
        if (s.score.budgetSpent > d.max) o.failed = true;
        break;
      case 'quorum': {
        const members = s.clusters.get(d.cluster) ?? [];
        const hasLeader = members.some((m) => s.units[m]!.role === 1);
        if (!hasLeader) o.breach += dt;
        if (o.breach > d.min) o.failed = true;
        o.progress = clamp01(1 - o.breach / Math.max(1, d.min));
        break;
      }
      case 'noRootLoss':
        if (s.score.priorityBreachTime > 5) o.failed = true;
        o.progress = clamp01(1 - s.score.priorityBreachTime / 5);
        break;
    }
  }

  // income
  s.budget += dt * served * 0.06 * s.params.incomeMult;

  if (s.trust <= 0 && s.params.sandbox) s.trust = 0;
  else if (s.trust <= 0) {
    s.status = 'lost';
    s.endReason = 'Public trust collapsed.';
    s.emit({ type: 'lost', text: s.endReason });
    return;
  }
  const endless = s.def.duration <= 0;
  if (!endless && now >= s.def.duration) {
    let ok = true;
    for (const o of s.objectives) {
      if (o.def.kind === 'uptime') {
        const v = o.n > 0 ? o.acc / o.n : 1;
        o.done = v >= o.def.target;
        if (!o.done) o.failed = true;
      }
      if (o.primary && (o.failed || (!o.done && o.def.kind !== 'protect' && o.def.kind !== 'budget' && o.def.kind !== 'quorum' && o.def.kind !== 'noRootLoss'))) ok = false;
      if ((o.def.kind === 'protect' || o.def.kind === 'budget' || o.def.kind === 'quorum' || o.def.kind === 'noRootLoss') && !o.failed) o.done = true;
    }
    s.status = ok ? 'won' : 'lost';
    s.endReason = ok ? 'Shift complete.' : 'Objectives not met.';
    s.emit({ type: ok ? 'won' : 'lost', text: s.endReason });
  }
}

export interface ScoreBreakdown {
  uptime: number;
  mttr: number;
  diagnostic: number;
  resource: number;
  prevented: number;
  combos: number;
  bestCombo: number;
  perfect: boolean;
  parts: { label: string; points: number }[];
  base: number;
  multiplier: number;
  total: number;
  stars: number;
}

export function computeScore(s: Sim, multiplier = 1): ScoreBreakdown {
  const sc = s.score;
  const uptime = sc.demandWeighted > 0 ? sc.servedWeighted / sc.demandWeighted : 1;
  const mttr = sc.mttrCount ? sc.mttrSum / sc.mttrCount : 0;
  const decisive = sc.rootActions + sc.symptomActions;
  const diagnostic = decisive > 0 ? sc.rootActions / decisive : 1;
  const startBudget = Math.max(1, s.def.budget * s.params.budgetMult);
  const resource = clamp01(1 - sc.budgetSpent / startBudget) * 0.6 + clamp01(1 - sc.dispatches / Math.max(4, s.history.length + 4)) * 0.4;
  const perfect = s.status === 'won' && sc.outageSeconds < 1 && sc.failures === 0;
  const parts = [
    { label: 'Service uptime', points: Math.round(uptime * uptime * 10000) },
    { label: 'Fast recovery', points: Math.round(Math.max(0, 25 - mttr) * 40) },
    { label: 'Diagnostic accuracy', points: Math.round(diagnostic * 2000) },
    { label: 'Resource efficiency', points: Math.round(resource * 1200) },
    { label: 'Failures prevented', points: sc.prevented * 150 },
    { label: 'Chain repairs', points: sc.comboPoints },
    { label: 'Perfect recovery', points: perfect ? 2500 : 0 },
    { label: 'Priority breaches', points: -Math.round(sc.priorityBreachTime * 30) },
  ];
  let base = 0;
  for (const p of parts) base += p.points;
  base = Math.max(0, base);
  const total = Math.round(base * multiplier);
  let stars = 0;
  if (s.status === 'won') {
    stars = 1;
    const par = s.def.par;
    if (par !== undefined && par > 0) {
      // relative to what the reference controller managed on this level
      const goal = s.def.objectives.find((o) => o.kind === 'uptime');
      const floor = goal && goal.kind === 'uptime' ? Math.min(goal.target, par) : par - 0.1;
      if (uptime >= floor + (par - floor) * 0.5) stars = 2;
      if (uptime >= par - 0.005 && diagnostic >= 0.7) stars = 3;
    } else {
      if (uptime >= 0.9) stars = 2;
      if (uptime >= 0.96 && diagnostic >= 0.7) stars = 3;
    }
  }
  return { uptime, mttr, diagnostic, resource, prevented: sc.prevented, combos: sc.combos, bestCombo: sc.bestCombo, perfect, parts, base, multiplier, total, stars };
}
