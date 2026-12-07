/**
 * Wordless hints. When something is broken, nobody is working on it and the
 * player has not done anything for a while, the board points at it. Each
 * step starts only if the one before did not get a response, and everything
 * stops the moment the player selects or does something:
 *
 *   1. trace  a light runs from the broken service back along the blame chain
 *             to the root cause, the way the player should read the board
 *   2. tap    a ring closes in on the root cause, the way a finger would
 *   3. act    once the root is selected, its suggested action in the radial
 *             menu pulses
 *
 * There is no text. The delay grows with the campaign: a few seconds in the
 * first levels, longer later. With diagnosis hints set to "only for the
 * selection" the nudge only shows where the trouble is (a tap ring on the
 * broken thing) and leaves finding the cause to the player; with hints off
 * there are no nudges.
 *
 * Idle time is counted in real seconds while the game runs, so pausing to
 * think never triggers a nudge.
 */
import { CrewMode, NONE, type Ref, type ScenarioDef, type Sim, traceChain } from '@entropy/engine';

export type HintLevel = 'full' | 'partial' | 'none';

/** What the renderer draws; `age` is seconds since this animation cycle began. */
export interface NudgeView {
  kind: 'trace' | 'tap';
  /** symptom first, root cause last; a tap ring goes on the last entry */
  chain: Ref[];
  age: number;
}

/** Seconds of inactivity before the first step, by how far into the campaign a level is. */
export function nudgeDelay(def: ScenarioDef): number {
  const n = def.level ?? 0;
  if (def.tags?.includes('intro') || (n > 0 && n <= 10)) return 6;
  if (n > 0 && n <= 100) return 10;
  if (n > 0 && n <= 300) return 14;
  return 20;
}

/** seconds between the trace and the tap ring */
const TAP_AFTER = 5;
/** seconds the root may stay selected without an action before the action pulses */
const ACT_AFTER = 3;
const TRACE_CYCLE = 3.6;
const TAP_CYCLE = 2.4;

export class Nudger {
  private idle = 0;
  private selectedFor = 0;
  private lastSelected: Ref = NONE;
  private focus: { id: number; chain: Ref[] } | null = null;
  private cycleStart = 0;
  private stage: 'none' | 'trace' | 'tap' = 'none';
  /** the nudge to draw this frame, or null */
  view: NudgeView | null = null;
  /** true while the radial menu's suggested action should pulse */
  pulse = false;

  constructor(private sim: Sim, private delay: number) {}

  /** The player did something: start counting again. */
  touch(): void {
    this.idle = 0;
    this.selectedFor = 0;
    this.stage = 'none';
    this.view = null;
    this.pulse = false;
  }

  /**
   * Advance by `dt` real seconds. `running` is false while paused, in menus
   * or before the start card is dismissed.
   */
  update(dt: number, running: boolean, selected: Ref, hints: HintLevel): void {
    if (hints === 'none' || this.sim.status !== 'running') {
      this.touch();
      return;
    }
    if (selected !== this.lastSelected) {
      this.lastSelected = selected;
      this.touch();
    }
    if (!running) {
      // keep what is on screen but do not escalate
      if (this.view) this.view.age += dt;
      return;
    }
    const target = this.pick();
    if (!target) {
      this.touch();
      this.focus = null;
      return;
    }
    if (!this.focus || this.focus.id !== target.id) {
      // a different problem became the most pressing one: start over for it
      this.focus = target;
      this.stage = 'none';
      this.view = null;
    } else this.focus.chain = target.chain;
    this.idle += dt;
    const root = target.chain[target.chain.length - 1]!;

    // step 3: the root is selected but nothing happens
    if (hints === 'full' && selected === root) {
      this.selectedFor += dt;
      this.pulse = this.selectedFor >= ACT_AFTER;
      this.view = null;
      return;
    }
    this.pulse = false;
    if (selected !== NONE) {
      // the player is looking at something else; the selection's own blame chain is on screen
      this.view = null;
      return;
    }

    const want: 'none' | 'trace' | 'tap' =
      this.idle < this.delay ? 'none'
      : hints === 'partial' ? 'tap'
      : this.idle < this.delay + TAP_AFTER ? 'trace'
      : 'tap';
    if (want !== this.stage) {
      this.stage = want;
      this.cycleStart = this.idle;
    }
    if (want === 'none') {
      this.view = null;
      return;
    }
    const cycle = want === 'trace' ? TRACE_CYCLE : TAP_CYCLE;
    const age = (this.idle - this.cycleStart) % cycle;
    // partial hints only point at the broken thing itself, never at its cause
    const chain = hints === 'partial' ? [target.chain[0]!] : target.chain;
    this.view = { kind: want, chain, age };
  }

  /**
   * The most pressing problem nobody is handling: a failure (or a warning
   * that has lasted) whose root cause has no crew on the way or at work.
   * Incidents are grouped by root cause; the trace starts from the symptom
   * furthest from it, so it shows the whole way from effect to cause.
   */
  private pick(): { id: number; chain: Ref[] } | null {
    const sim = this.sim;
    const busy = new Set<Ref>();
    for (const c of sim.crews) if (c.mode === CrewMode.Travel || c.mode === CrewMode.Work) busy.add(c.target);
    const roots = new Map<Ref, { sev: number; start: number; targets: Ref[] }>();
    for (const inc of sim.incidents.values()) {
      if (inc.end >= 0) continue;
      const old = sim.time - inc.start > this.delay * 2;
      if (inc.sev < 2 && !old) continue;
      if (busy.has(inc.root) || busy.has(inc.target)) continue;
      const g = roots.get(inc.root);
      if (!g) roots.set(inc.root, { sev: inc.sev, start: inc.start, targets: [inc.target] });
      else {
        g.sev = Math.max(g.sev, inc.sev);
        g.start = Math.min(g.start, inc.start);
        g.targets.push(inc.target);
      }
    }
    let best: Ref = NONE;
    let bg: { sev: number; start: number; targets: Ref[] } | null = null;
    for (const [root, g] of roots) {
      if (!bg || g.sev > bg.sev || (g.sev === bg.sev && (g.start < bg.start || (g.start === bg.start && root < best)))) {
        best = root;
        bg = g;
      }
    }
    if (!bg) return null;
    let chain: Ref[] = [best];
    for (const t of bg.targets) {
      const c = traceChain(sim, t).chain;
      if (c.length > chain.length) chain = c;
    }
    return { id: best, chain };
  }
}
