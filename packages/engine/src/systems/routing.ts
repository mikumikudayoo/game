/**
 * Packet routing.
 *
 * For every service a multi-source shortest-path tree is grown from all live
 * providers at once (anycast): each node learns its next hop toward the
 * cheapest provider. A provider's starting cost is its smoothed latency and
 * failure rate, so overloaded or broken providers shed traffic to healthier
 * ones. Link costs include latency, congestion and loss. Only routers (and
 * other transit-capable equipment) forward traffic; endpoints such as
 * districts and servers never carry transit.
 *
 * Load balancers instead spread traffic across every healthy backend, using
 * health checks that refresh only every few seconds.
 */
import type { Sim } from '../sim.ts';
import { approach } from '../math.ts';
import { UnitRun } from '../types.ts';

export interface SvcTable {
  svc: string;
  dist: Float64Array;
  next: Int32Array;
  prov: Int32Array;
}

export interface SpreadEntry {
  u: number;
  w: number;
  path: number[];
}

export interface RoutingState {
  dirty: boolean;
  lastTick: number;
  tables: Map<string, SvcTable>;
  nominal: Map<string, Int32Array>;
  spread: Map<number, SpreadEntry[]>;
  comp: Int32Array;
  penalty: Float64Array;
  providers: Map<string, number[]>;
  healthy: Uint8Array;
  lastHealth: number;
  recomputes: number;
}

export function createRoutingState(s: Sim): RoutingState {
  const st: RoutingState = {
    dirty: true,
    lastTick: -999,
    tables: new Map(),
    nominal: new Map(),
    spread: new Map(),
    comp: new Int32Array(s.nodes.length),
    penalty: new Float64Array(s.units.length),
    providers: new Map(),
    healthy: new Uint8Array(s.units.length).fill(1),
    lastHealth: -999,
    recomputes: 0,
  };
  return st;
}

/** Ensure per-unit arrays have room after spawning units. */
export function growRouting(s: Sim): void {
  const r = s.routing;
  if (r.penalty.length < s.units.length) {
    const p = new Float64Array(s.units.length);
    p.set(r.penalty);
    r.penalty = p;
    const h = new Uint8Array(s.units.length).fill(1);
    h.set(r.healthy);
    r.healthy = h;
  }
  if (r.comp.length < s.nodes.length) r.comp = new Int32Array(s.nodes.length);
}

class Heap {
  keys: Float64Array;
  ids: Int32Array;
  size = 0;
  constructor(cap: number) {
    this.keys = new Float64Array(cap);
    this.ids = new Int32Array(cap);
  }
  push(k: number, id: number): void {
    if (this.size >= this.keys.length) {
      const nk = new Float64Array(this.keys.length * 2);
      nk.set(this.keys);
      const ni = new Int32Array(this.ids.length * 2);
      ni.set(this.ids);
      this.keys = nk;
      this.ids = ni;
    }
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      // tie-break on id for determinism
      if (this.keys[p]! < k || (this.keys[p] === k && this.ids[p]! <= id)) break;
      this.keys[i] = this.keys[p]!;
      this.ids[i] = this.ids[p]!;
      i = p;
    }
    this.keys[i] = k;
    this.ids[i] = id;
  }
  pop(): number {
    const top = this.ids[0]!;
    const k = this.keys[--this.size]!;
    const id = this.ids[this.size]!;
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.size) break;
      const r = c + 1;
      if (r < this.size && (this.keys[r]! < this.keys[c]! || (this.keys[r] === this.keys[c] && this.ids[r]! < this.ids[c]!))) c = r;
      if (k < this.keys[c]! || (k === this.keys[c] && id <= this.ids[c]!)) break;
      this.keys[i] = this.keys[c]!;
      this.ids[i] = this.ids[c]!;
      i = c;
    }
    this.keys[i] = k;
    this.ids[i] = id;
    return top;
  }
  topKey(): number {
    return this.keys[0]!;
  }
}

export function isTransit(s: Sim, i: number): boolean {
  const t = s.types[i]!;
  return !!t.router && !t.consumes;
}

export function unitUp(s: Sim, u: number): boolean {
  const unit = s.units[u]!;
  return (unit.state === UnitRun.Running || unit.state === UnitRun.Migrating) && s.nodes[unit.node]!.alive;
}

function linkCost(s: Sim, j: number): number {
  const l = s.links[j]!;
  let c = l.lat + 0.002;
  if (l.util > 0.7) c += (l.util - 0.7) * 0.6;
  c += l.loss * 1.5 + l.fade * 0.4;
  if (l.hp < 1) c += (1 - l.hp) * 0.2;
  return c;
}

function nodeTransitCost(s: Sim, i: number): number {
  const n = s.nodes[i]!;
  return n.xload > 0.8 ? (n.xload - 0.8) * 0.6 : 0;
}

/**
 * Multi-source Dijkstra. `nominal` ignores liveness and congestion (used for
 * blame tracing: "where would this traffic normally go?").
 */
function grow(s: Sim, sources: { node: number; unit: number; cost: number }[], nominal: boolean, table: { dist: Float64Array; next: Int32Array; prov: Int32Array }): void {
  const N = s.nodes.length;
  const { dist, next, prov } = table;
  dist.fill(Infinity);
  next.fill(-1);
  prov.fill(-1);
  const heap = new Heap(64);
  for (const src of sources) {
    if (src.cost < dist[src.node]!) {
      dist[src.node] = src.cost;
      prov[src.node] = src.unit;
      heap.push(src.cost, src.node);
    }
  }
  const isSrc = new Uint8Array(N);
  for (const src of sources) isSrc[src.node] = 1;
  while (heap.size > 0) {
    const k = heap.topKey();
    const u = heap.pop();
    if (k > dist[u]!) continue;
    if (!isSrc[u] && !isTransit(s, u)) continue;
    if (!nominal && !isSrc[u] && !s.nodes[u]!.alive) continue;
    const base = dist[u]! + (nominal || isSrc[u] ? 0 : nodeTransitCost(s, u));
    for (const j of s.adj.data[u]!) {
      const l = s.links[j]!;
      if (!nominal && !l.alive) continue;
      const v = l.a === u ? l.b : l.a;
      const nd = base + (nominal ? l.lat + 0.002 : linkCost(s, j));
      if (nd < dist[v]! - 1e-12) {
        dist[v] = nd;
        next[v] = j;
        prov[v] = prov[u]!;
        heap.push(nd, v);
      }
    }
  }
}

function providersFor(s: Sim, svc: string, nominal: boolean): number[] {
  const out: number[] = [];
  for (const u of s.units) {
    if (u.svc !== svc) continue;
    if (nominal || unitUp(s, u.i)) out.push(u.i);
  }
  return out;
}

export function recomputeNominal(s: Sim): void {
  const N = s.nodes.length;
  const r = s.routing;
  for (const svc of s.svcPresent) {
    const t = { dist: new Float64Array(N), next: new Int32Array(N), prov: new Int32Array(N) };
    const srcs = providersFor(s, svc, true).map((u) => ({ node: s.units[u]!.node, unit: u, cost: 0 }));
    grow(s, srcs, true, t);
    r.nominal.set(svc, t.next);
  }
}

export function routingSystem(s: Sim, force: boolean): void {
  const r = s.routing;
  const since = s.tick - r.lastTick;
  if (!force && !(since >= 10 || (r.dirty && since >= 2))) return;
  growRouting(s);
  r.lastTick = s.tick;
  r.dirty = false;
  r.recomputes++;
  const N = s.nodes.length;
  if (r.nominal.size === 0) recomputeNominal(s);

  // smoothed provider penalties
  const interval = Math.max(1, since) * s.dt;
  for (const u of s.units) {
    const target = u.lat + (1 - u.q) * 1.5 + (u.deadlock ? 1 : 0);
    r.penalty[u.i] = force ? target : approach(r.penalty[u.i]!, target, interval, 1.5);
  }

  // health checks (stale between intervals)
  const hi = Math.max(1, Math.round(s.params.healthInterval / s.dt));
  if (force || s.tick - r.lastHealth >= hi) {
    r.lastHealth = s.tick;
    for (const u of s.units) r.healthy[u.i] = unitUp(s, u.i) ? 1 : 0;
  }

  r.providers.clear();
  for (const svc of s.svcPresent) {
    let t = r.tables.get(svc);
    if (!t) {
      t = { svc, dist: new Float64Array(N), next: new Int32Array(N), prov: new Int32Array(N) };
      r.tables.set(svc, t);
    }
    if (t.dist.length < N) {
      t.dist = new Float64Array(N);
      t.next = new Int32Array(N);
      t.prov = new Int32Array(N);
    }
    const provs = providersFor(s, svc, false);
    r.providers.set(svc, provs);
    grow(s, provs.map((u) => ({ node: s.units[u]!.node, unit: u, cost: r.penalty[u]! })), false, t);
  }

  // load-balancer spread tables
  r.spread.clear();
  const tmp = { dist: new Float64Array(N), next: new Int32Array(N), prov: new Int32Array(N) };
  for (const u of s.units) {
    const def = s.reg.service(u.svc);
    const spreadDep = def.deps.find((d) => d.mode === 'spread');
    if (!s.has('lb') || !spreadDep || u.standalone || !unitUp(s, u.i)) continue;
    grow(s, [{ node: u.node, unit: u.i, cost: 0 }], false, tmp);
    const entries: SpreadEntry[] = [];
    for (const b of s.units) {
      if (b.svc !== spreadDep.svc || !r.healthy[b.i]) continue;
      if (tmp.dist[b.node] === Infinity) continue;
      const path: number[] = [];
      let cur = b.node;
      let guard = 0;
      while (cur !== u.node && guard++ < 128) {
        const j = tmp.next[cur]!;
        if (j < 0) break;
        path.push(j);
        const l = s.links[j]!;
        cur = l.a === cur ? l.b : l.a;
      }
      if (cur !== u.node) continue;
      path.reverse();
      entries.push({ u: b.i, w: nominalCapacity(s, b.i), path });
    }
    r.spread.set(u.i, entries);
  }

  // data connectivity components
  const comp = r.comp;
  for (let i = 0; i < N; i++) comp[i] = i;
  const find = (x: number): number => {
    while (comp[x] !== x) {
      comp[x] = comp[comp[x]!]!;
      x = comp[x]!;
    }
    return x;
  };
  for (const l of s.links) {
    if (s.kinds[l.i]!.medium !== 'data' || !l.alive) continue;
    // consumers are endpoints: they must not bridge two networks
    if (s.types[l.a]!.consumes || s.types[l.b]!.consumes) continue;
    const a = find(l.a);
    const b = find(l.b);
    if (a !== b) {
      if (a < b) comp[b] = a;
      else comp[a] = b;
    }
  }
  for (let i = 0; i < N; i++) comp[i] = find(i);
}

/** Capacity a health check would report: dead is zero, slow still looks fine. */
export function nominalCapacity(s: Sim, u: number): number {
  const unit = s.units[u]!;
  if (unit.hosted) {
    const t = s.types[unit.node]!;
    const n = s.nodes[unit.node]!;
    const def = s.reg.service(unit.svc);
    const cpu = (t.compute?.cpu ?? 100) * n.scale * n.perf * (n.hp < 0.5 ? 0.5 + n.hp : 1);
    const share = Math.max(1, n.units.length);
    return Math.max(1, cpu / Math.max(0.05, def.cpu) / share);
  }
  return unit.capBase;
}

/** Are two nodes connected over live data links? */
export function reachable(s: Sim, a: number, b: number): boolean {
  return s.routing.comp[a] === s.routing.comp[b];
}
