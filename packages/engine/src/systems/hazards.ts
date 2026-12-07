/**
 * Scheduled events, weather, wear-driven hardware failures and the adaptive
 * director for endless play. Failures come from state (wear, heat, load,
 * storms), and the seeded RNG decides only when they strike.
 */
import type { Sim } from '../sim.ts';
import { clamp01 } from '../math.ts';
import { type EventDef, LF, LINK_BASE, NF, Reason, UnitRun } from '../types.ts';
import { GEN_ON, GEN_TRIPPED } from './power.ts';

export function describeEvent(s: Sim, e: EventDef): string {
  const reg = (r: number): string => s.def.regions.find((x) => x.id === r)?.name ?? `region ${r}`;
  switch (e.kind) {
    case 'cut':
      return `line cut: ${safeLinkName(s, e.link)}`;
    case 'damage':
      return `damage reported at ${safeNodeName(s, e.node)}`;
    case 'trip':
      return `${safeNodeName(s, e.node)} tripped`;
    case 'storm':
      return `storm over ${reg(e.region)}`;
    case 'heatwave':
      return `heatwave in ${reg(e.region)}`;
    case 'surge':
      return e.region < 0 ? 'demand surge everywhere' : `demand surge in ${reg(e.region)}`;
    case 'deploy':
      return `bad software deploy on ${safeNodeName(s, e.node)}`;
    case 'leak':
      return `memory leak on ${safeNodeName(s, e.node)}`;
    case 'gpsLoss':
      return 'GPS signal lost';
    case 'flare':
      return 'solar flare: satellites and transformers at risk';
    case 'quake':
      return `earthquake in ${reg(e.region)}`;
    case 'revoke':
      return `${safeNodeName(s, e.node)} signing key revoked`;
    case 'srlgCut':
      return `trench cut: every cable in ${e.srlg}`;
    case 'corrupt':
      return `silent corruption on ${safeNodeName(s, e.node)}`;
    case 'message':
      return e.text;
  }
}

function safeNodeName(s: Sim, id: string): string {
  const i = s.nodeIndex.get(id);
  return i === undefined ? id : s.nodes[i]!.name;
}
function safeLinkName(s: Sim, id: string): string {
  const j = s.linkIndex.get(id);
  return j === undefined ? id : s.refName(LINK_BASE + j);
}

function damageNode(s: Sim, i: number, amount: number, cause: string): void {
  const n = s.nodes[i]!;
  if (!s.types[i]!.physical) return;
  n.hp = Math.max(0, n.hp - amount);
  n.since = 0;
  if (n.hp <= 0.05) {
    n.hp = 0;
    n.faults |= NF.HW;
    if (s.params.permanentDamage > 0 && s.rng.float() < s.params.permanentDamage) n.faults |= NF.DESTROYED;
    const g = s.types[i]!.gen;
    if (g && n.gState === GEN_ON) {
      n.gState = GEN_TRIPPED;
      n.faults |= NF.TRIPPED;
      n.gOut = 0;
    }
  }
  n.blame = i;
  n.reason = Reason.HwFailure;
  s.routing.dirty = true;
  s.emit({ type: 'event', ref: i, text: `${n.name}: ${cause}` });
}

function cutLink(s: Sim, j: number, cause: string): void {
  const l = s.links[j]!;
  if (s.kinds[j]!.physical === false) return;
  l.hp = 0;
  l.faults |= LF.CUT;
  l.alive = false;
  l.blame = LINK_BASE + j;
  l.reason = Reason.LinkDown;
  s.routing.dirty = true;
  s.emit({ type: 'event', ref: LINK_BASE + j, text: cause });
}

/** Apply one event now. Scheduled events, the director and sandbox chaos all come through here. */
export function fireEvent(s: Sim, e: EventDef): void {
  fire(s, e);
}

function fire(s: Sim, e: EventDef): void {
  const dur = 'dur' in e ? (e.dur ?? 0) : 0;
  switch (e.kind) {
    case 'cut': {
      const j = s.linkIndex.get(e.link);
      if (j !== undefined) cutLink(s, j, describeEvent(s, e));
      return;
    }
    case 'srlgCut': {
      for (const l of s.links) if (l.srlg === e.srlg) cutLink(s, l.i, describeEvent(s, e));
      return;
    }
    case 'damage': {
      const i = s.nodeIndex.get(e.node);
      if (i !== undefined) damageNode(s, i, e.amount, 'damaged');
      return;
    }
    case 'trip': {
      const i = s.nodeIndex.get(e.node);
      if (i === undefined) return;
      const n = s.nodes[i]!;
      n.faults |= NF.TRIPPED;
      if (s.types[i]!.gen) {
        n.gState = GEN_TRIPPED;
        n.gOut = 0;
      }
      n.blame = i;
      n.reason = Reason.Tripped;
      s.routing.dirty = true;
      s.emit({ type: 'trip', ref: i, text: describeEvent(s, e) });
      return;
    }
    case 'deploy':
    case 'leak': {
      const i = s.nodeIndex.get(e.node);
      if (i === undefined) return;
      const n = s.nodes[i]!;
      const rate = e.kind === 'leak' ? e.rate : 0.012;
      const svc = e.kind === 'deploy' ? e.svc : undefined;
      for (const u of n.units) {
        const unit = s.units[u]!;
        if (svc && unit.svc !== svc) continue;
        if (!unit.hosted) continue;
        unit.leakRate = rate;
        if (!svc) break;
      }
      s.emit({ type: 'event', ref: i, text: describeEvent(s, e) });
      return;
    }
    case 'revoke': {
      const i = s.nodeIndex.get(e.node);
      if (i === undefined) return;
      s.nodes[i]!.revoked = true;
      s.nodes[i]!.blame = i;
      s.nodes[i]!.reason = Reason.ChainBroken;
      s.emit({ type: 'event', ref: i, text: describeEvent(s, e) });
      return;
    }
    case 'corrupt': {
      const i = s.nodeIndex.get(e.node);
      if (i === undefined) return;
      s.nodes[i]!.corrupt += e.amount;
      s.emit({ type: 'event', ref: i, text: describeEvent(s, e) });
      return;
    }
    case 'quake': {
      const cands: number[] = [];
      for (const i of s.physicalNodes) if (s.nodes[i]!.reg === e.region) cands.push(i);
      const hits = Math.min(cands.length, 2 + Math.round(e.power * 4));
      for (let h = 0; h < hits; h++) {
        const i = cands.splice(s.rng.int(cands.length), 1)[0]!;
        damageNode(s, i, 0.4 + 0.6 * s.rng.float(), 'quake damage');
      }
      const lc = s.links.filter((l) => l.virt === 0 && s.nodes[l.a]!.reg === e.region);
      const lh = Math.min(lc.length, 1 + Math.round(e.power * 2));
      for (let h = 0; h < lh; h++) cutLink(s, lc.splice(s.rng.int(lc.length), 1)[0]!.i, 'quake: line severed');
      s.emit({ type: 'event', text: describeEvent(s, e), kind: 'quake' });
      return;
    }
    case 'message':
      s.emit({ type: 'message', text: e.text, n: e.dur ?? 6 });
      return;
    case 'storm':
    case 'heatwave':
    case 'surge':
    case 'gpsLoss':
    case 'flare': {
      s.activeEvents.push({
        kind: e.kind, region: 'region' in e ? e.region : -1, until: s.time + dur,
        power: 'power' in e ? e.power : 1, mult: 'mult' in e ? e.mult : 1, svc: 'svc' in e ? (e.svc ?? '') : '', started: s.time,
      });
      if (e.kind === 'flare') s.activeEvents.push({ kind: 'gpsLoss', region: -1, until: s.time + dur, power: 1, mult: 1, svc: '', started: s.time });
      s.emit({ type: 'event', text: describeEvent(s, e), kind: e.kind });
      return;
    }
  }
}

export function eventSystem(s: Sim): void {
  const now = s.time;
  // forecasts
  for (let k = s.eventCursor; k < s.events.length; k++) {
    const e = s.events[k]!;
    const warn = 'warn' in e ? (e.warn ?? 0) : 0;
    if (warn <= 0 || s.forecasted.includes(k)) continue;
    if (now >= e.t - warn) {
      s.forecasted.push(k);
      s.emit({ type: 'forecast', text: `forecast: ${describeEvent(s, e)} in ${Math.round(e.t - now)}s`, n: Math.round(e.t - now), kind: e.kind });
    }
    if (e.t - 120 > now) break;
  }
  while (s.eventCursor < s.events.length && s.events[s.eventCursor]!.t <= now) {
    fire(s, s.events[s.eventCursor]!);
    s.eventCursor++;
  }
  // expire
  for (let k = s.activeEvents.length - 1; k >= 0; k--) {
    const a = s.activeEvents[k]!;
    if (a.until <= now) {
      s.activeEvents.splice(k, 1);
      s.emit({ type: 'event', text: `${a.kind === 'gpsLoss' ? 'GPS' : a.kind} over`, kind: `${a.kind}End` });
    }
  }
  if (s.params.adaptive || s.def.tags?.includes('endless')) director(s);
}

/**
 * Co-op only: one extra fault somewhere on the map, a cable cut or a
 * hardware failure, so a larger team still has work.
 */
function coopFault(s: Sim): void {
  const links = s.links.filter((l) => l.virt === 0 && l.hp > 0.5);
  const nodes = s.physicalNodes.filter((i) => s.nodes[i]!.alive && s.nodes[i]!.hp > 0.5 && s.types[i]!.hazard > 0);
  if (!links.length && !nodes.length) return;
  if (links.length && (!nodes.length || s.rng.float() < 0.6)) cutLink(s, links[s.rng.int(links.length)]!.i, 'cable cut');
  else damageNode(s, nodes[s.rng.int(nodes.length)]!, 0.55, 'hardware failure');
}

/** Wear, weather damage, flare damage, and extra co-op faults. */
export function hazardSystem(s: Sim): void {
  const dt = s.dt;
  const P = s.params;
  // draws from the rng only in co-op, so single-player runs are unchanged
  if (P.coopRate > 0 && s.status === 'running' && s.rng.float() < P.coopRate * dt) coopFault(s);
  const wearOn = s.has('wear');
  for (const i of s.physicalNodes) {
    const n = s.nodes[i]!;
    const t = s.types[i]!;
    if (n.hp <= 0.05) continue;
    let lambda = 0;
    if (wearOn && n.alive) {
      const stress = 0.3 + n.load * n.load + Math.max(0, n.temp - 0.6) * 3;
      n.wear += dt * 0.0015 * stress;
      lambda += 0.00015 * t.hazard * P.hazardMult * (1 + 10 * n.wear * n.wear * n.wear);
    }
    const storm = s.activeEvents.length ? s.eventActive('storm', n.reg) : null;
    if (storm && (t.radio || t.gen?.kind === 'wind' || t.gen?.kind === 'solar' || t.shape === 'tower' || t.hub)) {
      lambda += 0.0035 * storm.power * P.weatherMult * (t.radio ? 1.2 : 0.7);
    }
    const flare = s.activeEvents.length ? s.eventActive('flare', -1) : null;
    if (flare && (t.hub || t.sat)) lambda += 0.003 * flare.power * P.weatherMult;
    if (lambda > 0 && s.rng.float() < lambda * dt) {
      damageNode(s, i, n.wear > 0.8 || storm ? 1 : 0.55, storm ? 'storm damage' : flare ? 'flare damage' : 'hardware failure');
    }
  }
  if (s.activeEvents.length) {
    for (const l of s.links) {
      if (l.virt !== 0 || l.hp <= 0.05) continue;
      const k = s.kinds[l.i]!;
      if (!k.weather) continue;
      const storm = s.eventActive('storm', s.nodes[l.a]!.reg);
      if (!storm) continue;
      const lambda = 0.0009 * storm.power * P.weatherMult * k.weather;
      if (s.rng.float() < lambda * dt) cutLink(s, l.i, `storm: ${k.name.toLowerCase()} down`);
    }
  }
}

/**
 * Adaptive director: in endless mode (or with Entropy Incarnate) it keeps
 * injecting events, faster when the operator is coping well.
 */
function director(s: Sim): void {
  const d = s.director;
  if (s.time < d.next) return;
  const r = s.rng;
  const doing = s.avgHappy;
  d.intensity = Math.min(4, d.intensity + (doing > 0.93 ? 0.12 : doing < 0.75 ? -0.15 : 0.04));
  d.count++;
  const t = s.time + 0.05;
  const regions = s.def.regions.length ? s.def.regions.map((x) => x.id) : [0];
  const physLinks = s.links.filter((l) => l.virt === 0 && l.hp > 0.5);
  const physNodes = s.physicalNodes.filter((i) => s.nodes[i]!.hp > 0.5 && s.types[i]!.hazard > 0.3);
  const kinds: string[] = ['cut', 'damage', 'surge'];
  if (s.has('cooling') || s.has('power')) kinds.push('heatwave');
  if (s.has('cells') || s.has('power')) kinds.push('storm');
  if (s.has('memory')) kinds.push('leak');
  if (s.has('time')) kinds.push('gpsLoss');
  if (s.has('integrity')) kinds.push('corrupt');
  const compound = 1 + Math.floor(d.intensity * 0.5 * s.params.compoundMult * r.float());
  for (let c = 0; c < compound; c++) {
    const kind = r.pick(kinds);
    let e: EventDef | null = null;
    const reg = r.pick(regions);
    switch (kind) {
      case 'cut':
        if (physLinks.length) e = { t, kind: 'cut', link: r.pick(physLinks).id };
        break;
      case 'damage':
        if (physNodes.length) e = { t, kind: 'damage', node: s.nodes[r.pick(physNodes)]!.id, amount: 0.5 + 0.5 * r.float() };
        break;
      case 'surge':
        e = { t, kind: 'surge', region: reg, dur: 30 + 30 * r.float(), mult: 1.3 + 0.3 * d.intensity };
        break;
      case 'heatwave':
        e = { t, kind: 'heatwave', region: reg, dur: 40 + 40 * r.float(), power: 0.5 + 0.2 * d.intensity };
        break;
      case 'storm':
        e = { t, kind: 'storm', region: reg, dur: 30 + 30 * r.float(), power: Math.min(1.2, 0.4 + 0.2 * d.intensity) };
        break;
      case 'leak': {
        const hosts = s.nodes.filter((n) => s.types[n.i]!.compute && n.units.length);
        if (hosts.length) e = { t, kind: 'leak', node: r.pick(hosts).id, rate: 0.008 + 0.004 * d.intensity };
        break;
      }
      case 'gpsLoss':
        e = { t, kind: 'gpsLoss', dur: 60 + 40 * r.float() };
        break;
      case 'corrupt': {
        const st = s.nodes.filter((n) => s.types[n.i]!.builtin?.some((b) => b.svc === 'storage'));
        if (st.length) e = { t, kind: 'corrupt', node: r.pick(st).id, amount: 0.25 };
        break;
      }
    }
    if (e) fire(s, e);
  }
  d.next = s.time + Math.max(8, 32 / d.intensity) * (0.7 + 0.6 * r.float());
}
