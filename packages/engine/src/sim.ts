/**
 * The simulation. Fixed timestep (20 Hz), deterministic given
 * (scenario, params, timed actions). Rendering and platform code only read it.
 */
import { Rng, seedFrom } from './rng.ts';
import { dist } from './math.ts';
import { defaultParams, type SimParams } from './params.ts';
import { registry, type Registry } from './registry.ts';
import {
  type ActiveEvent, type CrewState, type EventDef, type GameStatus, type Incident, type InfraType,
  type LinkKind, type LinkState, type Medium, type NodeState, type Ref, type ScenarioDef, type ScoreState,
  type UnitState, CrewMode, LINK_BASE, NONE, Reason, UnitRun, FIFO,
} from './types.ts';
import type { Action } from './actions.ts';
import { applyAction, validateAction } from './actions.ts';
import { createRoutingState, type RoutingState, routingSystem } from './systems/routing.ts';
import { powerSystem, waterSystem } from './systems/power.ts';
import { thermalSystem } from './systems/thermal.ts';
import { livenessSystem } from './systems/liveness.ts';
import { servicesSystem, type FlowPool, createFlowPool } from './systems/services.ts';
import { trustSystem } from './systems/trust.ts';
import { consensusSystem } from './systems/consensus.ts';
import { hazardSystem, eventSystem } from './systems/hazards.ts';
import { crewSystem } from './systems/crews.ts';
import { incidentSystem } from './systems/incidents.ts';
import { objectiveSystem, createObjectiveStates, type ObjectiveState } from './systems/objectives.ts';

export interface SimEvent {
  type:
    | 'incident' | 'resolved' | 'escalated' | 'combo' | 'repaired' | 'trip' | 'event' | 'forecast'
    | 'action' | 'reject' | 'crewArrived' | 'message' | 'won' | 'lost' | 'prevented' | 'stabilized' | 'objective';
  ref?: Ref;
  n?: number;
  sev?: number;
  id?: number;
  text?: string;
  player?: number;
  kind?: string;
}

export interface TimedAction {
  tick: number;
  action: Action;
}

export interface SimOptions {
  params?: Partial<SimParams>;
  registry?: Registry;
}

export class Sim {
  readonly def: ScenarioDef;
  readonly reg: Registry;
  readonly params: SimParams;
  readonly dt: number;

  tick = 0;
  status: GameStatus = 'running';
  endReason = '';
  rng: Rng;

  nodes: NodeState[] = [];
  types: InfraType[] = [];
  units: UnitState[] = [];
  links: LinkState[] = [];
  kinds: LinkKind[] = [];
  crews: CrewState[] = [];

  readonly nodeIndex = new Map<string, number>();
  readonly linkIndex = new Map<string, number>();
  adj: Record<Medium, number[][]> = { power: [], data: [], coolant: [], water: [] };
  consumers: number[] = [];
  clockNodes: number[] = [];
  physicalNodes: number[] = [];
  svcPresent = new Set<string>();
  mech: Set<string>;
  auto: Set<string>;
  clusters = new Map<string, number[]>();
  events: EventDef[];

  budget: number;
  trust = 100;
  activeEvents: ActiveEvent[] = [];
  eventCursor = 0;
  forecastCursor = 0;
  incidents = new Map<number, Incident>();
  history: Incident[] = [];
  nextIncidentId = 1;
  score: ScoreState;
  objectives: ObjectiveState[];
  /** feedback events for presentation; drained by the client */
  out: SimEvent[] = [];
  /** actions waiting for their execution tick */
  pending: TimedAction[] = [];
  /** every applied action, for replays */
  log: TimedAction[] = [];
  /** recent root fixes, for combo tracking */
  fixes: { ref: Ref; tick: number; n: number; player: number }[] = [];
  /** soft claims to avoid teammates undoing each other's work */
  claims = new Map<Ref, { p: number; until: number }>();
  /** last action tick per entity (prevention credit) */
  touched = new Map<Ref, number>();
  routing: RoutingState;
  flows: FlowPool;
  /** collapse timers per power component root */
  collapse = new Map<number, number>();
  /** nominal (failure-free) power parent for blame tracing */
  powerParent: Int32Array = new Int32Array(0);
  powerParentLink: Int32Array = new Int32Array(0);
  /** smoothed average happiness, for presentation */
  avgHappy = 1;
  stableTicks = 0;
  adaptiveLevel = 0;
  /** election timers per database cluster */
  elections: Record<string, number> = {};
  /** which scheduled events have had their forecast announced */
  forecasted: number[] = [];
  /** director state for endless / adaptive play */
  director = { next: 30, intensity: 1, count: 0 };

  constructor(def: ScenarioDef, opts: SimOptions = {}) {
    this.def = def;
    this.reg = opts.registry ?? registry();
    this.params = { ...defaultParams(), ...(opts.params ?? {}) };
    this.dt = 1 / this.params.tickRate;
    this.rng = new Rng(seedFrom(def.seed, def.id, 'sim'));
    this.mech = new Set(def.mechanics);
    this.auto = new Set(def.automation);
    this.events = [...def.events].sort((a, b) => a.t - b.t);
    this.budget = Math.round(def.budget * this.params.budgetMult);
    this.score = {
      servedWeighted: 0, demandWeighted: 0, uptimeSamples: 0, actions: 0, rootActions: 0, symptomActions: 0,
      dispatches: 0, budgetSpent: 0, prevented: 0, failures: 0, combos: 0, bestCombo: 0, comboPoints: 0,
      mttrSum: 0, mttrCount: 0, priorityBreachTime: 0, outageSeconds: 0,
    };
    this.build();
    this.routing = createRoutingState(this);
    this.flows = createFlowPool();
    this.objectives = createObjectiveStates(this);
    this.prime();
  }

  /**
   * Replace this sim's dynamic state with another sim's, in place, so that
   * holders of this object (renderer, HUD) keep a valid reference. The
   * definition, params and registry of this sim are kept.
   */
  adopt(o: Sim): void {
    const keep = new Set(['def', 'reg', 'params', 'dt']);
    for (const k of Object.keys(o)) if (!keep.has(k)) (this as any)[k] = (o as any)[k];
  }

  get time(): number {
    return this.tick * this.dt;
  }

  /** in-game hour of day */
  hour(): number {
    return this.def.startHour + (this.time / this.def.dayLength) * 24;
  }

  has(mechanic: string): boolean {
    return this.mech.has(mechanic);
  }

  node(id: string): NodeState {
    const i = this.nodeIndex.get(id);
    if (i === undefined) throw new Error(`no node '${id}'`);
    return this.nodes[i]!;
  }

  link(id: string): LinkState {
    const i = this.linkIndex.get(id);
    if (i === undefined) throw new Error(`no link '${id}'`);
    return this.links[i]!;
  }

  refName(r: Ref): string {
    if (r === NONE) return '—';
    if (r >= LINK_BASE) {
      const l = this.links[r - LINK_BASE];
      if (!l) return '?';
      return `${this.kinds[l.i]!.name} ${this.nodes[l.a]!.name}–${this.nodes[l.b]!.name}`;
    }
    return this.nodes[r]?.name ?? '?';
  }

  refPos(r: Ref): { x: number; y: number } {
    if (r >= LINK_BASE) {
      const l = this.links[r - LINK_BASE]!;
      const a = this.nodes[l.a]!;
      const b = this.nodes[l.b]!;
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
    const n = this.nodes[r]!;
    return { x: n.x, y: n.y };
  }

  emit(e: SimEvent): void {
    this.out.push(e);
    if (this.out.length > 600) this.out.splice(0, this.out.length - 400);
  }

  drain(): SimEvent[] {
    const o = this.out;
    this.out = [];
    return o;
  }

  eventActive(kind: string, region: number): ActiveEvent | null {
    for (const e of this.activeEvents) {
      if (e.kind === kind && (e.region < 0 || region < 0 || e.region === region)) return e;
    }
    return null;
  }

  /* ---------------------------------------------------------------- */
  /* World construction                                               */
  /* ---------------------------------------------------------------- */

  private build(): void {
    const def = this.def;
    const p = this.params;
    const buildRng = new Rng(seedFrom(def.seed, def.id, 'build'));
    def.nodes.forEach((nd, i) => {
      const t = this.reg.type(nd.type);
      if (this.nodeIndex.has(nd.id)) throw new Error(`duplicate node id '${nd.id}'`);
      this.nodeIndex.set(nd.id, i);
      this.types.push(t);
      const isClock = !!t.clock;
      const n: NodeState = {
        i, id: nd.id, t: nd.type, x: nd.x, y: nd.y, reg: nd.region ?? 0, name: nd.name ?? `${t.short}-${i}`,
        scale: nd.scale ?? 1, perf: nd.perf ?? 1, biz: nd.biz ?? 0.3, on: !nd.off, hp: nd.hp ?? 1, wear: nd.wear ?? 0, faults: 0,
        alive: true, pwr: 1, pDemand: 0, prio: nd.prio ?? (t.id === 'hospital' ? 2 : 1), outage: 0, cold: 0,
        ups: p.noBackup ? 0 : (t.power?.ups ?? 0),
        gOut: 0, gState: t.gen ? 2 : 0, gTimer: 0,
        soc: t.gen?.storage ? (nd.soc ?? 0.7) * t.gen.storage : 0,
        fuel: t.gen?.fuel ? (nd.fuel ?? 1) * t.gen.fuel : 0,
        freq: 1, temp: 0.35, coolNeed: 0, coolGot: 0, cpuUse: 0, mem: 0.1, gc: 0, gcDuty: 0, boot: 0,
        skew: 0, drift: isClock ? (nd.drift ?? (buildRng.float() - 0.5) * 0.05) : 0, timeQ: 1,
        certExp: nd.certExp ?? 1e9, issuer: -1, revoked: false, telem: 0, qual: 1, load: 0,
        sat: (t.consumes ?? []).map(() => 1), happy: 1, blame: NONE, reason: Reason.None, crew: -1,
        throttle: 1, units: [], corrupt: 0, journalFill: 0, scadaQ: 1, garbage: 0, tsrc: -1, xload: 0, theta: 0, renew: 0, scrub: 0,
        since: 0, waterQ: 1,
      };
      if (t.gen?.kind === 'genset') n.gState = 0;
      if (nd.off && t.gen) n.gState = 0;
      if (nd.hp !== undefined && nd.hp <= 0.05) n.faults |= 1;
      this.nodes.push(n);
      if (t.consumes) this.consumers.push(i);
      if (t.clock) this.clockNodes.push(i);
      if (t.physical) this.physicalNodes.push(i);
      for (const b of t.builtin ?? []) this.addUnit(i, b.svc, b.cap * (nd.scale ?? 1), '', !!b.standalone, false, b.policy ?? FIFO);
      for (const u of nd.units ?? []) {
        if (!t.compute) throw new Error(`node '${nd.id}' of type '${t.id}' cannot host units`);
        const k = this.addUnit(i, u.svc, u.cap ?? 0, u.cluster ?? '', false, true, FIFO);
        if (u.keyAge) this.units[k]!.keyAge = Math.max(0, Math.min(0.99, u.keyAge));
      }
    });
    def.nodes.forEach((nd, i) => {
      if (nd.issuer) {
        const j = this.nodeIndex.get(nd.issuer);
        if (j === undefined) throw new Error(`node '${nd.id}' issuer '${nd.issuer}' missing`);
        this.nodes[i]!.issuer = j;
      }
    });
    for (const ld of def.links) this.addLink(ld.a, ld.b, ld.kind, ld.cap, ld.id, ld.srlg ?? '', ld.open ?? false, ld.hp ?? 1, 0);
    this.buildVirtualLinks();
    for (const u of this.units) this.svcPresent.add(u.svc);
    // crews
    const depots = this.nodes.filter((n) => this.types[n.i]!.depot);
    const count = Math.max(1, def.crews + p.crewDelta);
    for (let c = 0; c < count; c++) {
      const d = depots.length ? depots[c % depots.length]! : null;
      this.crews.push({
        i: c, x: d ? d.x + ((c % 3) - 1) * 14 : def.world.w / 2, y: d ? d.y + 26 : def.world.h / 2,
        depot: d ? d.i : -1, mode: CrewMode.Idle, target: NONE, task: '', progress: 0, need: 0, owner: -1,
      });
    }
    this.computePowerParents();
  }

  addUnit(node: number, svc: string, cap: number, cluster: string, standalone: boolean, hosted: boolean, policy: 0 | 1): number {
    const s = this.reg.service(svc);
    const deps = s.deps.length;
    const u: UnitState = {
      i: this.units.length, svc, node, cluster, state: UnitRun.Running, timer: 0, capBase: cap, queue: 0, policy,
      demand: 0, prioDemand: 0, served: 0, q: 1, qs: 1, lat: 0, warm: 1, hit: svc === 'cache' ? 0.85 : 0, keyAge: 0,
      rotating: 0, handshake: 0, leak: 0, deadlock: false, mem: 0.05, role: 0, lag: 0, migrateTo: -1, share: 1, admit: 1,
      grace: s.deps.map((d) => d.grace ?? 0), depQ: new Array(deps).fill(1), standalone, hosted,
      leakRate: 0, qp: 1, wq: 1, cap: cap,
      blame: NONE, reason: Reason.None,
    };
    this.units.push(u);
    this.nodes[node]!.units.push(u.i);
    if (cluster) {
      const list = this.clusters.get(cluster) ?? [];
      list.push(u.i);
      this.clusters.set(cluster, list);
    }
    return u.i;
  }

  addLink(a: string, b: string, kind: string, cap: number | undefined, id: string | undefined, srlg: string, open: boolean, hp: number, virt: number): number {
    const ai = this.nodeIndex.get(a);
    const bi = this.nodeIndex.get(b);
    if (ai === undefined || bi === undefined) throw new Error(`link ${a}-${b}: missing endpoint`);
    const k = this.reg.link(kind);
    const A = this.nodes[ai]!;
    const B = this.nodes[bi]!;
    const len = dist(A.x, A.y, B.x, B.y);
    const j = this.links.length;
    const lid = id ?? `${a}~${b}~${kind}`;
    if (this.linkIndex.has(lid)) throw new Error(`duplicate link id '${lid}'`);
    const l: LinkState = {
      i: j, id: lid, k: kind, a: ai, b: bi, len,
      cap: (cap ?? k.cap) * (k.medium === 'data' ? this.params.linkCapMult : 1),
      lat: k.latBase + (k.latPerK * len) / 1000, hp, closed: !open, faults: hp <= 0.05 ? 1 : 0, alive: true,
      load: 0, util: 0, loss: 0, flow: 0, heat: 0, srlg, virt, fade: 0, crew: -1, blame: NONE, reason: Reason.None,
    };
    this.links.push(l);
    this.kinds.push(k);
    this.linkIndex.set(lid, j);
    const adj = this.adj[k.medium];
    while (adj.length < this.nodes.length) adj.push([]);
    adj[ai]!.push(j);
    adj[bi]!.push(j);
    for (const m of ['power', 'data', 'coolant', 'water'] as Medium[]) {
      while (this.adj[m].length < this.nodes.length) this.adj[m].push([]);
    }
    return j;
  }

  private buildVirtualLinks(): void {
    for (const m of ['power', 'data', 'coolant', 'water'] as Medium[]) {
      while (this.adj[m].length < this.nodes.length) this.adj[m].push([]);
    }
    const consumers = this.consumers.map((c) => this.nodes[c]!);
    this.nodes.forEach((n, i) => {
      const t = this.types[i]!;
      if (t.radio) {
        for (const c of consumers) {
          if (dist(n.x, n.y, c.x, c.y) <= t.radio.range) {
            this.addLink(n.id, c.id, t.radio.kind === 'cell' ? 'radio' : 'air', t.radio.cap, undefined, '', false, 1, t.radio.kind === 'cell' ? 1 : 3);
          }
        }
      }
    });
    const sats = this.nodes.filter((n) => this.types[n.i]!.sat);
    for (let a = 0; a < sats.length; a++) {
      for (let b = a + 1; b < sats.length; b++) {
        this.addLink(sats[a]!.id, sats[b]!.id, 'sat', this.types[sats[a]!.i]!.sat!.cap, undefined, '', false, 1, 2);
      }
    }
  }

  /** BFS from all generators over all power links (ignoring state) for blame tracing. */
  computePowerParents(): void {
    const N = this.nodes.length;
    this.powerParent = new Int32Array(N).fill(-1);
    this.powerParentLink = new Int32Array(N).fill(-1);
    const seen = new Uint8Array(N);
    const queue: number[] = [];
    for (let i = 0; i < N; i++) {
      if (this.types[i]!.gen && this.types[i]!.gen!.kind !== 'genset') {
        seen[i] = 1;
        queue.push(i);
      }
    }
    for (let h = 0; h < queue.length; h++) {
      const u = queue[h]!;
      const tu = this.types[u]!;
      // only conductors propagate
      if (h >= 0 && !(tu.gen || tu.hub)) continue;
      for (const j of this.adj.power[u]!) {
        const l = this.links[j]!;
        const v = l.a === u ? l.b : l.a;
        if (seen[v]) continue;
        seen[v] = 1;
        this.powerParent[v] = u;
        this.powerParentLink[v] = j;
        queue.push(v);
      }
    }
  }

  /** Settle the initial state so a level starts from steady operation. */
  private prime(): void {
    for (const n of this.nodes) {
      const g = this.types[n.i]!.gen;
      if (g && n.gState === 2 && (g.kind === 'plant' || g.kind === 'hydro')) n.gOut = g.cap * 0.6;
    }
    for (let k = 0; k < 3; k++) {
      powerSystem(this, true);
      livenessSystem(this);
      routingSystem(this, true);
      servicesSystem(this);
    }
    for (const c of this.consumers) {
      const n = this.nodes[c]!;
      n.sat.fill(1);
      n.happy = 1;
    }
    for (const u of this.units) u.queue = 0;
    this.out.length = 0;
  }

  /* ---------------------------------------------------------------- */
  /* Actions                                                          */
  /* ---------------------------------------------------------------- */

  /** Queue an action for a tick (defaults to the next tick). Returns a validation error or null. */
  queue(action: Action, tick = this.tick): string | null {
    const err = validateAction(this, action);
    if (err) return err;
    this.pending.push({ tick: Math.max(tick, this.tick), action });
    return null;
  }

  private applyPending(): void {
    if (!this.pending.length) return;
    const now: TimedAction[] = [];
    const later: TimedAction[] = [];
    for (const a of this.pending) (a.tick <= this.tick ? now : later).push(a);
    this.pending = later;
    for (const a of now) {
      const err = validateAction(this, a.action);
      if (err) {
        this.emit({ type: 'reject', text: err, player: a.action.p ?? 0 });
        continue;
      }
      applyAction(this, a.action);
      this.log.push({ tick: this.tick, action: a.action });
    }
  }

  /* ---------------------------------------------------------------- */
  /* Step                                                             */
  /* ---------------------------------------------------------------- */

  step(): void {
    if (this.status !== 'running') return;
    this.applyPending();
    eventSystem(this);
    hazardSystem(this);
    powerSystem(this, false);
    waterSystem(this);
    thermalSystem(this);
    livenessSystem(this);
    routingSystem(this, false);
    trustSystem(this);
    servicesSystem(this);
    consensusSystem(this);
    crewSystem(this);
    if (this.tick % 5 === 0) incidentSystem(this);
    objectiveSystem(this);
    this.tick++;
  }

  run(ticks: number): void {
    for (let i = 0; i < ticks && this.status === 'running'; i++) this.step();
  }

  get durationTicks(): number {
    return Math.round(this.def.duration * this.params.tickRate);
  }
}

export type { Action };
