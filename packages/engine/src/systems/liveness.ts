/**
 * Decides which nodes and data links are up this tick, drains UPS batteries,
 * and records each node's own impairment (the start of its blame chain).
 */
import type { Sim } from '../sim.ts';
import { LF, LINK_BASE, NF, NONE, Reason } from '../types.ts';
import { GEN_ON } from './power.ts';

export function livenessSystem(s: Sim): void {
  const dt = s.dt;
  const nodes = s.nodes;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    const t = s.types[i]!;
    if (n.boot > 0) n.boot -= dt;
    const was = n.alive;
    let alive = n.on && n.hp > 0.05 && !(n.faults & (NF.HW | NF.TRIPPED | NF.THERMAL)) && n.boot <= 0;
    let powerFail = false;
    if (t.consumes) alive = true;
    else if (t.power) {
      if (n.pwr < 0.85) {
        if (n.ups > 0 && n.on) n.ups -= dt;
        else {
          alive = false;
          powerFail = true;
        }
      } else {
        const max = s.params.noBackup ? 0 : (t.power.ups ?? 0);
        if (n.ups < max) n.ups = Math.min(max, n.ups + dt * 0.25);
      }
    }
    if (t.gen) alive = alive && (t.gen.kind === 'battery' || t.gen.kind === 'solar' || t.gen.kind === 'wind' || n.gState === GEN_ON || n.gState === 1);
    n.alive = alive;
    if (was !== alive) {
      s.routing.dirty = true;
      n.since = 0;
    } else n.since += dt;

    // node's own impairment
    if (t.consumes) continue;
    if (!n.on) {
      n.blame = i;
      n.reason = Reason.SwitchedOff;
    } else if (n.hp <= 0.05 || n.faults & NF.HW) {
      n.blame = i;
      n.reason = Reason.HwFailure;
    } else if (n.faults & NF.TRIPPED) {
      n.blame = i;
      n.reason = Reason.Tripped;
    } else if (n.faults & NF.THERMAL) {
      // keep the blame chosen when it shut down (chiller or itself)
      if (n.reason !== Reason.NoCooling && n.reason !== Reason.Overheat) {
        n.blame = i;
        n.reason = Reason.Overheat;
      }
    } else if (n.boot > 0) {
      n.blame = i;
      n.reason = Reason.Rebooting;
    } else if (powerFail) {
      // blame was set by the power system
      if (n.reason !== Reason.NoPower && n.reason !== Reason.PowerDeficit && n.reason !== Reason.Brownout && n.reason !== Reason.LinkDown && n.reason !== Reason.BreakerOpen) {
        n.reason = Reason.NoPower;
      }
    } else if (t.gen && n.faults & NF.NOFUEL) {
      n.blame = i;
      n.reason = Reason.NoFuel;
    } else if (t.gen && !alive) {
      if (n.gState === 1) {
        n.blame = i;
        n.reason = Reason.Starting;
      } else if (n.reason !== Reason.NoPower) {
        n.blame = i;
        n.reason = Reason.SwitchedOff;
      }
    } else if (t.power && n.pwr < 0.85 && n.ups > 0) {
      // running on UPS: keep the power blame, the services system may override
    } else {
      n.blame = NONE;
      n.reason = Reason.None;
    }
  }

  // data links
  for (let j = 0; j < s.links.length; j++) {
    const k = s.kinds[j]!;
    if (k.medium !== 'data') continue;
    const l = s.links[j]!;
    const a = nodes[l.a]!;
    const b = nodes[l.b]!;
    // weather fade
    let fade = 0;
    if (k.weather) {
      const storm = s.eventActive('storm', a.reg) ?? s.eventActive('storm', b.reg);
      if (storm) fade = k.weather * storm.power * s.params.weatherMult * 0.8;
      if (l.virt === 2) {
        const flare = s.eventActive('flare', -1);
        if (flare) fade = Math.max(fade, 0.5 + 0.5 * flare.power);
      }
    }
    l.fade = Math.min(1, fade);
    const physOk = l.closed && l.hp > 0.05 && !(l.faults & (LF.CUT | LF.TRIPPED));
    const was = l.alive;
    l.alive = physOk && a.alive && b.alive && l.fade < 0.95;
    if (was !== l.alive) s.routing.dirty = true;
    if (!physOk) {
      l.blame = LINK_BASE + j;
      l.reason = !l.closed ? Reason.BreakerOpen : Reason.LinkDown;
    } else if (!a.alive || !b.alive) {
      const dead = !a.alive && !s.types[l.a]!.consumes ? l.a : l.b;
      l.blame = dead;
      l.reason = Reason.LinkDown;
    } else if (l.fade >= 0.5) {
      l.blame = LINK_BASE + j;
      l.reason = Reason.Fade;
    } else if (l.util > 1.05) {
      l.blame = LINK_BASE + j;
      l.reason = Reason.Congestion;
    } else {
      l.blame = NONE;
      l.reason = Reason.None;
    }
  }
}
