import { createGame, LINK_BASE, NONE, recordReplay, type Action, type ReplayData, type ScenarioDef, type Sim, type TimedAction } from '@entropy/engine';
import { Bot, CASUAL, EXPERT } from '@entropy/procgen';
import { LocalDriver } from './driver.ts';

export const CONTROLLERS = ['idle', 'casual', 'expert'] as const;
export type Controller = typeof CONTROLLERS[number];

/**
 * Generate reference actions through the same validated queue as local play.
 * Yield between batches so selecting another level can cancel preparation.
 * Looking ahead lets the camera show a decision before its original tick.
 */
export async function prepareRun(def: ScenarioDef, mods: string[], controller: Controller, signal?: AbortSignal): Promise<ReplayData> {
  const sim = createGame(def, mods);
  const player = new LocalDriver(sim);
  const bot = controller === 'idle' ? null : new Bot(sim, controller === 'casual' ? CASUAL : EXPERT);
  const every = Math.max(1, Math.round(sim.params.tickRate / 5));
  let slice = performance.now();
  while (sim.status === 'running') {
    if (sim.tick % every === 0 && bot) for (const action of bot.think()) player.issue(action);
    sim.step();
    sim.drain();
    if (sim.time > def.duration + 5) throw new Error('The campaign shift exceeded its duration.');
    if (sim.tick % 40 === 0 && performance.now() - slice >= 40) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      slice = performance.now();
    }
  }
  return recordReplay(sim, mods);
}

export function actionTarget(sim: Sim, action: Action): number {
  if ('target' in action) return action.target;
  if ('node' in action) return action.node;
  if ('link' in action) return LINK_BASE + action.link;
  if ('unit' in action) return sim.units[action.unit]!.node;
  if (action.t === 'build') return action.a;
  if (action.t === 'recall') return sim.crews[action.crew]!.target;
  return NONE;
}

export interface SpectatorView {
  select(action: Action): void;
  tap(action: Action): void;
  clear(): void;
}

/** Presentation is read-only. Commands always enter the validated local input queue at the recorded tick. */
export class SpectatorDriver extends LocalDriver {
  private index = 0;
  private selected = -1;
  private lastActionTick = -Infinity;

  constructor(sim: Sim, private commands: TimedAction[], private view: SpectatorView) {
    super(sim);
  }

  override issue(): string { return 'The reference controller is playing this shift.'; }

  protected override beforeStep(): void {
    const tick = this.sim.tick;
    let command = this.commands[this.index];
    while (command && command.tick === tick) {
      if (this.selected !== this.index) this.view.select(command.action);
      this.view.tap(command.action);
      const err = super.issue(command.action);
      if (err) throw new Error(`Reference input rejected at tick ${tick}: ${err}`);
      this.lastActionTick = tick;
      command = this.commands[++this.index];
    }
    if (command && command.tick - tick <= this.sim.params.tickRate * 0.7) {
      if (this.selected !== this.index) {
        this.view.select(command.action);
        this.selected = this.index;
      }
    } else if (this.selected >= 0 && tick - this.lastActionTick > this.sim.params.tickRate * 1.25) {
      this.view.clear();
      this.selected = -1;
    }
  }
}
