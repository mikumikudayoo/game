/**
 * Reference recovery controller.
 *
 * Plays a level through the same action API as a person: it reads incidents,
 * follows each one to its root cause, and fixes roots. It exists to answer
 * one question about generated content, "can this be won at all, and with
 * how much margin?", so it is a feasibility check, not a stand-in for
 * playtesting. A level the bot wins may still be unfun; a level it loses at
 * full speed with instant reactions is almost certainly unfair.
 *
 * The bot reads simulation state directly (it cannot misread a stale
 * telemetry panel), but it is rate-limited: a reaction delay before it acts
 * on a new root, and an action budget per minute.
 */
import {
  type Action,
  CrewMode,
  computeScore,
  createGame,
  LINK_BASE,
  NF,
  Reason,
  type Ref,
  type ScenarioDef,
  type Sim,
  type SimParams,
  suggestedActions,
  suggestedLinkActions,
  UnitRun,
  validateAction,
} from '@entropy/engine';

export interface BotOptions {
  /** seconds a root must be visible before the bot acts on it */
  reaction?: number;
  /** actions per minute */
  apm?: number;
  /** renew, rotate, refuel and patch worn equipment before it fails */
  preventive?: boolean;
  /** stop after this many seconds (endless levels) */
  limit?: number;
  mods?: string[];
  params?: Partial<SimParams>;
}

export interface BotResult {
  status: 'won' | 'lost' | 'running';
  reason: string;
  time: number;
  trust: number;
  minTrust: number;
  uptime: number;
  stars: number;
  score: number;
  actions: number;
  peakIncidents: number;
}

export const EXPERT: Required<Pick<BotOptions, 'reaction' | 'apm' | 'preventive'>> = { reaction: 0.6, apm: 90, preventive: true };
export const CASUAL: Required<Pick<BotOptions, 'reaction' | 'apm' | 'preventive'>> = { reaction: 2.5, apm: 30, preventive: false };

/** Order in which remote fixes are preferred when several apply. */
const PREFERRED = ['reset', 'start', 'kill', 'restart', 'renew', 'rotate', 'scrub', 'repair', 'refuel', 'power', 'ceremony'];

export class Bot {
  private seen = new Map<Ref, number>();
  private tokens: number;
  private lastTick = 0;
  /** refs the bot already acted on, with the tick, to avoid repeating itself */
  private acted = new Map<string, number>();
  actions = 0;

  constructor(private sim: Sim, private o: Required<Pick<BotOptions, 'reaction' | 'apm' | 'preventive'>>) {
    this.tokens = o.apm > 0 ? 2 : 0;
  }

  private ok(a: Action): boolean {
    return validateAction(this.sim, a) === null;
  }

  private key(a: Action): string {
    return JSON.stringify(a);
  }

  /** Issue an action if allowed by the rate limit and not repeated too soon. */
  private emit(out: Action[], a: Action, cooldown = 4): boolean {
    if (this.tokens < 1) return false;
    if (!this.ok(a)) return false;
    const k = this.key(a);
    const last = this.acted.get(k);
    if (last !== undefined && this.sim.tick - last < cooldown * this.sim.params.tickRate) return false;
    this.acted.set(k, this.sim.tick);
    this.tokens -= 1;
    this.actions++;
    out.push(a);
    return true;
  }

  private crewOn(ref: Ref): boolean {
    for (const c of this.sim.crews) if (c.mode !== CrewMode.Idle && c.mode !== CrewMode.Return && c.target === ref) return true;
    if (ref >= LINK_BASE) return this.sim.links[ref - LINK_BASE]!.crew >= 0;
    return this.sim.nodes[ref]!.crew >= 0;
  }

  private freeCrews(): number {
    let k = 0;
    for (const c of this.sim.crews) if (c.mode === CrewMode.Idle || c.mode === CrewMode.Return) k++;
    return k;
  }

  /** Decide this tick's actions. Call once per tick or less often. */
  think(): Action[] {
    const s = this.sim;
    const dt = (s.tick - this.lastTick) / s.params.tickRate;
    this.lastTick = s.tick;
    this.tokens = Math.min(3, this.tokens + (dt * this.o.apm) / 60);
    const out: Action[] = [];
    if (this.tokens >= 1) this.pursueGoals(out);
    // roots, weighted by how much they break
    const weight = new Map<Ref, number>();
    for (const inc of s.incidents.values()) {
      const r = inc.root >= 0 ? inc.root : inc.target;
      weight.set(r, (weight.get(r) ?? 0) + inc.sev * (inc.target === r ? 2 : 1));
    }
    for (const r of [...this.seen.keys()]) if (!weight.has(r)) this.seen.delete(r);
    for (const r of weight.keys()) if (!this.seen.has(r)) this.seen.set(r, s.tick);
    const ready = [...weight.entries()]
      .filter(([r]) => s.tick - this.seen.get(r)! >= this.o.reaction * s.params.tickRate)
      .sort((a, b) => b[1] - a[1]);
    for (const [r] of ready) {
      if (this.tokens < 1) break;
      if (r >= LINK_BASE) this.fixLink(out, r - LINK_BASE);
      else this.fixNode(out, r);
    }
    if (this.o.preventive && this.tokens >= 1) this.prevent(out);
    return out;
  }

  /** Read the same named recovery contracts that the HUD shows a player. */
  private pursueGoals(out: Action[]): void {
    const s = this.sim;
    for (const o of s.objectives) {
      const d = o.def;
      if (o.done || o.failed || !o.primary) continue;
      if (d.kind === 'renew' && s.time >= this.o.reaction) {
        for (const id of d.nodes) {
          const i = s.nodeIndex.get(id);
          if (i !== undefined && s.nodes[i]!.certExp - s.time < 40) this.emit(out, { t: 'renew', node: i }, 20);
        }
      }
      if (d.kind !== 'recover' || s.time < d.after + this.o.reaction) continue;
      if (d.condition === 'line') {
        const j = s.linkIndex.get(d.target);
        if (j !== undefined) this.fixLink(out, j);
        continue;
      }
      const i = s.nodeIndex.get(d.target);
      if (i === undefined) continue;
      if (d.condition === 'workload') {
        if (s.units.some(u => u.migrateTo === i && u.svc === d.svc)) continue;
        for (const u of s.units) {
          if (u.svc !== d.svc) continue;
          const option = suggestedActions(s, u.node).find(c => c.action?.t === 'migrate' && c.action.to === i && !c.reason);
          if (option?.action && this.emit(out, option.action)) break;
        }
        continue;
      }
      const options = suggestedActions(s, i);
      if (d.condition === 'freshKey') {
        const option = options.find(c => c.action?.t === 'rotate' && !c.reason && s.units[c.action.unit]!.svc === d.svc);
        if (option?.action) this.emit(out, option.action, 15);
      } else if (d.condition === 'shed' || d.condition === 'priority' || d.condition === 'queue') {
        const opt = options.find(c => !c.reason && (d.condition === 'queue' ? c.action?.t === 'policy' && c.action.policy === 1 :
          c.action?.t === 'priority' && c.action.level === (d.condition === 'priority' ? 2 : 0)));
        if (opt?.action) this.emit(out, opt.action);
      } else this.fixNode(out, i);
    }
  }

  private fixLink(out: Action[], j: number): void {
    const s = this.sim;
    if (!s.kinds[j]!.physical) return;
    const ref = LINK_BASE + j;
    for (const c of suggestedLinkActions(s, j)) {
      if (!c.hot || c.reason) continue;
      if (c.action.t === 'dispatch' && this.crewOn(ref)) continue;
      // a line that tripped on overload trips again at once; give it a pause between tries
      if (this.emit(out, c.action, c.id === 'breaker' ? 8 : 4)) return;
    }
  }

  private fixNode(out: Action[], i: number): void {
    const s = this.sim;
    const n = s.nodes[i]!;
    const t = s.types[i]!;
    // a plant that cannot crank on a dead grid: start the black-start units first
    if (t.gen && n.reason === Reason.NoPower && s.has('blackstart') && !t.gen.blackStart && t.gen.kind !== 'genset') {
      if (this.startGenerators(out, true)) return;
    }
    const cands = suggestedActions(s, i).filter((c) => c.action && c.hot && !c.reason);
    cands.sort((a, b) => rank(a.id) - rank(b.id));
    for (const c of cands) {
      const a = c.action!;
      if (a.t === 'dispatch' && this.crewOn(a.target)) continue;
      // starting a plant that will fail for lack of grid power just wastes the attempt
      if (a.t === 'start' && t.gen && s.has('blackstart') && !t.gen.blackStart && t.gen.kind !== 'genset' && n.pwr < 0.8) continue;
      // never switch equipment off to fix it; switching back on is fine
      if (a.t === 'power' && !a.on) continue;
      if (this.emit(out, a)) return;
    }
    // causes without a dedicated hot action
    switch (n.reason) {
      case Reason.GcThrash:
      case Reason.MemLeak: {
        let worst = -1;
        let wl = 0.1;
        for (const u of n.units) {
          const unit = s.units[u]!;
          if (unit.leak > wl && unit.state === UnitRun.Running) {
            wl = unit.leak;
            worst = u;
          }
        }
        if (worst >= 0) this.emit(out, { t: 'restart', unit: worst }, 10);
        else if (t.rebootTime) this.emit(out, { t: 'reboot', node: i }, 15);
        return;
      }
      case Reason.Brownout:
      case Reason.PowerDeficit:
      case Reason.NoPower:
        this.startGenerators(out);
        return;
      case Reason.Overload:
        if (s.has('queues')) {
          for (const u of n.units) {
            const unit = s.units[u]!;
            if (s.reg.service(unit.svc).kind === 'request' && unit.policy === 0 && unit.q < 0.6) {
              if (this.emit(out, { t: 'policy', unit: u, policy: 1 }, 20)) return;
            }
          }
        }
        return;
    }
    // a broken physical thing with nothing better to do: send a crew
    if (t.physical && (n.hp < 0.6 || n.faults & (NF.HW | NF.TRIPPED)) && !this.crewOn(i)) {
      this.emit(out, { t: 'dispatch', target: i, task: 'repair' });
    }
  }

  /** Start idle generators; with `blackOnly`, only those that can start a dead grid. */
  private startGenerators(out: Action[], blackOnly = false): boolean {
    const s = this.sim;
    for (let g = 0; g < s.nodes.length; g++) {
      const t = s.types[g]!;
      if (!t.gen) continue;
      if (blackOnly && !t.gen.blackStart) continue;
      // backup gensets start and stop themselves once backup automation is in play
      if (t.gen.kind === 'genset' && s.has('backup')) continue;
      for (const c of suggestedActions(s, g)) {
        if (c.id === 'start' && c.action && !c.reason) {
          if (c.action.t === 'dispatch' && this.crewOn(g)) continue;
          if (this.emit(out, c.action, 10)) return true;
        }
      }
    }
    return false;
  }

  private prevent(out: Action[]): void {
    const s = this.sim;
    const free = this.freeCrews();
    for (let i = 0; i < s.nodes.length && this.tokens >= 1; i++) {
      const n = s.nodes[i]!;
      const t = s.types[i]!;
      if (s.has('certs') && n.certExp - s.time < 35 && n.certExp - s.time > -999) {
        this.emit(out, { t: 'renew', node: i }, 20);
      }
      if (s.has('keys')) {
        for (const u of n.units) if (s.units[u]!.keyAge > 0.78) this.emit(out, { t: 'rotate', unit: u }, 15);
      }
      if (t.gen?.fuel && n.fuel < t.gen.fuel * n.scale * 0.3 && free > 0 && !this.crewOn(i)) {
        this.emit(out, { t: 'dispatch', target: i, task: 'refuel' }, 20);
      }
      if (t.physical && n.hp < 0.55 && free > 1 && !this.crewOn(i)) {
        this.emit(out, { t: 'dispatch', target: i, task: 'repair' }, 20);
      }
      if (s.has('integrity') && n.corrupt > 0.15) this.emit(out, { t: 'scrub', node: i }, 15);
    }
  }
}

function rank(id: string): number {
  const base = id.replace(/\d+$/, '');
  const k = PREFERRED.indexOf(base);
  return k < 0 ? PREFERRED.length : k;
}

/** Play a level to the end with the reference controller. */
export function runBot(def: ScenarioDef, opts: BotOptions = {}): BotResult {
  const sim = createGame(def, opts.mods ?? [], opts.params ?? {});
  const bot = new Bot(sim, { reaction: opts.reaction ?? EXPERT.reaction, apm: opts.apm ?? EXPERT.apm, preventive: opts.preventive ?? EXPERT.preventive });
  const limit = opts.limit ?? (def.duration > 0 ? def.duration + 5 : 300);
  const every = Math.max(1, Math.round(sim.params.tickRate / 5));
  let peak = 0;
  let minTrust = sim.trust;
  while (sim.status === 'running' && sim.time < limit) {
    if (opts.apm !== 0 && sim.tick % every === 0) for (const a of bot.think()) sim.queue(a);
    sim.step();
    sim.drain();
    if (sim.incidents.size > peak) peak = sim.incidents.size;
    if (sim.trust < minTrust) minTrust = sim.trust;
  }
  const sc = computeScore(sim);
  return {
    status: sim.status === 'won' || sim.status === 'lost' ? sim.status : 'running',
    reason: sim.endReason ?? '',
    time: Math.round(sim.time * 10) / 10,
    trust: Math.round(sim.trust),
    minTrust: Math.round(minTrust),
    uptime: Math.round(sc.uptime * 1000) / 1000,
    stars: sc.stars,
    score: sc.total,
    actions: sim.log.length,
    peakIncidents: peak,
  };
}
