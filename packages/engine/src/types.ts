/**
 * Core data definitions shared by the engine, content, procedural generation,
 * renderer, client and server. Definitions (`*Def`) are static scenario data.
 * States (`*State`) are plain serializable objects mutated by the simulation.
 */

export type Domain = 'telecom' | 'network' | 'power' | 'compute' | 'trust' | 'distributed' | 'water' | 'ops';
export type Medium = 'power' | 'data' | 'coolant' | 'water';

export type Shape =
  | 'district' | 'hospital' | 'exchange' | 'toll' | 'tower' | 'dish' | 'broadcast' | 'eoc'
  | 'router' | 'ixp' | 'dns' | 'rootdns' | 'lb'
  | 'plant' | 'hydro' | 'solar' | 'wind' | 'battery' | 'substation' | 'genset' | 'scada'
  | 'server' | 'chiller' | 'storage'
  | 'ca' | 'rootca' | 'timesrv'
  | 'depot' | 'noc'
  | 'pump' | 'reservoir';

export type QueuePolicy = 0 | 1; // 0 FIFO, 1 LIFO
export const FIFO: QueuePolicy = 0;
export const LIFO: QueuePolicy = 1;

/** Entity reference: nodes are 0..LINK_BASE-1, links are LINK_BASE + linkIndex. */
export type Ref = number;
export const NONE: Ref = -1;
export const LINK_BASE = 1 << 20;
export const isLinkRef = (r: Ref): boolean => r >= LINK_BASE;
export const linkRef = (j: number): Ref => LINK_BASE + j;

/** Why something is impaired. Used for blame chains and incident labels. */
export enum Reason {
  None = 0,
  HwFailure,
  NoPower,
  PowerDeficit,
  Tripped,
  Overheat,
  NoCooling,
  Overload,
  Congestion,
  LinkDown,
  NoRoute,
  DepFailure,
  Deadlock,
  MemLeak,
  Crashed,
  GcThrash,
  CertExpired,
  ChainBroken,
  ClockSkew,
  KeyFatigue,
  NoQuorum,
  Election,
  Stale,
  NoFuel,
  Fade,
  Unmonitored,
  Rebooting,
  SwitchedOff,
  BreakerOpen,
  ColdStart,
  StorageFull,
  Corruption,
  NoControl,
  Brownout,
  Starting,
  SignalLost,
  CertExpiring,
}

export const REASON_LABEL: Record<number, string> = {
  0: 'nominal',
  1: 'hardware failure',
  2: 'no power',
  3: 'power deficit',
  4: 'protection tripped',
  5: 'overheating',
  6: 'cooling lost',
  7: 'overloaded',
  8: 'congested',
  9: 'link down',
  10: 'no route',
  11: 'dependency failing',
  12: 'deadlocked',
  13: 'memory leak',
  14: 'process crashed',
  15: 'garbage-collection thrash',
  16: 'certificate expired',
  17: 'trust chain broken',
  18: 'clock skew',
  19: 'key fatigue',
  20: 'quorum lost',
  21: 'leader election',
  22: 'stale replica',
  23: 'out of fuel',
  24: 'signal fade',
  25: 'unmonitored',
  26: 'rebooting',
  27: 'switched off',
  28: 'breaker open',
  29: 'cold start',
  30: 'storage full',
  31: 'data corruption',
  32: 'no SCADA control',
  33: 'brownout',
  34: 'starting up',
  35: 'satellite signal lost',
  36: 'certificate expiring soon',
};

/* ------------------------------------------------------------------ */
/* Registry definitions                                                */
/* ------------------------------------------------------------------ */

export type GenKind = 'plant' | 'hydro' | 'solar' | 'wind' | 'battery' | 'genset';

export interface BuiltinUnit {
  svc: string;
  cap: number;
  policy?: QueuePolicy;
  /** ignores the service's dependencies (a self-contained appliance) */
  standalone?: boolean;
}

export interface ConsumeDef {
  svc: string;
  /** demand per unit of population at demand curve 1.0 */
  base: number;
  /** only demanded while a matching event is active (e.g. 'alert' during storms) */
  during?: string;
}

export interface InfraType {
  id: string;
  domain: Domain;
  name: string;
  short: string;
  shape: Shape;
  desc: string;
  /** world-space radius for rendering and hit testing */
  r: number;
  physical: boolean;
  power?: { demand: number; ups?: number };
  gen?: {
    kind: GenKind;
    cap: number;
    /** fraction of cap per second */
    ramp: number;
    startTime: number;
    blackStart: boolean;
    /** battery: energy in cap-seconds */
    storage?: number;
    /** genset: fuel in seconds at full output */
    fuel?: number;
    /** fraction of cap drawn from grid while starting (non black-start) */
    aux?: number;
  };
  hub?: { cap: number };
  cooling?: { cap: number };
  heat?: { gen: number; mass: number; passive: number };
  water?: { source?: number; demand?: number; hub?: number };
  compute?: { cpu: number; slots: number };
  builtin?: BuiltinUnit[];
  consumes?: ConsumeDef[];
  radio?: { range: number; cap: number; kind: 'cell' | 'broadcast' };
  sat?: { cap: number };
  router?: { cap: number };
  clock?: boolean;
  cert?: boolean;
  /** remote control of this node requires the scada service */
  scada?: boolean;
  depot?: boolean;
  noc?: boolean;
  /** issues certificates (ca) — root CAs are offline and need crews */
  issuer?: 'root' | 'intermediate';
  /** relative hardware hazard */
  hazard: number;
  repairTime: number;
  rebootTime: number;
  /** consumer weight for scoring */
  weight?: number;
  mechanic: string;
  actions: string[];
}

export interface LinkKind {
  id: string;
  medium: Medium;
  name: string;
  cap: number;
  /** seconds of latency per 1000 world units */
  latPerK: number;
  latBase: number;
  physical: boolean;
  /** buildable by player: cost per 100 world units */
  buildCost?: number;
  maxLen?: number;
  mechanic: string;
  /** weather sensitivity 0..1 */
  weather?: number;
}

export interface DepDef {
  svc: string;
  /** dependent demand generated per unit served */
  frac: number;
  /** exponent-like weight of dependency quality on own quality (0..1) */
  weight: number;
  /** seconds of grace (cache TTL / holdover) before failure bites */
  grace?: number;
  mode?: 'nearest' | 'spread' | 'accelerate';
}

export interface ServiceDef {
  id: string;
  name: string;
  kind: 'request' | 'circuit';
  /** request timeout seconds */
  timeout: number;
  /** bandwidth units per demand unit */
  bw: number;
  deps: DepDef[];
  clientDeps: DepDef[];
  /** connection requires valid certificate, key and clock agreement */
  secure?: boolean;
  /** cpu cost per demand unit when hosted on a server */
  cpu: number;
  /** memory per queued demand unit */
  mem: number;
  /** write fraction (db) */
  writes?: number;
  mechanic: string;
  color: string;
}

/* ------------------------------------------------------------------ */
/* Scenario definitions                                                */
/* ------------------------------------------------------------------ */

export interface UnitDef {
  svc: string;
  cluster?: string;
  cap?: number;
  /** starting key wear 0..1 (key rotation lessons); default 0 */
  keyAge?: number;
}

export interface NodeDef {
  id: string;
  type: string;
  x: number;
  y: number;
  region?: number;
  name?: string;
  /** consumers: population scale; providers: capacity scale */
  scale?: number;
  /** newer hardware: multiplies router, substation and compute capacity, not size or power draw */
  perf?: number;
  /** consumers: 0 low, 1 normal, 2 critical */
  prio?: number;
  /** 0 residential .. 1 business */
  biz?: number;
  units?: UnitDef[];
  /** initial hp, wear, cert expiry (seconds), clock drift (s/s) */
  hp?: number;
  wear?: number;
  certExp?: number;
  issuer?: string;
  drift?: number;
  off?: boolean;
  fuel?: number;
  soc?: number;
}

export interface LinkDef {
  id?: string;
  a: string;
  b: string;
  kind: string;
  cap?: number;
  open?: boolean;
  hp?: number;
  /** shared risk link group: links in a group fail together */
  srlg?: string;
}

export interface RegionDef {
  id: number;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type EventDef =
  | { t: number; kind: 'cut'; link: string; warn?: number }
  | { t: number; kind: 'damage'; node: string; amount: number; warn?: number }
  | { t: number; kind: 'trip'; node: string }
  | { t: number; kind: 'storm'; region: number; dur: number; power: number; warn?: number }
  | { t: number; kind: 'heatwave'; region: number; dur: number; power: number; warn?: number }
  | { t: number; kind: 'surge'; region: number; dur: number; mult: number; svc?: string; warn?: number }
  | { t: number; kind: 'deploy'; node: string; svc?: string }
  | { t: number; kind: 'gpsLoss'; dur: number; warn?: number }
  | { t: number; kind: 'flare'; dur: number; power: number; warn?: number }
  | { t: number; kind: 'quake'; region: number; power: number }
  | { t: number; kind: 'revoke'; node: string }
  | { t: number; kind: 'srlgCut'; srlg: string }
  | { t: number; kind: 'corrupt'; node: string; amount: number }
  | { t: number; kind: 'leak'; node: string; rate: number }
  | { t: number; kind: 'message'; text: string; dur?: number };

export type EventKind = EventDef['kind'];

export type RecoveryCondition = 'online' | 'line' | 'generating' | 'freshKey' | 'cleanMemory' | 'workload' | 'integrity' | 'issuer' | 'shed' | 'priority' | 'queue' | 'unlocked' | 'majority';

export type ObjectiveDef =
  | { kind: 'recover'; target: string; condition: RecoveryCondition; after: number; svc?: string; primary?: boolean; label?: string }
  | { kind: 'uptime'; target: number; svc?: string; region?: number; primary?: boolean; label?: string }
  | { kind: 'restore'; what: 'power' | 'all'; by: number; after?: number; primary?: boolean; label?: string }
  | { kind: 'protect'; nodes: string[]; min: number; grace: number; primary?: boolean; label?: string }
  | { kind: 'renew'; nodes: string[]; by: number; primary?: boolean; label?: string }
  | { kind: 'budget'; max: number; primary?: boolean; label?: string }
  | { kind: 'noRootLoss'; primary?: boolean; label?: string }
  | { kind: 'quorum'; cluster: string; min: number; primary?: boolean; label?: string };

export interface TutorialStep {
  id: string;
  text: string;
  /** when to show: time (s) or condition */
  at?: number;
  when?: 'start' | 'incident' | 'selected' | 'dispatched' | 'repaired' | 'event';
  /** node/link id to point at */
  focus?: string;
  /** dismiss when this happens */
  until?: 'select' | 'dispatch' | 'repair' | 'action' | 'time';
  dur?: number;
}

export type HintLevel = 'full' | 'partial' | 'none';

export interface ScenarioDef {
  format: 1;
  id: string;
  title: string;
  brief: string;
  seed: number;
  contentVersion: number;
  genVersion?: number;
  chapter?: number;
  level?: number;
  difficulty?: number;
  world: { w: number; h: number };
  regions: RegionDef[];
  nodes: NodeDef[];
  links: LinkDef[];
  crews: number;
  budget: number;
  /** seconds */
  duration: number;
  dayLength: number;
  startHour: number;
  mechanics: string[];
  automation: string[];
  events: EventDef[];
  objectives: ObjectiveDef[];
  hints: HintLevel;
  tutorial?: TutorialStep[];
  modifiers?: string[];
  /** demand multiplier applied globally */
  demand?: number;
  /** public trust drain multiplier */
  pressure?: number;
  /** players (co-op scaling applied) */
  players?: number;
  /**
   * Uptime the reference controller reached on this level, recorded offline.
   * Star thresholds are set relative to it, so three stars means matching a
   * fast, accurate operator on this particular level.
   */
  par?: number;
  tags?: string[];
}

/* ------------------------------------------------------------------ */
/* Runtime state                                                       */
/* ------------------------------------------------------------------ */

export interface NodeState {
  i: number;
  id: string;
  t: string;
  x: number;
  y: number;
  reg: number;
  name: string;
  scale: number;
  biz: number;
  on: boolean;
  hp: number;
  wear: number;
  /** node fault bits, see NF */
  faults: number;
  alive: boolean;
  /** powered fraction this tick */
  pwr: number;
  pDemand: number;
  prio: number;
  outage: number;
  cold: number;
  ups: number;
  gOut: number;
  gState: number;
  gTimer: number;
  soc: number;
  fuel: number;
  freq: number;
  temp: number;
  coolNeed: number;
  coolGot: number;
  cpuUse: number;
  perf: number;
  mem: number;
  gc: number;
  /** fraction of recent time spent in GC pauses (smoothed over ~6 s) */
  gcDuty: number;
  boot: number;
  skew: number;
  drift: number;
  timeQ: number;
  certExp: number;
  issuer: number;
  revoked: boolean;
  telem: number;
  qual: number;
  load: number;
  /** per consumed service satisfaction, aligned with type.consumes */
  sat: number[];
  happy: number;
  blame: Ref;
  reason: number;
  crew: number;
  throttle: number;
  units: number[];
  corrupt: number;
  /** Fraction of storage occupied by journaled versions since the last scrub. */
  journalFill: number;
  scadaQ: number;
  garbage: number;
  /** node whose clock this node follows (time server reached) */
  tsrc: number;
  /** transit (router) utilisation */
  xload: number;
  /** DC power-flow voltage angle, warm-started across ticks */
  theta: number;
  /** seconds remaining of certificate renewal */
  renew: number;
  scrub: number;
  /** seconds since last state change (for rendering transitions) */
  since: number;
  waterQ: number;
}

/** node fault bits */
export const NF = {
  HW: 1,
  TRIPPED: 2,
  THERMAL: 4,
  NOFUEL: 8,
  /** destroyed: cannot be repaired (Permanent Damage) */
  DESTROYED: 16,
} as const;

export enum UnitRun {
  Running = 0,
  Starting = 1,
  Crashed = 2,
  Migrating = 3,
  Stopped = 4,
}

export interface UnitState {
  i: number;
  svc: string;
  node: number;
  cluster: string;
  state: UnitRun;
  timer: number;
  capBase: number;
  queue: number;
  policy: QueuePolicy;
  demand: number;
  prioDemand: number;
  served: number;
  q: number;
  /** quality smoothed over about a second, for incident detection */
  qs: number;
  lat: number;
  warm: number;
  hit: number;
  keyAge: number;
  rotating: number;
  handshake: number;
  leak: number;
  deadlock: boolean;
  mem: number;
  role: number;
  lag: number;
  migrateTo: number;
  share: number;
  admit: number;
  /** grace remaining for deps with grace (keyed by dep index) */
  grace: number[];
  depQ: number[];
  standalone: boolean;
  leakRate: number;
  /** quality for priority traffic */
  qp: number;
  /** write availability from consensus (db) */
  wq: number;
  /** cpu-derived capacity this tick */
  cap: number;
  /** true when hosted on a compute node (capacity comes from CPU share) */
  hosted: boolean;
  blame: Ref;
  reason: number;
}

export const LF = {
  CUT: 1,
  TRIPPED: 2,
} as const;

export interface LinkState {
  i: number;
  id: string;
  k: string;
  a: number;
  b: number;
  len: number;
  cap: number;
  lat: number;
  hp: number;
  closed: boolean;
  faults: number;
  alive: boolean;
  load: number;
  util: number;
  loss: number;
  flow: number;
  heat: number;
  srlg: string;
  /** 0 physical, 1 radio (cell), 2 satellite, 3 broadcast */
  virt: number;
  fade: number;
  crew: number;
  blame: Ref;
  reason: number;
}

export enum CrewMode {
  Idle = 0,
  Travel = 1,
  Work = 2,
  Return = 3,
}

export interface CrewState {
  i: number;
  x: number;
  y: number;
  depot: number;
  mode: CrewMode;
  target: Ref;
  task: string;
  progress: number;
  need: number;
  owner: number;
}

export interface ActiveEvent {
  kind: string;
  region: number;
  until: number;
  power: number;
  mult: number;
  svc: string;
  started: number;
}

export interface Incident {
  id: number;
  kind: number;
  target: Ref;
  sev: number;
  start: number;
  end: number;
  root: Ref;
  rootReason: number;
  /** set when the incident turned into a failure from a warning */
  escalated: boolean;
  /** resolved by a root fix (combo) */
  combo: number;
}

export interface ScoreState {
  servedWeighted: number;
  demandWeighted: number;
  uptimeSamples: number;
  actions: number;
  rootActions: number;
  symptomActions: number;
  dispatches: number;
  budgetSpent: number;
  prevented: number;
  failures: number;
  combos: number;
  bestCombo: number;
  comboPoints: number;
  mttrSum: number;
  mttrCount: number;
  priorityBreachTime: number;
  outageSeconds: number;
}

export type GameStatus = 'running' | 'won' | 'lost';
