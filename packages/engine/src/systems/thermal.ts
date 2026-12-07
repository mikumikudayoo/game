/**
 * Heat. Hosts turn load into heat; chillers piped to them remove it.
 *   dT/dt = (generated - removed - passive * (T - ambient)) / mass
 * Above 0.8 a host throttles its CPU, at 1.0 it shuts down to protect itself
 * and takes wear. Only active when the 'cooling' mechanic is enabled.
 */
import type { Sim } from '../sim.ts';
import { clamp01 } from '../math.ts';
import { NF, Reason } from '../types.ts';

export const THROTTLE_T = 0.8;
export const SHUTDOWN_T = 1.0;

export function thermalFactor(temp: number): number {
  if (temp <= THROTTLE_T) return 1;
  return Math.max(0.25, 1 - (temp - THROTTLE_T) * 3.5);
}

export function thermalSystem(s: Sim): void {
  if (!s.has('cooling')) return;
  const dt = s.dt;
  const nodes = s.nodes;
  // cooling capacity of each chiller
  for (let i = 0; i < nodes.length; i++) {
    const t = s.types[i]!;
    const n = nodes[i]!;
    if (t.heat) {
      n.coolNeed = t.heat.gen * (0.3 + 0.7 * clamp01(n.load)) * (n.alive ? 1 : 0.1);
      n.coolGot = 0;
    }
  }
  for (let i = 0; i < nodes.length; i++) {
    const t = s.types[i]!;
    if (!t.cooling) continue;
    const n = nodes[i]!;
    let cap = 0;
    if (n.alive && n.pwr > 0.85) {
      cap = t.cooling.cap * n.scale * s.params.coolMult * (n.hp < 0.6 ? 0.4 + n.hp : 1);
      const hw = s.eventActive('heatwave', n.reg);
      if (hw) cap *= 1 - 0.35 * hw.power;
    }
    let need = 0;
    const served: number[] = [];
    for (const j of s.adj.coolant[i]!) {
      const l = s.links[j]!;
      l.alive = l.closed && l.hp > 0.05 && !(l.faults & 1);
      if (!l.alive) continue;
      const v = l.a === i ? l.b : l.a;
      if (!s.types[v]!.heat) continue;
      need += nodes[v]!.coolNeed;
      served.push(v);
    }
    const frac = need > 0 ? Math.min(1, cap / need) : 1;
    let used = 0;
    for (const v of served) {
      const add = nodes[v]!.coolNeed * frac;
      nodes[v]!.coolGot += add;
      used += add;
    }
    n.load = cap > 0 ? used / cap : 0;
    for (const j of s.adj.coolant[i]!) {
      const l = s.links[j]!;
      l.util = l.alive ? n.load : 0;
    }
  }
  for (let i = 0; i < nodes.length; i++) {
    const t = s.types[i]!;
    if (!t.heat) continue;
    const n = nodes[i]!;
    const hw = s.eventActive('heatwave', n.reg);
    const ambient = 0.3 + (hw ? 0.15 * hw.power : 0);
    const gen = n.coolNeed;
    const removed = Math.min(gen, n.coolGot);
    const passive = t.heat.passive * (n.temp - ambient);
    n.temp += ((gen - removed - passive) * dt) / (t.heat.mass * 3);
    if (n.temp < ambient) n.temp = ambient;
    if (n.temp >= SHUTDOWN_T && !(n.faults & NF.THERMAL)) {
      n.faults |= NF.THERMAL;
      n.wear += 0.15;
      n.hp = Math.max(0.3, n.hp - 0.1);
      n.blame = n.coolGot < n.coolNeed * 0.7 ? coolingBlame(s, i) : i;
      n.reason = n.coolGot < n.coolNeed * 0.7 ? Reason.NoCooling : Reason.Overheat;
      s.emit({ type: 'trip', ref: i, text: `${n.name} thermal shutdown` });
    }
    // a shut-down host cools off and restarts on its own once cool
    if (n.faults & NF.THERMAL && n.temp < 0.55) {
      n.faults &= ~NF.THERMAL;
      n.boot = s.types[i]!.rebootTime;
    }
  }
}

/** The chiller responsible for a host's cooling, or the host itself if it has none. */
export function coolingBlame(s: Sim, i: number): number {
  for (const j of s.adj.coolant[i]!) {
    const l = s.links[j]!;
    const v = l.a === i ? l.b : l.a;
    if (!l.alive) return (1 << 20) + j;
    const n = s.nodes[v]!;
    if (!n.alive || n.pwr < 0.85) return v;
    if (n.load >= 0.99) return v;
  }
  return i;
}
