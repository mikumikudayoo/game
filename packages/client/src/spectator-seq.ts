/**
 * Timing of the spectator's virtual cursor. Pure logic, counted in simulation
 * ticks, so the sequence is the same at every playback speed and while paused.
 *
 * One bot action plays as: move to the component (3 ticks), tap (1 tick, the
 * radial menu opens), menu with the chosen action highlighted (4 ticks), then
 * the action is applied. 8 ticks is 0.4 s at 1x.
 */
import type { Action, Ref } from '@entropy/engine';
import { NONE } from '@entropy/engine';

export const MOVE_TICKS = 3;
export const TAP_TICKS = 1;
export const MENU_TICKS = 4;
export const TOTAL_TICKS = MOVE_TICKS + TAP_TICKS + MENU_TICKS;

export type SeqPhase = 'move' | 'tap' | 'menu';

export interface SeqItem {
  ref: Ref;
  action: Action;
  /** index of the action in the radial menu, or -1 when the menu does not list it */
  hl: number;
  label: string;
  /** where the cursor came from */
  from: Ref;
  /** tick at which the move starts */
  start: number;
}

export interface SeqView {
  item: SeqItem | null;
  phase: SeqPhase | null;
  /** 0..1 progress inside the phase */
  p: number;
  /** ticks since the item started */
  elapsed: number;
  /** the component the cursor rests on when nothing is playing */
  rest: Ref;
}

/** Find the radial entry that matches a bot action (extra fields on the entry, such as a chosen crew, are ignored). */
export function matchAction(list: readonly { action: Action }[], a: Action): number {
  const strip = (x: object) => Object.entries(x).filter(([k]) => k !== 'p');
  const want = new Map(strip(a));
  let i = 0;
  for (const e of list.slice(0, 6)) {
    if (e.action.t === a.t && strip(e.action).every(([k, v]) => k === 'crew' || JSON.stringify(want.get(k)) === JSON.stringify(v))) return i;
    i++;
  }
  return -1;
}

export class CursorSequence {
  private q: SeqItem[] = [];
  private tail = -Infinity;
  private lastPushed: Ref = NONE;
  private rest: Ref = NONE;

  get pending(): readonly SeqItem[] {
    return this.q;
  }

  /** Queue an action seen at `tick`. It starts when the previous one is done. */
  push(tick: number, ref: Ref, action: Action, hl: number, label: string): SeqItem {
    const start = Math.max(tick, this.tail);
    const item: SeqItem = { ref, action, hl, label, from: this.lastPushed, start };
    this.tail = start + TOTAL_TICKS;
    this.lastPushed = ref;
    this.q.push(item);
    return item;
  }

  /** Remove and return the items whose sequence has finished by `tick`. Apply them now. */
  due(tick: number): SeqItem[] {
    const out: SeqItem[] = [];
    while (this.q.length && this.q[0]!.start + TOTAL_TICKS <= tick) {
      const it = this.q.shift()!;
      this.rest = it.ref;
      out.push(it);
    }
    return out;
  }

  /** What to draw at time `t` (in ticks, may be fractional). */
  view(t: number): SeqView {
    const item = this.q[0] ?? null;
    if (!item || t < item.start) return { item: null, phase: null, p: 0, elapsed: 0, rest: this.rest };
    const e = t - item.start;
    if (e < MOVE_TICKS) return { item, phase: 'move', p: e / MOVE_TICKS, elapsed: e, rest: this.rest };
    if (e < MOVE_TICKS + TAP_TICKS) return { item, phase: 'tap', p: (e - MOVE_TICKS) / TAP_TICKS, elapsed: e, rest: this.rest };
    return { item, phase: 'menu', p: Math.min(1, (e - MOVE_TICKS - TAP_TICKS) / MENU_TICKS), elapsed: e, rest: this.rest };
  }

  clear(): void {
    this.q = [];
    this.tail = -Infinity;
    this.lastPushed = NONE;
    this.rest = NONE;
  }
}
