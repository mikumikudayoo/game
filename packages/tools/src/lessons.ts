/**
 * Lesson check for intro levels.
 *
 *   bun packages/tools/src/lessons.ts [--from 2] [--to 1000] [--json out.json]
 *
 * For every level that introduces a mechanic it builds the level as the
 * campaign would, runs the reference controller, and reports whether the
 * level actually teaches the new system:
 *
 *   fired     the lesson incidents are in the schedule
 *   evidence  during play, an incident's root cause was something the new
 *             mechanic explains (a reason code tied to it), or the controller
 *             used an action that belongs to it
 *   isolated  before the first lesson incident, nothing else went wrong
 *   won/lost  the controller wins; doing nothing loses
 *
 * A level that fails a check is a candidate for a handcrafted lesson.
 */
import { type Action, createGame, Reason, type Sim } from '@entropy/engine';
import { Bot, EXPERT, introducedAt, loadLevel, runBot } from '@entropy/procgen';

const args = process.argv.slice(2);
const opt = (name: string, d: number) => {
  const k = args.indexOf(`--${name}`);
  return k >= 0 ? Number(args[k + 1]) : d;
};

/** Reason codes that only the given mechanic explains. */
const REASONS: Record<string, Reason[]> = {
  basics: [Reason.LinkDown, Reason.HwFailure],
  trunks: [Reason.HwFailure, Reason.NoRoute, Reason.Congestion],
  cells: [Reason.HwFailure, Reason.Fade, Reason.Congestion],
  routing: [Reason.NoRoute, Reason.Congestion, Reason.LinkDown],
  web: [Reason.HwFailure, Reason.DepFailure],
  dns: [Reason.DepFailure, Reason.HwFailure],
  monitoring: [Reason.HwFailure],
  power: [Reason.NoPower, Reason.PowerDeficit, Reason.Tripped],
  storage: [Reason.PowerDeficit, Reason.NoPower, Reason.Tripped],
  shedding: [Reason.PowerDeficit, Reason.Brownout, Reason.Tripped],
  priority: [Reason.PowerDeficit, Reason.Tripped],
  backup: [Reason.NoPower, Reason.NoFuel, Reason.Tripped],
  flow: [Reason.Overload, Reason.Tripped, Reason.LinkDown],
  wear: [Reason.HwFailure],
  blackstart: [Reason.NoPower, Reason.Tripped, Reason.Starting],
  compute: [Reason.HwFailure, Reason.Overload, Reason.Crashed],
  cooling: [Reason.Overheat, Reason.NoCooling],
  queues: [Reason.Overload, Reason.Congestion],
  memory: [Reason.MemLeak, Reason.GcThrash, Reason.Crashed],
  virtualization: [Reason.MemLeak, Reason.Crashed, Reason.HwFailure],
  cache: [Reason.HwFailure, Reason.Overload, Reason.DepFailure],
  lb: [Reason.HwFailure, Reason.DepFailure, Reason.Overload],
  certs: [Reason.CertExpired, Reason.CertExpiring],
  auth: [Reason.DepFailure, Reason.HwFailure],
  keys: [Reason.KeyFatigue],
  chain: [Reason.ChainBroken],
  time: [Reason.ClockSkew],
  satellite: [Reason.SignalLost, Reason.HwFailure],
  broadcast: [Reason.HwFailure],
  consensus: [Reason.NoQuorum, Reason.Election],
  replication: [Reason.Stale, Reason.NoQuorum, Reason.Election],
  deadlock: [Reason.Deadlock],
  integrity: [Reason.Corruption],
  scada: [Reason.HwFailure],
  srlg: [Reason.LinkDown],
  water: [Reason.HwFailure, Reason.NoPower],
  international: [Reason.LinkDown, Reason.HwFailure],
};

/** Action types and crew tasks that belong to a mechanic. (Leaders cannot be promoted by hand: the engine refuses it, so consensus and replication have none.) */
const ACTIONS: Record<string, string[]> = {
  power: ['start', 'reset'],
  storage: ['start', 'power'],
  shedding: ['priority', 'power'],
  priority: ['priority'],
  backup: ['task:refuel', 'start'],
  flow: ['breaker'],
  blackstart: ['start', 'task:start'],
  queues: ['policy', 'throttle'],
  memory: ['restart', 'kill'],
  virtualization: ['migrate', 'spawn'],
  certs: ['renew'],
  keys: ['rotate'],
  chain: ['task:ceremony'],
  consensus: [],
  replication: [],
  deadlock: ['kill'],
  integrity: ['scrub'],
  scada: ['task:switch:close', 'task:switch:open', 'task:start', 'task:reset'],
  monitoring: ['task:repair'],
};

interface Row {
  n: number;
  mechanics: string[];
  fired: boolean;
  evidence: boolean;
  isolated: boolean;
  expert: string;
  idle: string;
  firstLesson: number;
  notes: string[];
}

function actionKey(a: Action): string {
  return a.t === 'dispatch' ? `task:${a.task ?? 'repair'}` : a.t;
}

function check(n: number): Row {
  const def = loadLevel(n);
  const mech = introducedAt(n);
  const notes: string[] = [];
  const lessonTimes = def.events.filter((e) => e.kind !== 'message').map((e) => e.t);
  const firstLesson = lessonTimes.length ? Math.min(...lessonTimes) : Infinity;
  const reasons = new Set(mech.flatMap((m) => REASONS[m] ?? []));
  const acts = new Set(mech.flatMap((m) => ACTIONS[m] ?? []));
  const sim: Sim = createGame(def);
  const bot = new Bot(sim, EXPERT);
  const every = Math.max(1, Math.round(sim.params.tickRate / 5));
  let evidence = false;
  let early = 0;
  const limit = def.duration + 5;
  while (sim.status === 'running' && sim.time < limit) {
    if (sim.tick % every === 0) {
      for (const a of bot.think()) {
        if (acts.has(actionKey(a))) evidence = true;
        sim.queue(a);
      }
    }
    sim.step();
    sim.drain();
    for (const inc of sim.incidents.values()) {
      if (reasons.has(inc.rootReason)) evidence = true;
      if (sim.time < firstLesson - 0.5 && inc.sev >= 2) early++;
    }
  }
  const expert = sim.status;
  const idle = runBot(def, { apm: 0 }).status;
  if (!Number.isFinite(firstLesson)) notes.push('no incidents scheduled');
  if (early) notes.push(`${early} incident-ticks before the lesson`);
  return { n, mechanics: mech, fired: Number.isFinite(firstLesson), evidence, isolated: early === 0, expert, idle, firstLesson, notes };
}

const from = opt('from', 2);
const to = opt('to', 1000);
const rows: Row[] = [];
for (let n = from; n <= to; n++) {
  if (!introducedAt(n).length || n === 1) continue;
  const r = check(n);
  rows.push(r);
  const bad = !r.fired || !r.evidence || !r.isolated || r.expert !== 'won' || r.idle === 'won';
  console.log(`${bad ? 'LOOK' : 'ok  '} L${n} ${r.mechanics.join('+').padEnd(16)} fired=${r.fired ? 'y' : 'n'} evidence=${r.evidence ? 'y' : 'n'} isolated=${r.isolated ? 'y' : 'n'} expert=${r.expert} idle=${r.idle} first=${r.firstLesson}s ${r.notes.join('; ')}`);
}
const bad = rows.filter((r) => !r.fired || !r.evidence || !r.isolated || r.expert !== 'won' || r.idle === 'won');
console.log(`${rows.length - bad.length}/${rows.length} intro levels pass; look at: ${bad.map((r) => `${r.n}(${r.mechanics.join('+')})`).join(' ') || 'none'}`);
const out = args.indexOf('--json');
if (out >= 0) await Bun.write(args[out + 1]!, JSON.stringify(rows, null, 1));
