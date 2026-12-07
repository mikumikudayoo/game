/**
 * Information Decay: the board shows equipment status as it was a few seconds
 * ago. The simulation itself is unaffected; only what the operator sees lags.
 */
import { linkStatus, nodeStatus, type Sim, type Status } from '@entropy/engine';

interface Frame {
  tick: number;
  node: Uint16Array;
  link: Uint16Array;
}

export class StatusDelay {
  private frames: Frame[] = [];
  private lastTick = -1;
  private lag: number;

  constructor(private sim: Sim, seconds: number) {
    this.lag = Math.round(seconds * sim.params.tickRate);
  }

  /** Forget recorded frames (after the sim is rewound). */
  reset(): void {
    this.frames = [];
    this.lastTick = -1;
  }

  record(): void {
    const s = this.sim;
    if (s.tick === this.lastTick) return;
    this.lastTick = s.tick;
    const node = new Uint16Array(s.nodes.length);
    const link = new Uint16Array(s.links.length);
    for (let i = 0; i < s.nodes.length; i++) {
      const st = nodeStatus(s, i);
      node[i] = st.sev * 256 + st.kind;
    }
    for (let j = 0; j < s.links.length; j++) {
      const st = linkStatus(s, j);
      link[j] = st.sev * 256 + st.kind;
    }
    this.frames.push({ tick: s.tick, node, link });
    while (this.frames.length && this.frames[0]!.tick < s.tick - this.lag - 2) this.frames.shift();
  }

  private frame(): Frame | null {
    const want = this.sim.tick - this.lag;
    let best: Frame | null = null;
    for (const f of this.frames) {
      if (f.tick <= want) best = f;
      else break;
    }
    return best ?? this.frames[0] ?? null;
  }

  node(i: number): Status {
    const f = this.frame();
    const v = f?.node[i] ?? 0;
    return { sev: v >> 8, kind: v & 255 };
  }

  link(j: number): Status {
    const f = this.frame();
    const v = f?.link[j] ?? 0;
    return { sev: v >> 8, kind: v & 255 };
  }

  get seconds(): number {
    return this.lag / this.sim.params.tickRate;
  }
}
