/**
 * Power and water networks.
 *
 * Conductors (generators/sources and substations/hubs) form islands through
 * closed, intact lines. Loads are leaves that pick one live feeder (automatic
 * transfer). Each island balances supply and demand:
 *   - generators ramp toward demand at a limited rate, batteries fill gaps;
 *   - a shortfall either sheds low-priority loads (load shedding) or browns
 *     out the island, and a sustained brownout trips every generator in it.
 * Line flows come from a DC power-flow approximation solved by warm-started
 * Gauss-Seidel, so when a line trips its flow moves onto the parallel lines,
 * which may then overload and trip in turn.
 */
import type { Sim } from '../sim.ts';
import { clamp01, dayDemand, solarCurve, wave01 } from '../math.ts';
import { LINK_BASE, LF, NF, NONE, Reason } from '../types.ts';

const GEN_OFF = 0;
const GEN_STARTING = 1;
const GEN_ON = 2;
const GEN_TRIPPED = 3;

export { GEN_OFF, GEN_STARTING, GEN_ON, GEN_TRIPPED };

/**
 * Does this generator need grid power to start? Only once the black start
 * mechanic is in play: before that, every plant can restart on its own, so
 * a level that teaches basic power never strands the player in the dark.
 */
/**
 * Can an under-supplied island collapse? Only when the player has tools to
 * prevent it: load shedding must be in play, and before black start is
 * taught a plant that is still ramping up after a restart is allowed to pick
 * its load back up slowly (a long brownout) instead of tripping again.
 */
function canCollapse(s: Sim, sources: number[]): boolean {
  if (!s.has('shedding')) return false;
  if (s.has('blackstart')) return true;
  for (const i of sources) {
    const g = s.types[i]!.gen!;
    const n = s.nodes[i]!;
    if (g.kind === 'plant' && n.gState === GEN_ON && n.gOut < g.cap * n.scale * 0.9) return false;
  }
  return true;
}

function needsCranking(s: Sim, g: { blackStart?: boolean; kind: string }): boolean {
  return !g.blackStart && g.kind !== 'genset' && s.has('blackstart');
}

class UF {
  p: Int32Array;
  constructor(n: number) {
    this.p = new Int32Array(n);
    for (let i = 0; i < n; i++) this.p[i] = i;
  }
  find(x: number): number {
    while (this.p[x] !== x) {
      this.p[x] = this.p[this.p[x]!]!;
      x = this.p[x]!;
    }
    return x;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (ra < rb) this.p[rb] = ra;
    else this.p[ra] = rb;
  }
}

/** Current power demand of a node (before cold-load multiplier). */
export function nodePowerDemand(s: Sim, i: number): number {
  const n = s.nodes[i]!;
  const t = s.types[i]!;
  if (!t.power || !n.on) return 0;
  let d = t.power.demand * n.scale;
  if (t.consumes) {
    d *= dayDemand(s.hour(), n.biz) * s.params.demandMult * (s.def.demand ?? 1);
    const hw = s.eventActive('heatwave', n.reg);
    if (hw) d *= 1 + 0.4 * hw.power;
  } else if (t.compute || t.cooling) {
    d *= 0.45 + 0.55 * clamp01(n.load);
    if (t.cooling) {
      const hw = s.eventActive('heatwave', n.reg);
      if (hw) d *= 1 + 0.3 * hw.power;
    }
  }
  if (n.cold > 0) d *= 1 + 0.9 * s.params.cascadeMult * clamp01(n.cold / 8);
  return d;
}

function windFactor(s: Sim, i: number): number {
  const n = s.nodes[i]!;
  const t = s.time;
  // deterministic gusty profile from two incommensurate waves
  const base = 0.35 + 0.4 * wave01(t / 97 + i * 0.13) + 0.25 * wave01(t / 23 + i * 0.37);
  const storm = s.eventActive('storm', n.reg);
  if (storm) {
    // storms raise wind until cut-out
    if (storm.power * s.params.weatherMult > 0.75) return 0;
    return Math.min(1, base + 0.5 * storm.power);
  }
  return base;
}

function availableOutput(s: Sim, i: number, prime: boolean): number {
  const n = s.nodes[i]!;
  const g = s.types[i]!.gen!;
  if (!n.on || n.faults & (NF.HW | NF.TRIPPED) || n.hp <= 0.05) return 0;
  const cap = g.cap * n.scale * s.params.genMult * (n.hp < 0.6 ? 0.5 + n.hp * 0.8 : 1);
  switch (g.kind) {
    case 'solar': {
      const storm = s.eventActive('storm', n.reg);
      return cap * solarCurve(s.hour()) * (storm ? 1 - 0.7 * clamp01(storm.power) : 1);
    }
    case 'wind':
      return cap * windFactor(s, i);
    case 'battery':
      return n.soc > 0 ? Math.min(cap, n.soc / s.dt) : 0;
    case 'genset':
      if (n.gState !== GEN_ON || n.fuel <= 0) return 0;
      return Math.min(cap, n.gOut + g.ramp * cap * s.dt);
    default:
      if (n.gState !== GEN_ON) return 0;
      if (prime) return cap;
      return Math.min(cap, n.gOut + g.ramp * cap * s.dt);
  }
}

/** Is node a conductor on the power network (source or hub)? */
function isConductor(s: Sim, i: number): boolean {
  const t = s.types[i]!;
  return !!(t.gen || t.hub);
}

function conductorUp(s: Sim, i: number): boolean {
  const n = s.nodes[i]!;
  const t = s.types[i]!;
  if (n.hp <= 0.05 || n.faults & (NF.HW | NF.TRIPPED)) return false;
  if (t.hub) return n.on;
  return true; // sources conduct even when not generating (switchyard)
}

export function powerSystem(s: Sim, prime: boolean): void {
  const N = s.nodes.length;
  const dt = s.dt;
  const nodes = s.nodes;
  const links = s.links;
  if (!s.has('power')) {
    // no grid modelled: equipment is fed by an external utility that never fails
    for (const n of nodes) {
      n.pwr = n.on ? 1 : 0;
      n.freq = 1;
    }
    return;
  }

  // ---- generator state machines -----------------------------------
  for (let i = 0; i < N; i++) {
    const t = s.types[i]!;
    const g = t.gen;
    if (!g) continue;
    const n = nodes[i]!;
    if (n.gState === GEN_STARTING) {
      n.gTimer -= dt;
      // non black-start units need auxiliary power from the grid while starting
      if (needsCranking(s, g) && n.gTimer < g.startTime - 0.5 && n.pwr < 0.8) {
        n.gState = GEN_OFF;
        n.blame = i;
        n.reason = Reason.NoPower;
        s.emit({ type: 'reject', ref: i, text: `${n.name} failed to start: no grid power for auxiliaries` });
        continue;
      }
      if (n.gTimer <= 0) {
        n.gState = GEN_ON;
        n.gOut = g.kind === 'genset' ? 0 : g.cap * 0.05;
        s.emit({ type: 'repaired', ref: i, text: `${n.name} online` });
      }
    }
    if (g.kind === 'genset') {
      if (n.gState === GEN_ON) {
        n.fuel -= dt * (0.25 + 0.75 * clamp01(n.gOut / (g.cap * n.scale)));
        if (n.fuel <= 0) {
          n.fuel = 0;
          n.gState = GEN_OFF;
          n.faults |= NF.NOFUEL;
          n.gOut = 0;
          s.emit({ type: 'trip', ref: i, text: `${n.name} out of fuel` });
        }
      }
    }
  }

  // ---- islands of conductors ---------------------------------------
  const uf = new UF(N);
  for (let j = 0; j < links.length; j++) {
    const l = links[j]!;
    if (s.kinds[j]!.medium !== 'power') continue;
    l.alive = l.closed && l.hp > 0.05 && !(l.faults & (LF.CUT | LF.TRIPPED));
    if (!l.alive) continue;
    if (isConductor(s, l.a) && isConductor(s, l.b) && conductorUp(s, l.a) && conductorUp(s, l.b)) uf.union(l.a, l.b);
  }

  // An intact feeder can end at a live switchyard in a dark island. Its alternate
  // must carry the load as soon as backup generation starts (and return to the
  // preferred feeder once utility power returns).
  const energized = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (s.types[i]!.gen && availableOutput(s, i, prime) > 0) energized[uf.find(i)] = 1;
  }

  // ---- loads pick feeders ------------------------------------------
  const feeder = new Int32Array(N).fill(-1);
  const feederLink = new Int32Array(N).fill(-1);
  const demand = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const t = s.types[i]!;
    const n = nodes[i]!;
    let d = 0;
    if (t.power) d = nodePowerDemand(s, i);
    if (t.gen && n.gState === GEN_STARTING && needsCranking(s, t.gen)) d += (t.gen.aux ?? 0.05) * t.gen.cap * n.scale;
    demand[i] = d;
    n.pDemand = d;
    if (!t.power) continue;
    // choose first live conductor neighbour, preferring an energised one (ATS)
    let best = -1;
    let bestLink = -1;
    for (const j of s.adj.power[i]!) {
      const l = links[j]!;
      if (!l.alive) continue;
      const v = l.a === i ? l.b : l.a;
      if (!isConductor(s, v) || !conductorUp(s, v)) continue;
      if (energized[uf.find(v)]) {
        best = v;
        bestLink = j;
        break;
      }
      if (best < 0) {
        best = v;
        bestLink = j;
      }
    }
    feeder[i] = best;
    feederLink[i] = bestLink;
  }

  // ---- per-island balance ------------------------------------------
  interface Island { supply: number; demand: number; sources: number[]; loads: number[]; hubs: number[]; root: number; batt: number[] }
  const islands = new Map<number, Island>();
  const islandOf = (r: number): Island => {
    let isl = islands.get(r);
    if (!isl) {
      isl = { supply: 0, demand: 0, sources: [], loads: [], hubs: [], root: r, batt: [] };
      islands.set(r, isl);
    }
    return isl;
  };
  for (let i = 0; i < N; i++) {
    const t = s.types[i]!;
    if (t.gen && conductorUp(s, i)) {
      const isl = islandOf(uf.find(i));
      isl.sources.push(i);
      if (t.gen.kind === 'battery') isl.batt.push(i);
      if (nodes[i]!.gState === GEN_STARTING && needsCranking(s, t.gen)) isl.loads.push(i);
    } else if (t.hub && conductorUp(s, i)) {
      islandOf(uf.find(i)).hubs.push(i);
    }
    if (t.power && feeder[i]! >= 0) islandOf(uf.find(feeder[i]!)).loads.push(i);
  }

  const served = new Float64Array(N);
  const gen = new Float64Array(N);
  const shedFlag = new Uint8Array(N);

  for (const isl of islands.values()) {
    let avail = 0;
    let firm = 0;
    let battAvail = 0;
    for (const i of isl.sources) {
      const a = availableOutput(s, i, prime);
      const k = s.types[i]!.gen!.kind;
      if (k === 'battery') battAvail += a;
      else {
        avail += a;
        firm += a;
      }
    }
    let dem = 0;
    for (const i of isl.loads) dem += demand[i]!;
    const totalAvail = avail + battAvail;
    let frac = 1;
    if (dem > totalAvail + 1e-9) {
      // shortfall
      const canShed = s.has('shedding') && s.auto.has('ufls');
      if (canShed) {
        // shed lowest priority first, then largest first within a priority
        const order = [...isl.loads].filter((i) => s.types[i]!.consumes).sort((a, b) => {
          const pa = nodes[a]!.prio;
          const pb = nodes[b]!.prio;
          if (pa !== pb) return pa - pb;
          return demand[b]! - demand[a]! || a - b;
        });
        let cur = dem;
        for (const i of order) {
          if (cur <= totalAvail) break;
          if (nodes[i]!.prio >= 2) continue;
          shedFlag[i] = 1;
          cur -= demand[i]!;
        }
        dem = cur;
      }
      if (dem > totalAvail + 1e-9) frac = totalAvail / Math.max(dem, 1e-9);
    }
    // dispatch: firm sources follow demand, batteries cover the rest or charge
    let need = Math.min(dem, totalAvail);
    let fromFirm = Math.min(need, avail);
    const fromBatt = need - fromFirm;
    // proportional dispatch over firm sources
    for (const i of isl.sources) {
      const k = s.types[i]!.gen!.kind;
      if (k === 'battery') continue;
      const a = availableOutput(s, i, prime);
      gen[i] = avail > 0 ? (a / avail) * fromFirm : 0;
    }
    // surplus firm capacity charges batteries
    let surplus = avail - fromFirm;
    for (const i of isl.batt) {
      const n = nodes[i]!;
      const g = s.types[i]!.gen!;
      const a = availableOutput(s, i, prime);
      const out = battAvail > 0 ? (a / battAvail) * fromBatt : 0;
      gen[i] = out;
      n.soc = Math.max(0, n.soc - out * dt);
      if (out <= 1e-9 && surplus > 0 && n.soc < g.storage! * n.scale) {
        const charge = Math.min(surplus, g.cap * n.scale * 0.5, (g.storage! * n.scale - n.soc) / dt);
        n.soc += charge * dt * 0.9;
        surplus -= charge;
        // charging draws from firm sources: raise their dispatch proportionally
        for (const k of isl.sources) {
          const kk = s.types[k]!.gen!.kind;
          if (kk === 'battery') continue;
          const ak = availableOutput(s, k, prime);
          gen[k]! += avail > 0 ? (ak / avail) * charge : 0;
        }
      }
    }
    isl.supply = totalAvail;
    isl.demand = dem;
    // frequency + collapse
    let freq = frac;
    const root = isl.root;
    if (frac < 0.97 && !prime && canCollapse(s, isl.sources)) {
      const c = (s.collapse.get(root) ?? 0) + dt * s.params.cascadeMult;
      s.collapse.set(root, c);
      if (c > 1.6) {
        // protective trip of every generator in the island
        for (const i of isl.sources) {
          const n = nodes[i]!;
          const k = s.types[i]!.gen!.kind;
          if (k === 'battery' || k === 'solar' || k === 'wind') continue;
          if (n.gState === GEN_ON) {
            n.gState = GEN_TRIPPED;
            n.faults |= NF.TRIPPED;
            n.gOut = 0;
            n.blame = i;
            n.reason = Reason.Tripped;
            s.emit({ type: 'trip', ref: i, text: `${n.name} tripped (under-frequency)` });
          }
        }
        s.collapse.delete(root);
        freq = 0;
        frac = 0;
      }
    } else {
      s.collapse.delete(root);
    }
    for (const i of isl.sources) {
      nodes[i]!.freq = freq;
      if (s.types[i]!.gen!.kind !== 'battery') nodes[i]!.gOut = gen[i]!;
      else nodes[i]!.gOut = gen[i]!;
    }
    for (const i of isl.hubs) nodes[i]!.freq = freq;
    // plant auxiliaries come first: the cranking path is the one load an
    // operator always protects, so a live black-start unit can restart a
    // plant even while the rest of the island is short
    let auxDem = 0;
    for (const i of isl.loads) if (s.types[i]!.gen && !shedFlag[i]) auxDem += demand[i]!;
    let auxFrac = frac;
    let restFrac = frac;
    if (auxDem > 0 && frac < 1) {
      let live = 0;
      for (const i of isl.loads) if (!shedFlag[i]) live += demand[i]!;
      const supply = live * frac;
      auxFrac = Math.min(1, supply / auxDem);
      restFrac = live - auxDem > 1e-9 ? Math.max(0, (supply - auxDem * auxFrac) / (live - auxDem)) : frac;
    }
    for (const i of isl.loads) {
      served[i] = shedFlag[i] ? 0 : demand[i]! * (s.types[i]!.gen ? auxFrac : restFrac);
      nodes[i]!.freq = freq;
    }
  }

  // ---- DC power flow per island -----------------------------------
  // injection at conductors: generation minus attached load
  const inj = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    if (gen[i]) inj[i]! += gen[i]!;
    const f = feeder[i]!;
    if (f >= 0 && served[i]! > 0) {
      if (f !== i) inj[f]! -= served[i]!;
    }
    if (s.types[i]!.gen && served[i]! > 0 && f < 0) inj[i]! -= served[i]!;
  }
  // starting plants draw aux at their own node
  for (const isl of islands.values()) {
    for (const i of isl.loads) {
      if (s.types[i]!.gen) inj[i]! -= served[i]!;
    }
  }
  // slack per island: largest source absorbs mismatch
  for (const isl of islands.values()) {
    let sum = 0;
    let slack = -1;
    let best = -1;
    const members: number[] = [...isl.sources, ...isl.hubs];
    for (const i of members) {
      sum += inj[i]!;
      const t = s.types[i]!;
      if (t.gen && gen[i]! > best) {
        best = gen[i]!;
        slack = i;
      }
    }
    if (slack < 0) slack = members.length ? members[0]! : -1;
    if (slack >= 0) {
      inj[slack]! -= sum;
      nodes[slack]!.theta = 0;
    }
    // Gauss-Seidel / SOR
    if (members.length > 1) {
      const iters = prime ? 60 : 10;
      for (let it = 0; it < iters; it++) {
        for (const i of members) {
          if (i === slack) continue;
          let bsum = 0;
          let acc = inj[i]!;
          for (const j of s.adj.power[i]!) {
            const l = links[j]!;
            if (!l.alive) continue;
            const v = l.a === i ? l.b : l.a;
            if (!isConductor(s, v) || !conductorUp(s, v)) continue;
            const b = l.cap / Math.max(1, l.len / 200);
            bsum += b;
            acc += b * nodes[v]!.theta;
          }
          if (bsum > 0) {
            const target = acc / bsum;
            const n = nodes[i]!;
            n.theta = n.theta + 1.5 * (target - n.theta);
          }
        }
      }
    } else if (members.length === 1) nodes[members[0]!]!.theta = 0;
  }

  // ---- line flows, overload heating and trips ---------------------
  const hubThrough = new Float64Array(N);
  for (let j = 0; j < links.length; j++) {
    if (s.kinds[j]!.medium !== 'power') continue;
    const l = links[j]!;
    let f = 0;
    if (l.alive) {
      const ca = isConductor(s, l.a) && conductorUp(s, l.a);
      const cb = isConductor(s, l.b) && conductorUp(s, l.b);
      if (ca && cb) {
        const b = l.cap / Math.max(1, l.len / 200);
        f = b * (nodes[l.a]!.theta - nodes[l.b]!.theta);
      } else if (feederLink[l.a] === j) f = -served[l.a]!;
      else if (feederLink[l.b] === j) f = served[l.b]!;
    }
    l.flow = f;
    l.load = Math.abs(f);
    l.util = l.cap > 0 ? l.load / l.cap : 0;
    if (s.types[l.a]!.hub) hubThrough[l.a]! += l.load;
    if (s.types[l.b]!.hub) hubThrough[l.b]! += l.load;
    if (prime) continue;
    if (s.has('flow') && l.util > 1.02) {
      l.heat += (l.util - 1) * dt * 1.4 * s.params.cascadeMult;
      if (l.heat >= 1) {
        l.faults |= LF.TRIPPED;
        l.alive = false;
        l.heat = 0;
        l.blame = LINK_BASE + j;
        l.reason = Reason.Tripped;
        s.routing.dirty = true;
        s.emit({ type: 'trip', ref: LINK_BASE + j, text: `${s.kinds[j]!.name} tripped on overload` });
      }
    } else l.heat = Math.max(0, l.heat - dt * 0.3);
  }
  for (let i = 0; i < N; i++) {
    const t = s.types[i]!;
    if (!t.hub) continue;
    const n = nodes[i]!;
    // each unit of flow is counted on the way in and out
    const through = hubThrough[i]! / 2;
    n.load = t.hub.cap > 0 ? through / (t.hub.cap * n.scale * n.perf) : 0;
    if (prime) continue;
    if (n.load > 1.05 && !(n.faults & NF.TRIPPED)) {
      n.temp += (n.load - 1) * dt * 0.9 * s.params.cascadeMult;
      if (n.temp >= 1) {
        n.faults |= NF.TRIPPED;
        n.temp = 0.4;
        n.blame = i;
        n.reason = Reason.Tripped;
        s.emit({ type: 'trip', ref: i, text: `${n.name} tripped on overload` });
      }
    } else n.temp = Math.max(0.35, n.temp - dt * 0.15);
  }

  // ---- results to nodes ---------------------------------------------
  for (let i = 0; i < N; i++) {
    const t = s.types[i]!;
    const n = nodes[i]!;
    if (!t.power) {
      if (t.gen && n.gState === GEN_STARTING && needsCranking(s, t.gen)) {
        n.pwr = demand[i]! > 1e-9 ? clamp01(served[i]! / demand[i]!) : 0;
      } else n.pwr = 1;
      continue;
    }
    const d = demand[i]!;
    const prev = n.pwr;
    n.pwr = d > 1e-9 ? clamp01(served[i]! / d) : feeder[i]! >= 0 ? clamp01(nodes[feeder[i]!]!.freq) : 0;
    if (!n.on) n.pwr = 0;
    if (n.pwr < 0.5) n.outage += dt;
    else {
      if (n.outage > 5 && s.has('blackstart')) n.cold = 8;
      n.outage = 0;
    }
    if (n.cold > 0) n.cold = Math.max(0, n.cold - dt);
    if (prev >= 0.85 && n.pwr < 0.85 && !prime) n.since = 0;
    // power blame for loads that are short
    if (n.pwr < 0.85) {
      if (shedFlag[i]) {
        n.blame = feeder[i]! >= 0 ? deficitBlame(s, feeder[i]!) : i;
        n.reason = Reason.PowerDeficit;
      } else if (feeder[i]! < 0) {
        const b = tracePowerBlame(s, i);
        n.blame = b;
        n.reason = b >= LINK_BASE ? (links[b - LINK_BASE]!.closed ? Reason.LinkDown : Reason.BreakerOpen) : Reason.NoPower;
      } else {
        n.blame = deficitBlame(s, feeder[i]!);
        n.reason = n.pwr > 0 ? Reason.Brownout : Reason.PowerDeficit;
      }
    }
  }
  // gensets auto-start when the equipment they back up loses power
  if (!prime && s.has('backup')) {
    for (let i = 0; i < N; i++) {
      const t = s.types[i]!;
      if (t.gen?.kind !== 'genset') continue;
      const n = nodes[i]!;
      if (!n.on || n.faults & (NF.HW | NF.TRIPPED) || n.fuel <= 0) continue;
      let needed = false;
      for (const j of s.adj.power[i]!) {
        const l = links[j]!;
        const v = l.a === i ? l.b : l.a;
        const vt = s.types[v]!;
        if (vt.power && nodes[v]!.pwr < 0.85 && nodes[v]!.on) needed = true;
      }
      if (needed && n.gState === GEN_OFF) {
        n.gState = GEN_STARTING;
        n.gTimer = t.gen.startTime;
      } else if (!needed && n.gState === GEN_ON && n.gOut < 0.05) {
        n.gTimer -= dt;
        if (n.gTimer < -6) n.gState = GEN_OFF;
      }
    }
  }
}

/** Walk the nominal feeder path toward generation; first broken element is to blame. */
export function tracePowerBlame(s: Sim, i: number): number {
  let cur = i;
  for (let hops = 0; hops < 64; hops++) {
    const pl = s.powerParentLink[cur]!;
    const pn = s.powerParent[cur]!;
    if (pl < 0 || pn < 0) return cur === i ? i : cur;
    const l = s.links[pl]!;
    if (!l.alive) return LINK_BASE + pl;
    const n = s.nodes[pn]!;
    const t = s.types[pn]!;
    if (n.hp <= 0.05 || n.faults & (NF.HW | NF.TRIPPED) || (t.hub && !n.on)) return pn;
    if (t.gen) return deficitBlame(s, pn);
    cur = pn;
  }
  return i;
}

/** For an island short of power, blame the largest generator that is down or the island itself. */
export function deficitBlame(s: Sim, conductor: number): number {
  // look for a tripped / failed generator connected nominally to this conductor's island
  let best = -1;
  let bestCap = -1;
  for (let i = 0; i < s.nodes.length; i++) {
    const g = s.types[i]!.gen;
    if (!g || g.kind === 'genset') continue;
    const n = s.nodes[i]!;
    if (n.gState === GEN_ON && n.hp > 0.05) continue;
    if (n.reg !== s.nodes[conductor]!.reg && s.nodes.length > 30) continue;
    const c = g.cap * n.scale;
    if (c > bestCap) {
      bestCap = c;
      best = i;
    }
  }
  return best >= 0 ? best : conductor;
}

/** Water network: same island logic, no frequency; pumps need power. */
export function waterSystem(s: Sim): void {
  if (!s.has('water')) return;
  const N = s.nodes.length;
  const uf = new UF(N);
  const isSource = (i: number): boolean => {
    const w = s.types[i]!.water;
    return !!(w && w.source);
  };
  for (let j = 0; j < s.links.length; j++) {
    if (s.kinds[j]!.medium !== 'water') continue;
    const l = s.links[j]!;
    l.alive = l.closed && l.hp > 0.05 && !(l.faults & LF.CUT);
    if (l.alive && isSource(l.a) && isSource(l.b)) uf.union(l.a, l.b);
  }
  const supply = new Map<number, number>();
  const dem = new Map<number, number>();
  const feed = new Int32Array(N).fill(-1);
  for (let i = 0; i < N; i++) {
    const t = s.types[i]!;
    const n = s.nodes[i]!;
    if (t.water?.source) {
      let out = t.water.source * n.scale;
      if (t.power) out *= n.alive && n.pwr > 0.85 ? 1 : 0;
      if (n.hp <= 0.05 || !n.on) out = 0;
      const r = uf.find(i);
      supply.set(r, (supply.get(r) ?? 0) + out);
    }
    if (t.water?.demand) {
      for (const j of s.adj.water[i]!) {
        const l = s.links[j]!;
        if (!l.alive) continue;
        const v = l.a === i ? l.b : l.a;
        if (isSource(v)) {
          feed[i] = uf.find(v);
          break;
        }
      }
      if (feed[i]! >= 0) {
        const d = t.water.demand * n.scale * dayDemand(s.hour(), n.biz);
        dem.set(feed[i]!, (dem.get(feed[i]!) ?? 0) + d);
      }
    }
  }
  for (let i = 0; i < N; i++) {
    const t = s.types[i]!;
    if (!t.water?.demand) continue;
    const n = s.nodes[i]!;
    const r = feed[i]!;
    if (r < 0) {
      n.waterQ = 0;
      continue;
    }
    const sp = supply.get(r) ?? 0;
    const d = dem.get(r) ?? 1;
    n.waterQ = clamp01(sp / Math.max(d, 1e-9));
  }
  for (let j = 0; j < s.links.length; j++) {
    if (s.kinds[j]!.medium !== 'water') continue;
    const l = s.links[j]!;
    l.util = l.alive ? 0.5 : 0;
  }
  void NONE;
}
