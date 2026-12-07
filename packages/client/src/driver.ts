/**
 * A driver advances the simulation and carries player actions into it.
 * Local play steps the sim on a fixed timestep with a speed multiplier.
 * Networked play (net.ts) steps only as far as the server has confirmed.
 */
import type { Action, Sim } from '@entropy/engine';
import type { Cursor, Ping } from '@entropy/render';

export interface Driver {
  readonly sim: Sim;
  readonly player: number;
  readonly canPause: boolean;
  readonly canSpeed: boolean;
  /** Validate and submit. Returns an error message or null. */
  issue(a: Action): string | null;
  /** Advance by wall-clock seconds. Returns the number of ticks stepped. */
  advance(frameDt: number, speed: number): number;
  /** interpolation factor between the last two ticks (0..1) */
  alpha(): number;
  cursors(): Cursor[];
  pings(): Ping[];
  sendPing?(p: Omit<Ping, 'age' | 'color'>): void;
  sendCursor?(x: number, y: number): void;
  status(): string | null;
  dispose(): void;
}

export class LocalDriver implements Driver {
  readonly player = 0;
  readonly canPause: boolean;
  readonly canSpeed: boolean;
  private acc = 0;
  private localPings: Ping[] = [];

  constructor(readonly sim: Sim, opts: { iron?: boolean; fixedSpeed?: boolean } = {}) {
    this.canPause = !opts.iron;
    this.canSpeed = !opts.fixedSpeed;
  }

  issue(a: Action): string | null {
    return this.sim.queue({ ...a, p: 0 });
  }

  /** Runs immediately before each fixed tick, independent of render frame rate. */
  protected beforeStep(): void {}

  advance(frameDt: number, speed: number): number {
    const dt = this.sim.dt;
    this.acc += Math.min(0.25, frameDt) * speed;
    let n = 0;
    // cap steps per frame so a slow device degrades to slow motion, not a freeze
    const max = Math.max(4, Math.ceil(speed * 3));
    while (this.acc >= dt && n < max && this.sim.status === 'running') {
      this.beforeStep();
      this.sim.step();
      this.acc -= dt;
      n++;
    }
    if (n === max) this.acc = Math.min(this.acc, dt);
    return n;
  }

  alpha(): number {
    return Math.min(1, this.acc / this.sim.dt);
  }

  cursors(): Cursor[] {
    return [];
  }

  pings(): Ping[] {
    return this.localPings;
  }

  status(): string | null {
    return null;
  }

  dispose(): void {}
}
