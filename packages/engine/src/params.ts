/**
 * Tunable simulation constants. Modifiers adjust these; scenarios never
 * change code paths, only numbers, so every combination stays deterministic.
 */
export interface SimParams {
  /** ticks per second of game time (fixed) */
  tickRate: number;
  /** hardware hazard multiplier (Obsolete Hardware) */
  hazardMult: number;
  /** strength of cascading behaviour: overload trip speed, cold-load pickup (Domino Effect) */
  cascadeMult: number;
  /** demand multiplier (Rush Hour) */
  demandMult: number;
  crewSpeed: number;
  crewDelta: number;
  budgetMult: number;
  incomeMult: number;
  /** repair time multiplier */
  repairMult: number;
  /** seconds a crew waits on site for permits before work starts (Bureaucracy) */
  permitDelay: number;
  /** allowed relative clock skew for secure connections (seconds) */
  replayWindow: number;
  /** certificate lifetime when renewed (seconds) */
  certLifetime: number;
  /** key fatigue accumulation per served request */
  keyRate: number;
  /** retry amplification factor on failed requests */
  retryMult: number;
  /** fraction of hardware failures that leave permanent damage (Permanent Damage) */
  permanentDamage: number;
  /** public trust drain multiplier */
  pressureMult: number;
  /** compound incident multiplier used by director (Murphy's Law) */
  compoundMult: number;
  /** disables UPS/backup batteries (No Redundancy) */
  noBackup: boolean;
  /** additional secure services (Trust Nobody): every app hop also needs auth */
  strictTrust: boolean;
  /** adaptive director escalation (Entropy Incarnate) */
  adaptive: boolean;
  /** clock drift multiplier */
  driftMult: number;
  /** memory leak / garbage multiplier */
  memMult: number;
  /** cooling efficiency multiplier */
  coolMult: number;
  /** generation capacity multiplier */
  genMult: number;
  /** link capacity multiplier */
  linkCapMult: number;
  /** weather severity multiplier */
  weatherMult: number;
  /** hint level override: 0 full, 1 partial, 2 none, -1 scenario default */
  hintOverride: number;
  /** telemetry delay seconds (Information Decay, client-side presentation) */
  telemetryDelay: number;
  /** telemetry noise amplitude 0..1 (client-side presentation) */
  telemetryNoise: number;
  /** no checkpoints / assists (Iron Operator) */
  iron: boolean;
  /** health-check interval seconds for load balancers */
  healthInterval: number;
  /** election timeout seconds */
  electionTime: number;
  /** auto-restart crashed processes after seconds (0 = off) */
  supervisorDelay: number;
  /** sandbox: trust cannot end the run, and the player may inject events */
  sandbox: boolean;
  /** players sharing this simulation (co-op); 1 for single player */
  players: number;
  /** co-op only: extra faults per second on top of the scenario (0 for single player) */
  coopRate: number;
}

export function defaultParams(): SimParams {
  return {
    tickRate: 20,
    hazardMult: 1,
    cascadeMult: 1,
    demandMult: 1,
    crewSpeed: 150,
    crewDelta: 0,
    budgetMult: 1,
    incomeMult: 1,
    repairMult: 1,
    permitDelay: 0,
    replayWindow: 2.5,
    certLifetime: 240,
    keyRate: 1 / 5200,
    retryMult: 1,
    permanentDamage: 0,
    pressureMult: 1,
    compoundMult: 1,
    noBackup: false,
    strictTrust: false,
    adaptive: false,
    driftMult: 1,
    memMult: 1,
    coolMult: 1,
    genMult: 1,
    linkCapMult: 1,
    weatherMult: 1,
    hintOverride: -1,
    players: 1,
    coopRate: 0,
    telemetryDelay: 0,
    telemetryNoise: 0,
    iron: false,
    healthInterval: 2,
    electionTime: 3,
    supervisorDelay: 0,
    sandbox: false,
  };
}

/**
 * Co-op scaling for a team of `players` sharing one map. Every extra player
 * brings a crew and some budget, and the map gets more to do: extra faults
 * at about one per 45 s per extra player, and slightly faster wear. With one
 * player this returns the params unchanged, so single-player runs and their
 * replays are not affected.
 */
export function applyCoop(p: SimParams, players: number): SimParams {
  const n = Math.max(1, Math.min(8, Math.floor(players)));
  if (n === 1) return p;
  const extra = n - 1;
  return {
    ...p,
    players: n,
    crewDelta: p.crewDelta + extra,
    budgetMult: p.budgetMult * (1 + 0.3 * extra),
    hazardMult: p.hazardMult * (1 + 0.25 * extra),
    coopRate: 0.022 * extra,
  };
}
