/**
 * Player actions. Every action is validated against the current state by the
 * same code on client and server, then applied at a tick boundary.
 *
 * Two kinds of fixes:
 *  - physical work (repairs, refuelling, manual switching) needs a crew on site;
 *  - remote commands (reboot, breaker, restart, renew...) are instant to issue
 *    but need a management path: SCADA for grid equipment, telemetry for the rest.
 */
import type { Sim } from './sim.ts';
import { dist } from './math.ts';
import { CrewMode, LF, LINK_BASE, NF, NONE, type Ref, UnitRun } from './types.ts';
import { GEN_OFF, GEN_ON, GEN_STARTING, GEN_TRIPPED } from './systems/power.ts';
import { restartUnit } from './systems/services.ts';
import { reachable, growRouting } from './systems/routing.ts';
import { hasSymptom, isActiveRoot } from './systems/incidents.ts';
import { fireEvent } from './systems/hazards.ts';
import type { EventDef } from './types.ts';

/**
 * Sandbox-only disruptions the player can cause on purpose. Indices, not ids,
 * so they travel over the wire like every other action.
 */
export type ChaosEvent =
  | { kind: 'cut'; link: number }
  | { kind: 'damage'; node: number; amount: number }
  | { kind: 'trip'; node: number }
  | { kind: 'leak'; node: number; rate: number }
  | { kind: 'corrupt'; node: number; amount: number }
  | { kind: 'revoke'; node: number }
  | { kind: 'storm' | 'heatwave'; region: number; dur: number; power: number }
  | { kind: 'surge'; region: number; dur: number; mult: number }
  | { kind: 'gpsLoss'; dur: number };

export type Action =
  | { t: 'dispatch'; target: Ref; crew?: number; task?: string; p?: number }
  | { t: 'recall'; crew: number; p?: number }
  | { t: 'reboot'; node: number; p?: number }
  | { t: 'power'; node: number; on: boolean; p?: number }
  | { t: 'breaker'; link: number; closed: boolean; p?: number }
  | { t: 'priority'; node: number; level: number; p?: number }
  | { t: 'start'; node: number; p?: number }
  | { t: 'reset'; node: number; p?: number }
  | { t: 'policy'; unit: number; policy: 0 | 1; p?: number }
  | { t: 'throttle'; unit: number; admit: number; p?: number }
  | { t: 'restart'; unit: number; p?: number }
  | { t: 'kill'; unit: number; p?: number }
  | { t: 'migrate'; unit: number; to: number; p?: number }
  | { t: 'spawn'; node: number; svc: string; p?: number }
  | { t: 'stop'; unit: number; p?: number }
  | { t: 'renew'; node: number; p?: number }
  | { t: 'rotate'; unit: number; p?: number }
  | { t: 'promote'; unit: number; p?: number }
  | { t: 'scrub'; node: number; p?: number }
  | { t: 'build'; a: number; b: number; kind: string; p?: number }
  | { t: 'share'; unit: number; share: number; p?: number }
  | { t: 'chaos'; ev: ChaosEvent; p?: number };

export type ActionType = Action['t'];

export const SPAWN_COST = 40;
export const RENEW_COST = 5;

/** Actions that remove capacity or undo someone's work: guarded by claims. */
const DISRUPTIVE = new Set<ActionType>(['reboot', 'power', 'breaker', 'kill', 'stop', 'migrate', 'restart', 'recall']);

function nodeOk(s: Sim, i: number): boolean {
  return Number.isInteger(i) && i >= 0 && i < s.nodes.length;
}
function unitOk(s: Sim, u: number): boolean {
  return Number.isInteger(u) && u >= 0 && u < s.units.length;
}
function linkOk(s: Sim, j: number): boolean {
  return Number.isInteger(j) && j >= 0 && j < s.links.length;
}

/** Can a remote command reach this node? */
export function remoteReason(s: Sim, i: number): string | null {
  const t = s.types[i]!;
  const n = s.nodes[i]!;
  if (s.has('scada') && t.scada && n.scadaQ < 0.5) return 'no SCADA control: send a crew';
  if (s.has('monitoring') && t.physical && !t.noc && n.telem > 2 && !t.gen && !t.hub) return 'unreachable from the NOC: send a crew';
  return null;
}

export function linkBuildCost(s: Sim, a: number, b: number, kind: string): number {
  const k = s.reg.link(kind);
  const A = s.nodes[a]!;
  const B = s.nodes[b]!;
  return Math.round(((k.buildCost ?? 50) * dist(A.x, A.y, B.x, B.y)) / 100);
}

export function targetOf(s: Sim, a: Action): Ref {
  switch (a.t) {
    case 'dispatch':
      return a.target;
    case 'breaker':
      return LINK_BASE + a.link;
    case 'policy':
    case 'throttle':
    case 'restart':
    case 'kill':
    case 'migrate':
    case 'stop':
    case 'rotate':
    case 'promote':
    case 'share':
      return unitOk(s, a.unit) ? s.units[a.unit]!.node : NONE;
    case 'recall':
    case 'chaos':
      return NONE;
    case 'build':
      return a.a;
    case 'spawn':
    case 'reboot':
    case 'power':
    case 'priority':
    case 'start':
    case 'reset':
    case 'renew':
    case 'scrub':
      return a.node;
  }
}

export function validateAction(s: Sim, a: Action): string | null {
  if (s.status !== 'running') return 'game over';
  const p = a.p ?? 0;
  const target = targetOf(s, a);
  if (DISRUPTIVE.has(a.t) && target !== NONE) {
    const c = s.claims.get(target);
    if (c && c.p !== p && c.until > s.tick) return 'a teammate is working on this';
  }
  switch (a.t) {
    case 'dispatch': {
      const isLink = a.target >= LINK_BASE;
      if (isLink ? !linkOk(s, a.target - LINK_BASE) : !nodeOk(s, a.target)) return 'bad target';
      const task = a.task ?? 'repair';
      if (isLink ? !['repair', 'switch:open', 'switch:close'].includes(task)
                 : !['repair', 'refuel', 'ceremony', 'start', 'reset', 'reboot'].includes(task)) return 'unknown crew task';
      let crew = a.crew;
      if (crew !== undefined && (!Number.isInteger(crew) || crew < 0 || crew >= s.crews.length)) return 'bad crew';
      if (crew === undefined) {
        crew = nearestFreeCrew(s, a.target);
        if (crew < 0) return 'no free crew';
      }
      const c = s.crews[crew]!;
      if (c.mode !== CrewMode.Idle && c.owner !== p) return 'a teammate is using this crew';
      if (isLink) {
        const l = s.links[a.target - LINK_BASE]!;
        if (l.virt !== 0) return 'radio links cannot be repaired';
        if (l.crew >= 0 && l.crew !== crew) return 'a crew is already on it';
        if (task === 'repair' && l.hp >= 1 && !(l.faults & (LF.CUT | LF.TRIPPED))) return 'nothing to repair';
        if (task.startsWith('switch')) {
          const kind = s.reg.link(l.k);
          if (!kind.physical || (kind.medium !== 'power' && !s.has('routing'))) return 'cannot switch';
          if (l.faults & LF.CUT) return 'line is cut: repair it';
        }
        return null;
      }
      const n = s.nodes[a.target]!;
      const t = s.types[a.target]!;
      if (n.crew >= 0 && n.crew !== crew) return 'a crew is already on it';
      if (task === 'repair') {
        if (!t.physical) return 'nothing to repair here';
        if (n.faults & NF.DESTROYED) return 'destroyed beyond repair';
        if (n.hp >= 1 && !(n.faults & (NF.HW | NF.TRIPPED | NF.THERMAL))) return 'nothing to repair';
      }
      if (task === 'reboot' && !t.rebootTime) return 'cannot reboot';
      if (task === 'reset' && !(n.faults & NF.TRIPPED)) return 'not tripped';
      if (task === 'refuel' && !t.gen?.fuel) return 'no fuel tank';
      if (task === 'ceremony' && t.issuer !== 'root') return 'ceremonies happen at the root CA';
      if (task === 'start' && !t.gen) return 'not a generator';
      return null;
    }
    case 'recall':
      if (!Number.isInteger(a.crew) || a.crew < 0 || a.crew >= s.crews.length) return 'bad crew';
      if (s.crews[a.crew]!.mode !== CrewMode.Idle && s.crews[a.crew]!.owner !== p) return 'a teammate is using this crew';
      return null;
    case 'reboot': {
      if (!nodeOk(s, a.node)) return 'bad node';
      const t = s.types[a.node]!;
      if (!t.rebootTime) return 'cannot reboot';
      const n = s.nodes[a.node]!;
      if (n.boot > 0) return 'already rebooting';
      if (!n.on) return 'switched off';
      return remoteReason(s, a.node);
    }
    case 'power': {
      if (typeof a.on !== 'boolean') return 'bad switch';
      if (!nodeOk(s, a.node)) return 'bad node';
      if (!s.types[a.node]!.physical) return 'cannot switch';
      return remoteReason(s, a.node);
    }
    case 'breaker': {
      if (typeof a.closed !== 'boolean') return 'bad switch';
      if (!linkOk(s, a.link)) return 'bad link';
      const l = s.links[a.link]!;
      const k = s.kinds[a.link]!;
      if (l.virt !== 0 || !k.physical || (k.medium !== 'power' && !s.has('routing'))) return 'not switchable';
      if (k.medium === 'power' && s.has('scada')) {
        const ra = s.types[l.a]!.scada ? s.nodes[l.a]!.scadaQ >= 0.5 : false;
        const rb = s.types[l.b]!.scada ? s.nodes[l.b]!.scadaQ >= 0.5 : false;
        if (!ra && !rb) return 'no SCADA control: send a crew';
      }
      if (l.faults & LF.CUT) return 'line is cut: repair it';
      return null;
    }
    case 'priority':
      if (!nodeOk(s, a.node) || !s.types[a.node]!.consumes) return 'not a consumer';
      if (![0, 1, 2].includes(a.level)) return 'bad level';
      if (!s.has(a.level === 2 ? 'priority' : 'shedding')) return 'load priority is not available yet';
      return null;
    case 'start': {
      if (!nodeOk(s, a.node)) return 'bad node';
      const t = s.types[a.node]!;
      const n = s.nodes[a.node]!;
      if (!t.gen) return 'not a generator';
      if (n.hp <= 0.05 || n.faults & NF.HW) return 'damaged: repair first';
      if (n.gState === GEN_ON || n.gState === GEN_STARTING) return 'already running';
      if (t.gen.kind === 'genset' && n.fuel <= 0) return 'no fuel';
      return remoteReason(s, a.node);
    }
    case 'reset': {
      if (!nodeOk(s, a.node)) return 'bad node';
      const n = s.nodes[a.node]!;
      if (!(n.faults & NF.TRIPPED)) return 'not tripped';
      if (n.faults & NF.HW) return 'damaged: repair first';
      return remoteReason(s, a.node);
    }
    case 'policy':
    case 'throttle':
    case 'share': {
      if (!unitOk(s, a.unit)) return 'bad unit';
      if (a.t === 'share') {
        if (!s.has('compute')) return 'CPU scheduling is not available yet';
      } else if (!s.has('queues') || s.reg.service(s.units[a.unit]!.svc).kind !== 'request') return 'no request queue controls here';
      if (a.t === 'throttle' && !finite(a.admit, Number.MIN_VALUE, 1)) return 'bad level';
      if (a.t === 'share' && !finite(a.share, 0.25, 4)) return 'bad share';
      if (a.t === 'policy' && a.policy !== 0 && a.policy !== 1) return 'bad policy';
      return remoteReason(s, s.units[a.unit]!.node);
    }
    case 'restart':
    case 'kill':
    case 'stop':
    case 'rotate': {
      if (!unitOk(s, a.unit)) return 'bad unit';
      const u = s.units[a.unit]!;
      if (!s.nodes[u.node]!.alive) return 'host is down';
      if (a.t === 'kill' && !u.deadlock) return 'no deadlock';
      if (a.t === 'rotate') {
        if (!s.has('keys')) return 'key rotation is not available yet';
        if (!s.reg.service(u.svc).secure) return 'no keys to rotate';
        if (u.rotating > 0) return 'already rotating';
      }
      if (a.t === 'stop' && u.state === UnitRun.Stopped) return 'already stopped';
      return remoteReason(s, u.node);
    }
    case 'promote': {
      if (!unitOk(s, a.unit)) return 'bad unit';
      const u = s.units[a.unit]!;
      if (!u.cluster) return 'not clustered';
      if (u.role === 1) return 'already leader';
      return 'leaders are elected: restore a majority instead';
    }
    case 'migrate': {
      if (!s.has('virtualization')) return 'migration is not available yet';
      if (!unitOk(s, a.unit) || !nodeOk(s, a.to)) return 'bad target';
      const u = s.units[a.unit]!;
      if (!u.hosted) return 'built into the hardware';
      if (u.state === UnitRun.Migrating) return 'already migrating';
      if (a.to === u.node) return 'already there';
      const t = s.types[a.to]!;
      const n = s.nodes[a.to]!;
      if (!t.compute) return 'not a host';
      if (!n.alive) return 'destination is down';
      if (n.units.length + countIncoming(s, a.to) >= t.compute.slots) return 'destination is full';
      if (n.units.some((x) => s.units[x]!.svc === u.svc)) return 'destination already runs this';
      return remoteReason(s, a.to);
    }
    case 'spawn': {
      if (!s.has('virtualization')) return 'new instances are not available yet';
      if (!nodeOk(s, a.node)) return 'bad node';
      const t = s.types[a.node]!;
      const n = s.nodes[a.node]!;
      if (!t.compute) return 'not a host';
      if (!n.alive) return 'host is down';
      if (!s.svcPresent.has(a.svc)) return 'unknown service here';
      if (n.units.length + countIncoming(s, a.node) >= t.compute.slots) return 'host is full';
      if (n.units.some((x) => s.units[x]!.svc === a.svc)) return 'already runs this';
      if (s.budget < SPAWN_COST) return 'not enough budget';
      return remoteReason(s, a.node);
    }
    case 'renew': {
      if (!nodeOk(s, a.node)) return 'bad node';
      if (!s.has('certs')) return 'no certificates';
      const n = s.nodes[a.node]!;
      if (n.renew > 0) return 'already renewing';
      if (!n.alive) return 'node is down';
      if (s.types[a.node]!.issuer === 'intermediate') return 'issuing CAs are re-signed at the root CA';
      const iss = issuerFor(s, a.node);
      if (iss < 0) return 'no issuing CA available';
      if (s.budget < RENEW_COST) return 'not enough budget';
      return remoteReason(s, a.node);
    }
    case 'scrub': {
      if (!nodeOk(s, a.node)) return 'bad node';
      const n = s.nodes[a.node]!;
      if (!s.types[a.node]!.builtin?.some((b) => b.svc === 'storage')) return 'not storage';
      if (!s.has('integrity')) return 'storage maintenance is not available yet';
      if (n.scrub > 0) return 'already scrubbing';
      if (!n.alive) return 'node is down';
      return remoteReason(s, a.node);
    }
    case 'build': {
      if (!nodeOk(s, a.a) || !nodeOk(s, a.b) || a.a === a.b) return 'bad endpoints';
      const k = s.reg.links.get(a.kind);
      if (!k || !k.physical || !k.buildCost) return 'cannot build that';
      if (!s.has(k.mechanic)) return 'not available yet';
      const A = s.nodes[a.a]!;
      const B = s.nodes[a.b]!;
      if (dist(A.x, A.y, B.x, B.y) > (k.maxLen ?? 1000)) return 'too far';
      const cost = linkBuildCost(s, a.a, a.b, a.kind);
      if (s.budget < cost) return 'not enough budget';
      if (nearestFreeCrew(s, a.a) < 0) return 'no free crew';
      return null;
    }
    case 'chaos':
      return validateChaos(s, a.ev);
  }
  return 'unknown action';
}

const finite = (x: unknown, lo: number, hi: number): boolean => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;

function validateChaos(s: Sim, e: ChaosEvent): string | null {
  if (!s.params.sandbox) return 'only in the sandbox';
  if (!e || typeof e !== 'object') return 'bad event';
  switch (e.kind) {
    case 'cut':
      if (!linkOk(s, e.link)) return 'bad link';
      if (s.links[e.link]!.virt !== 0) return 'not a physical line';
      return s.links[e.link]!.hp <= 0.05 ? 'already cut' : null;
    case 'damage':
      if (!nodeOk(s, e.node) || !s.types[e.node]!.physical) return 'bad node';
      return finite(e.amount, 0.05, 1) ? null : 'bad amount';
    case 'trip':
    case 'revoke':
      return nodeOk(s, e.node) ? null : 'bad node';
    case 'leak':
      if (!nodeOk(s, e.node) || !s.types[e.node]!.compute) return 'not a server';
      return finite(e.rate, 0.001, 0.05) ? null : 'bad rate';
    case 'corrupt':
      if (!nodeOk(s, e.node)) return 'bad node';
      return finite(e.amount, 0.05, 1) ? null : 'bad amount';
    case 'storm':
    case 'heatwave':
      if (!s.def.regions.some((r) => r.id === e.region)) return 'bad region';
      return finite(e.dur, 5, 300) && finite(e.power, 0.1, 1.5) ? null : 'bad strength';
    case 'surge':
      if (e.region !== -1 && !s.def.regions.some((r) => r.id === e.region)) return 'bad region';
      return finite(e.dur, 5, 300) && finite(e.mult, 1, 4) ? null : 'bad strength';
    case 'gpsLoss':
      return finite(e.dur, 5, 300) ? null : 'bad duration';
    default:
      return 'unknown event';
  }
}

/** Turn a validated chaos action into the scheduled-event form the hazard system fires. */
function chaosToEvent(s: Sim, e: ChaosEvent): EventDef {
  const t = s.time;
  switch (e.kind) {
    case 'cut':
      return { t, kind: 'cut', link: s.links[e.link]!.id };
    case 'damage':
      return { t, kind: 'damage', node: s.nodes[e.node]!.id, amount: e.amount };
    case 'trip':
      return { t, kind: 'trip', node: s.nodes[e.node]!.id };
    case 'revoke':
      return { t, kind: 'revoke', node: s.nodes[e.node]!.id };
    case 'leak':
      return { t, kind: 'leak', node: s.nodes[e.node]!.id, rate: e.rate };
    case 'corrupt':
      return { t, kind: 'corrupt', node: s.nodes[e.node]!.id, amount: e.amount };
    case 'storm':
    case 'heatwave':
      return { t, kind: e.kind, region: e.region, dur: e.dur, power: e.power };
    case 'surge':
      return { t, kind: 'surge', region: e.region, dur: e.dur, mult: e.mult };
    case 'gpsLoss':
      return { t, kind: 'gpsLoss', dur: e.dur };
  }
}

function countIncoming(s: Sim, node: number): number {
  let c = 0;
  for (const u of s.units) if (u.migrateTo === node) c++;
  return c;
}

/** An issuing CA this node can reach with a valid certificate of its own. */
export function issuerFor(s: Sim, node: number): number {
  const cur = s.nodes[node]!.issuer;
  const candidates: number[] = [];
  if (cur >= 0) candidates.push(cur);
  for (let i = 0; i < s.nodes.length; i++) if (s.types[i]!.issuer === 'intermediate' && i !== cur) candidates.push(i);
  for (const c of candidates) {
    const n = s.nodes[c]!;
    if (n.alive && !n.revoked && n.certExp > s.time && reachable(s, node, c)) return c;
  }
  return -1;
}

export function nearestFreeCrew(s: Sim, target: Ref): number {
  const p = s.refPos(target);
  let best = -1;
  let bd = Infinity;
  for (const c of s.crews) {
    if (c.mode !== CrewMode.Idle) continue;
    const d = dist(c.x, c.y, p.x, p.y);
    if (d < bd) {
      bd = d;
      best = c.i;
    }
  }
  return best;
}

const MITIGATIONS = new Set<ActionType>(['priority', 'throttle', 'policy', 'breaker', 'share', 'power', 'recall', 'build', 'spawn', 'migrate']);

function credit(s: Sim, a: Action, target: Ref): void {
  s.score.actions++;
  if (target === NONE) return;
  s.touched.set(target, s.tick);
  if (MITIGATIONS.has(a.t)) return;
  if (isActiveRoot(s, target)) {
    s.score.rootActions++;
    s.fixes.push({ ref: target, tick: s.tick, n: 0, player: a.p ?? 0 });
  } else if (hasSymptom(s, target)) {
    s.score.symptomActions++;
  }
}

export function applyAction(s: Sim, a: Action): void {
  const p = a.p ?? 0;
  const target = targetOf(s, a);
  credit(s, a, target);
  if (target !== NONE && a.t !== 'dispatch') s.claims.set(target, { p, until: s.tick + 5 * s.params.tickRate });
  switch (a.t) {
    case 'dispatch': {
      const crew = a.crew ?? nearestFreeCrew(s, a.target);
      const c = s.crews[crew]!;
      // free the crew's previous job
      if (c.target !== NONE) {
        if (c.target >= LINK_BASE) s.links[c.target - LINK_BASE]!.crew = -1;
        else s.nodes[c.target]!.crew = -1;
      }
      c.mode = CrewMode.Travel;
      c.target = a.target;
      c.task = a.task ?? 'repair';
      c.progress = 0;
      c.owner = p;
      if (a.target >= LINK_BASE) s.links[a.target - LINK_BASE]!.crew = crew;
      else s.nodes[a.target]!.crew = crew;
      s.claims.set(a.target, { p, until: s.tick + 600 * s.params.tickRate });
      s.score.dispatches++;
      s.emit({ type: 'action', ref: a.target, player: p, text: `crew ${crew + 1} dispatched`, kind: 'dispatch' });
      return;
    }
    case 'recall': {
      const c = s.crews[a.crew]!;
      if (c.target !== NONE) {
        if (c.target >= LINK_BASE) s.links[c.target - LINK_BASE]!.crew = -1;
        else s.nodes[c.target]!.crew = -1;
        s.claims.delete(c.target);
      }
      c.mode = CrewMode.Idle;
      c.target = NONE;
      c.task = '';
      return;
    }
    case 'reboot': {
      const n = s.nodes[a.node]!;
      n.boot = s.types[a.node]!.rebootTime;
      n.faults &= ~NF.THERMAL;
      for (const u of n.units) {
        const unit = s.units[u]!;
        if (unit.state === UnitRun.Stopped) continue;
        restartUnit(s, u);
        unit.timer = n.boot + 1;
      }
      n.garbage = 0;
      n.gc = 0;
      s.routing.dirty = true;
      s.emit({ type: 'action', ref: a.node, player: p, text: `${n.name} rebooting`, kind: 'reboot' });
      return;
    }
    case 'power': {
      const n = s.nodes[a.node]!;
      n.on = a.on;
      const g = s.types[a.node]!.gen;
      if (g && !a.on) {
        n.gState = GEN_OFF;
        n.gOut = 0;
      }
      if (g && a.on && (g.kind === 'solar' || g.kind === 'wind' || g.kind === 'battery')) n.gState = GEN_ON;
      s.routing.dirty = true;
      s.emit({ type: 'action', ref: a.node, player: p, text: `${n.name} switched ${a.on ? 'on' : 'off'}`, kind: 'power' });
      return;
    }
    case 'breaker': {
      const l = s.links[a.link]!;
      l.closed = a.closed;
      if (a.closed) {
        l.faults &= ~LF.TRIPPED;
        l.heat = 0;
      }
      s.routing.dirty = true;
      s.emit({ type: 'action', ref: LINK_BASE + a.link, player: p, text: a.closed ? 'line closed' : 'line opened', kind: 'breaker' });
      return;
    }
    case 'priority':
      s.nodes[a.node]!.prio = a.level;
      s.emit({ type: 'action', ref: a.node, player: p, text: `priority ${['low', 'normal', 'critical'][a.level]}`, kind: 'priority' });
      return;
    case 'start': {
      const n = s.nodes[a.node]!;
      const g = s.types[a.node]!.gen!;
      n.faults &= ~(NF.TRIPPED | NF.NOFUEL);
      if (g.kind === 'solar' || g.kind === 'wind' || g.kind === 'battery') n.gState = GEN_ON;
      else {
        n.gState = GEN_STARTING;
        n.gTimer = g.startTime;
      }
      s.emit({ type: 'action', ref: a.node, player: p, text: `${n.name} starting`, kind: 'start' });
      return;
    }
    case 'reset': {
      const n = s.nodes[a.node]!;
      n.faults &= ~NF.TRIPPED;
      n.temp = 0.35;
      if (s.types[a.node]!.gen && n.gState === GEN_TRIPPED) n.gState = GEN_OFF;
      s.routing.dirty = true;
      s.emit({ type: 'action', ref: a.node, player: p, text: `${n.name} reset`, kind: 'reset' });
      return;
    }
    case 'policy':
      s.units[a.unit]!.policy = a.policy;
      s.emit({ type: 'action', ref: target, player: p, text: a.policy ? 'queue: newest first (LIFO)' : 'queue: oldest first (FIFO)', kind: 'policy' });
      return;
    case 'throttle':
      s.units[a.unit]!.admit = a.admit;
      s.emit({ type: 'action', ref: target, player: p, text: a.admit >= 1 ? 'admission unlimited' : `admitting ${Math.round(a.admit * 100)}%`, kind: 'throttle' });
      return;
    case 'share':
      s.units[a.unit]!.share = a.share;
      return;
    case 'restart':
      restartUnit(s, a.unit);
      s.emit({ type: 'action', ref: target, player: p, text: `${s.units[a.unit]!.svc} restarting`, kind: 'restart' });
      return;
    case 'kill': {
      const u = s.units[a.unit]!;
      u.deadlock = false;
      u.queue *= 0.5;
      s.emit({ type: 'action', ref: target, player: p, text: 'transactions aborted, locks released', kind: 'kill' });
      return;
    }
    case 'stop': {
      const u = s.units[a.unit]!;
      u.state = UnitRun.Stopped;
      u.queue = 0;
      s.routing.dirty = true;
      return;
    }
    case 'rotate': {
      const u = s.units[a.unit]!;
      u.keyAge = 0;
      u.rotating = 3;
      u.handshake = 6;
      s.emit({ type: 'action', ref: target, player: p, text: 'rotating keys', kind: 'rotate' });
      return;
    }
    case 'promote':
      return;
    case 'migrate': {
      const u = s.units[a.unit]!;
      u.state = UnitRun.Migrating;
      u.migrateTo = a.to;
      const live = reachable(s, u.node, a.to);
      u.timer = live ? 4 + u.mem * 8 : 9;
      if (!live) u.warm = 0.3;
      s.emit({ type: 'action', ref: target, player: p, text: `migrating ${u.svc} → ${s.nodes[a.to]!.name}`, kind: 'migrate' });
      return;
    }
    case 'spawn': {
      const n = s.nodes[a.node]!;
      const proto = s.units.find((u) => u.svc === a.svc);
      const id = s.addUnit(a.node, a.svc, proto?.capBase ?? 0, proto?.cluster && a.svc !== 'db' ? proto.cluster : '', false, true, 0);
      const u = s.units[id]!;
      u.state = UnitRun.Starting;
      u.timer = 5;
      u.warm = 0.3;
      if (a.svc === 'cache') u.hit = 0;
      growRouting(s);
      s.budget -= SPAWN_COST;
      s.score.budgetSpent += SPAWN_COST;
      s.routing.dirty = true;
      s.emit({ type: 'action', ref: a.node, player: p, text: `starting ${a.svc} on ${n.name}`, kind: 'spawn' });
      return;
    }
    case 'renew': {
      const n = s.nodes[a.node]!;
      n.issuer = issuerFor(s, a.node);
      n.renew = 3;
      s.budget -= RENEW_COST;
      s.score.budgetSpent += RENEW_COST;
      s.emit({ type: 'action', ref: a.node, player: p, text: 'renewing certificate', kind: 'renew' });
      return;
    }
    case 'scrub': {
      s.nodes[a.node]!.scrub = 6;
      s.emit({ type: 'action', ref: a.node, player: p, text: 'integrity scrub started', kind: 'scrub' });
      return;
    }
    case 'build': {
      const cost = linkBuildCost(s, a.a, a.b, a.kind);
      s.budget -= cost;
      s.score.budgetSpent += cost;
      const crew = nearestFreeCrew(s, a.a);
      const c = s.crews[crew]!;
      c.mode = CrewMode.Travel;
      c.target = a.a;
      c.task = `build|${a.a}|${a.b}|${a.kind}`;
      c.owner = p;
      c.progress = 0;
      s.score.dispatches++;
      s.emit({ type: 'action', ref: a.a, player: p, text: `crew ${crew + 1} building ${a.kind}`, kind: 'build' });
      return;
    }
    case 'chaos':
      fireEvent(s, chaosToEvent(s, a.ev));
      return;
  }
}

/** Contextual actions a UI should offer for a node, in priority order. */
export function suggestedActions(s: Sim, i: number): { id: string; label: string; action: Action | null; reason: string | null; hot: boolean }[] {
  const n = s.nodes[i]!;
  const t = s.types[i]!;
  const out: { id: string; label: string; action: Action | null; reason: string | null; hot: boolean }[] = [];
  const add = (id: string, label: string, action: Action, hot = false): void => {
    out.push({ id, label, action, reason: validateAction(s, action), hot });
  };
  const broken = n.hp < 1 || !!(n.faults & (NF.HW | NF.TRIPPED | NF.THERMAL));
  if (t.physical && (broken || n.hp < 0.9)) add('repair', 'Repair', { t: 'dispatch', target: i, task: 'repair' }, broken);
  if (t.gen) {
    if (n.gState !== GEN_ON && n.gState !== GEN_STARTING) {
      const rr = remoteReason(s, i);
      if (rr) add('start', 'Start (crew)', { t: 'dispatch', target: i, task: 'start' }, true);
      else add('start', 'Start', { t: 'start', node: i }, true);
    }
    if (t.gen.fuel) add('refuel', 'Refuel', { t: 'dispatch', target: i, task: 'refuel' }, n.fuel < t.gen.fuel * 0.3);
  }
  if (n.faults & NF.TRIPPED && !t.gen) {
    const rr = remoteReason(s, i);
    if (rr) add('reset', 'Reset (crew)', { t: 'dispatch', target: i, task: 'reset' }, true);
    else add('reset', 'Reset', { t: 'reset', node: i }, true);
  }
  if (t.issuer === 'root') add('ceremony', 'Key ceremony', { t: 'dispatch', target: i, task: 'ceremony' }, true);
  // a revoked or lapsed issuing CA is fixed at the root: offer that here, where the symptom is
  if (t.issuer === 'intermediate' && (n.revoked || n.certExp - s.time < 40)) {
    const root = s.types.findIndex((x) => x.issuer === 'root');
    if (root >= 0) add('ceremony', 'Key ceremony at root', { t: 'dispatch', target: root, task: 'ceremony' }, true);
  }
  if (t.rebootTime && t.actions.includes('reboot')) {
    const rr = remoteReason(s, i);
    if (rr && n.on) add('reboot', 'Reboot (crew)', { t: 'dispatch', target: i, task: 'reboot' });
    else add('reboot', 'Reboot', { t: 'reboot', node: i });
  }
  if (s.has('certs') && (n.units.some((u) => s.reg.service(s.units[u]!.svc).secure)) && t.issuer !== 'intermediate') {
    add('renew', 'Renew cert', { t: 'renew', node: i }, n.certExp - s.time < 40);
  }
  if (t.builtin?.some((b) => b.svc === 'storage') && s.has('integrity')) add('scrub', 'Scrub array', { t: 'scrub', node: i }, n.corrupt > 0.2 || n.journalFill >= 0.85);
  for (const uid of n.units) {
    const u = s.units[uid]!;
    if (u.deadlock) add(`kill${uid}`, 'Break deadlock', { t: 'kill', unit: uid }, true);
    if (u.state === UnitRun.Running && u.leakRate > 0 && u.leak > 0.12) add(`restart${uid}`, `Restart leaking ${u.svc}`, { t: 'restart', unit: uid }, true);
    if (u.hosted && s.has('virtualization')) {
      const destinations = s.nodes.filter(dest => dest.i !== i && s.types[dest.i]!.compute && dest.alive && !dest.units.some(id => s.units[id]!.svc === u.svc));
      for (const dest of destinations) {
        const action: Action = { t: 'migrate', unit: uid, to: dest.i };
        if (!validateAction(s, action)) add(`migrate${uid}-${dest.i}`, `Move ${u.svc} to ${dest.name}`, action);
      }
    }
    if (u.state === UnitRun.Crashed) add(`restart${uid}`, `Restart ${u.svc}`, { t: 'restart', unit: uid }, true);
    if (s.has('keys') && s.reg.service(u.svc).secure) add(`rotate${uid}`, `Rotate ${u.svc} keys`, { t: 'rotate', unit: uid }, u.keyAge > 0.75);
    if (s.has('queues') && s.reg.service(u.svc).kind === 'request') {
      add(`policy${uid}`, u.policy ? `${u.svc}: FIFO` : `${u.svc}: LIFO`, { t: 'policy', unit: uid, policy: u.policy ? 0 : 1 });
      add(`throttle${uid}`, u.admit < 1 ? `${u.svc}: unthrottle` : `${u.svc}: throttle`, { t: 'throttle', unit: uid, admit: u.admit < 1 ? 1 : 0.6 });
    }
  }
  // An empty spare is also a natural place to select a workload to bring in.
  if (s.has('virtualization') && t.compute && !n.units.length && n.alive) {
    for (const u of s.units) {
      if (!u.hosted || u.node === i) continue;
      const action: Action = { t: 'migrate', unit: u.i, to: i };
      if (!validateAction(s, action)) add(`receive${u.i}`, `Move ${u.svc} here from ${s.nodes[u.node]!.name}`, action);
    }
  }
  if (t.consumes && s.has('shedding')) add('priority', n.prio === 0 ? 'Priority: normal' : 'Priority: low', { t: 'priority', node: i, level: n.prio === 0 ? 1 : 0 });
  if (t.consumes && s.has('priority') && n.prio !== 2) add('critical', 'Priority: critical', { t: 'priority', node: i, level: 2 });
  if (t.physical && t.actions.includes('toggle')) add('power', n.on ? 'Switch off' : 'Switch on', { t: 'power', node: i, on: !n.on }, !n.on);
  return out;
}

/**
 * Actions that make sense for a link. Shared by the UI and the reference
 * controller so both see the same options. When SCADA cannot reach either
 * end of a power line, its breaker is offered as a crew task instead.
 */
export function suggestedLinkActions(s: Sim, j: number): { id: string; label: string; action: Action; reason: string | null; hot: boolean }[] {
  const out: { id: string; label: string; action: Action; reason: string | null; hot: boolean }[] = [];
  const l = s.links[j];
  if (!l) return out;
  const k = s.kinds[j]!;
  const ref = LINK_BASE + j;
  const broken = (l.faults & (LF.CUT | LF.TRIPPED)) !== 0;
  if (k.physical && (broken || l.hp < 1)) {
    const a: Action = { t: 'dispatch', target: ref, task: 'repair' };
    out.push({ id: 'repair', label: 'Repair', action: a, reason: validateAction(s, a), hot: (l.faults & LF.CUT) !== 0 || l.hp < 0.5 });
  }
  if (k.physical && !(l.faults & LF.CUT) && (k.medium === 'power' || s.has('routing'))) {
    // a protection trip leaves the switch nominally closed with the trip flag set: re-closing resets it
    const tripped = (l.faults & LF.TRIPPED) !== 0;
    const close = tripped || !l.closed;
    const a: Action = { t: 'breaker', link: j, closed: close };
    const label = tripped ? 'Reset breaker' : k.medium === 'power' ? (close ? 'Close breaker' : 'Open breaker') : close ? 'Enable link' : 'Disable link';
    const hot = tripped;
    const reason = validateAction(s, a);
    if (reason && reason.startsWith('no SCADA')) {
      const c: Action = { t: 'dispatch', target: ref, task: close ? 'switch:close' : 'switch:open' };
      out.push({ id: 'breaker', label: `${label} (crew)`, action: c, reason: validateAction(s, c), hot });
    } else out.push({ id: 'breaker', label, action: a, reason, hot });
  }
  return out;
}
