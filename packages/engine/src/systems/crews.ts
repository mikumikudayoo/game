/**
 * Repair crews: the scarce physical resource. They drive in straight lines,
 * slower through storms, and every job takes time on site.
 */
import type { Sim } from '../sim.ts';
import { dist } from '../math.ts';
import { CrewMode, LF, LINK_BASE, NF, NONE, type Ref } from '../types.ts';
import { GEN_OFF, GEN_ON, GEN_STARTING } from './power.ts';
import { recomputeNominal } from './routing.ts';

export function jobDuration(s: Sim, target: Ref, task: string): number {
  const P = s.params;
  const permit = P.permitDelay;
  if (task === 'refuel') return 4 + permit;
  if (task === 'ceremony') return 12 + permit;
  if (task.startsWith('switch')) return 2;
  if (task === 'start') return 2;
  if (task === 'reset') return 3;
  if (task === 'reboot') return 3;
  if (task.startsWith('build')) {
    const [, a, b] = task.split('|');
    const A = s.nodes[Number(a)]!;
    const B = s.nodes[Number(b)]!;
    return 3 + dist(A.x, A.y, B.x, B.y) / 90 + permit;
  }
  if (target >= LINK_BASE) {
    const l = s.links[target - LINK_BASE]!;
    return (3 + (l.len / 120) * (1 - l.hp)) * P.repairMult + permit;
  }
  const n = s.nodes[target]!;
  const t = s.types[target]!;
  const damage = Math.max(1 - n.hp, n.faults & (NF.TRIPPED | NF.THERMAL) ? 0.3 : 0);
  return (t.repairTime * damage + 2) * P.repairMult + permit;
}

export function crewSystem(s: Sim): void {
  const dt = s.dt;
  for (const c of s.crews) {
    if (c.mode === CrewMode.Travel) {
      const p = s.refPos(c.target);
      const d = dist(c.x, c.y, p.x, p.y);
      let speed = s.params.crewSpeed;
      for (const e of s.activeEvents) {
        if (e.kind !== 'storm' && e.kind !== 'quake') continue;
        const reg = s.def.regions.find((r) => r.id === e.region);
        if (reg && c.x >= reg.x && c.x <= reg.x + reg.w && c.y >= reg.y && c.y <= reg.y + reg.h) speed *= 0.6;
      }
      const step = speed * dt;
      if (d <= step + 4) {
        c.x = p.x + 10;
        c.y = p.y + 10;
        c.mode = CrewMode.Work;
        c.progress = 0;
        c.need = jobDuration(s, c.target, c.task);
        s.emit({ type: 'crewArrived', ref: c.target, n: c.i });
      } else {
        c.x += ((p.x - c.x) / d) * step;
        c.y += ((p.y - c.y) / d) * step;
      }
    } else if (c.mode === CrewMode.Work) {
      c.progress += dt;
      if (c.progress >= c.need) {
        complete(s, c.target, c.task, c.owner);
        if (c.target >= LINK_BASE) s.links[c.target - LINK_BASE]!.crew = -1;
        else s.nodes[c.target]!.crew = -1;
        s.claims.delete(c.target);
        c.mode = CrewMode.Idle;
        c.target = NONE;
        c.task = '';
      }
    }
  }
}

function complete(s: Sim, target: Ref, task: string, player: number): void {
  if (task.startsWith('build')) {
    const [, a, b, kind] = task.split('|');
    const A = s.nodes[Number(a)]!;
    const B = s.nodes[Number(b)]!;
    s.addLink(A.id, B.id, kind!, undefined, `built-${s.links.length}`, '', false, 1, 0);
    recomputeNominal(s);
    s.computePowerParents();
    s.routing.dirty = true;
    s.emit({ type: 'repaired', ref: LINK_BASE + s.links.length - 1, text: `new ${kind} line ${A.name}–${B.name}`, player });
    return;
  }
  if (target >= LINK_BASE) {
    const j = target - LINK_BASE;
    const l = s.links[j]!;
    if (task.startsWith('switch')) {
      l.closed = task === 'switch:close';
      if (l.closed) l.faults &= ~LF.TRIPPED;
    } else {
      l.hp = 1;
      l.faults &= ~(LF.CUT | LF.TRIPPED);
      l.heat = 0;
    }
    s.routing.dirty = true;
    s.emit({ type: 'repaired', ref: target, text: `${s.refName(target)} restored`, player });
    return;
  }
  const n = s.nodes[target]!;
  const t = s.types[target]!;
  switch (task) {
    case 'refuel':
      if (t.gen?.fuel) n.fuel = t.gen.fuel * n.scale;
      n.faults &= ~NF.NOFUEL;
      s.emit({ type: 'repaired', ref: target, text: `${n.name} refuelled`, player });
      return;
    case 'ceremony':
      for (let i = 0; i < s.nodes.length; i++) {
        if (s.types[i]!.issuer === 'intermediate') {
          s.nodes[i]!.certExp = s.time + s.params.certLifetime * 3;
          s.nodes[i]!.revoked = false;
        }
      }
      s.emit({ type: 'repaired', ref: target, text: 'key ceremony complete: issuing CAs re-signed', player });
      return;
    case 'start':
      if (t.gen && n.gState !== GEN_ON && n.gState !== GEN_STARTING) {
        n.faults &= ~NF.TRIPPED;
        n.gState = GEN_STARTING;
        n.gTimer = t.gen.startTime;
      }
      return;
    case 'reset':
      n.faults &= ~NF.TRIPPED;
      n.temp = 0.35;
      s.emit({ type: 'repaired', ref: target, text: `${n.name} reset`, player });
      return;
    case 'reboot':
      n.boot = t.rebootTime;
      return;
    default:
      if (n.faults & NF.DESTROYED) return;
      n.hp = 1;
      n.faults &= ~(NF.HW | NF.TRIPPED | NF.THERMAL);
      n.wear = Math.min(n.wear, 0.12);
      n.temp = Math.min(n.temp, 0.5);
      if (t.gen && t.gen.kind !== 'battery' && t.gen.kind !== 'solar' && t.gen.kind !== 'wind' && t.gen.kind !== 'genset') {
        if (n.gState !== GEN_ON) n.gState = GEN_OFF;
      } else if (t.gen) n.gState = t.gen.kind === 'genset' ? GEN_OFF : GEN_ON;
      if (t.rebootTime > 0) n.boot = Math.min(2, t.rebootTime);
      s.routing.dirty = true;
      s.emit({ type: 'repaired', ref: target, text: `${n.name} repaired`, player });
  }
}
