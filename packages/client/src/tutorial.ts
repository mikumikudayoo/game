/**
 * Runs a scenario's tutorial steps. A step appears when its `when` condition
 * has happened, and finishes on its `until` condition. Steps teach by asking
 * for a real action in the live level; there are no separate quiz screens.
 */
import { NONE, type Ref, type Sim, type TutorialStep } from '@entropy/engine';

type Flag = 'incident' | 'selected' | 'dispatched' | 'repaired' | 'action' | 'event';

export interface CoachView {
  text: string;
  index: number;
  total: number;
  focus: Ref;
}

export class Tutorial {
  private k = 0;
  private activeAt = -1;
  private flags = new Map<Flag, number>();

  constructor(private steps: TutorialStep[], private sim: Sim) {}

  get done(): boolean {
    return this.k >= this.steps.length;
  }

  note(flag: Flag): void {
    this.flags.set(flag, this.sim.time);
  }

  skip(): void {
    this.k = this.steps.length;
  }

  private focusRef(step: TutorialStep): Ref {
    if (!step.focus) return NONE;
    const n = this.sim.nodeIndex.get(step.focus);
    if (n !== undefined) return n;
    const l = this.sim.linkIndex.get(step.focus);
    if (l !== undefined) return (1 << 20) + l;
    return NONE;
  }

  private when(step: TutorialStep): boolean {
    const now = this.sim.time;
    if (step.at !== undefined && now < step.at) return false;
    switch (step.when ?? 'start') {
      case 'start':
        return true;
      case 'incident':
        return this.sim.incidents.size > 0;
      case 'selected':
        return this.flags.has('selected');
      case 'dispatched':
        return this.flags.has('dispatched');
      case 'repaired':
        return this.flags.has('repaired');
      case 'event':
        return this.flags.has('event');
    }
  }

  private after(flag: Flag): boolean {
    const t = this.flags.get(flag);
    return t !== undefined && t >= this.activeAt;
  }

  update(selected: Ref): CoachView | null {
    while (this.k < this.steps.length) {
      const step = this.steps[this.k]!;
      if (this.activeAt < 0) {
        if (!this.when(step)) return null;
        this.activeAt = this.sim.time;
      }
      const focus = this.focusRef(step);
      let finished = false;
      switch (step.until ?? 'time') {
        case 'select':
          finished = focus !== NONE ? selected === focus : selected !== NONE;
          break;
        case 'dispatch':
          finished = this.after('dispatched');
          break;
        case 'repair':
          finished = this.after('repaired');
          break;
        case 'action':
          finished = this.after('action') || this.after('dispatched');
          break;
        case 'time':
          finished = this.sim.time - this.activeAt >= (step.dur ?? 5);
          break;
      }
      if (!finished) return { text: step.text, index: this.k, total: this.steps.length, focus };
      this.k++;
      this.activeAt = -1;
    }
    return null;
  }
}
