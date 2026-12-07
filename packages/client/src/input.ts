/**
 * Pointer gestures on the board: tap, double tap, hold, drag and pinch, for
 * touch, pen and mouse alike. Wheel zooms. The recogniser only reports
 * gestures; the game decides what they mean.
 */
export interface GestureHandlers {
  tap(x: number, y: number, touch: boolean): void;
  doubleTap(x: number, y: number): void;
  holdStart(x: number, y: number, touch: boolean): void;
  holdEnd(): void;
  /** return true to claim the drag (e.g. dragging a crew), false to pan */
  dragStart(x: number, y: number, touch: boolean): boolean;
  dragMove(x: number, y: number, dx: number, dy: number, claimed: boolean): void;
  dragEnd(x: number, y: number, claimed: boolean): void;
  pinch(cx: number, cy: number, factor: number, dx: number, dy: number): void;
  wheel(x: number, y: number, factor: number): void;
  hover(x: number, y: number): void;
}

interface P {
  id: number;
  x: number;
  y: number;
  sx: number;
  sy: number;
  t: number;
  touch: boolean;
}

const HOLD_MS = 420;
const SLOP_MOUSE = 6;
const SLOP_TOUCH = 10;

export class Gestures {
  private pts = new Map<number, P>();
  private mode: 'none' | 'press' | 'drag' | 'pinch' | 'hold' = 'none';
  private claimed = false;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTap = { t: 0, x: 0, y: 0 };
  private pinchD = 0;
  private pinchC = { x: 0, y: 0 };
  private detach: () => void;

  constructor(private el: HTMLElement, private h: GestureHandlers) {
    const down = (e: PointerEvent) => this.down(e);
    const move = (e: PointerEvent) => this.move(e);
    const up = (e: PointerEvent) => this.up(e);
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const f = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0018));
      this.h.wheel(e.offsetX, e.offsetY, f);
    };
    const ctx = (e: Event) => e.preventDefault();
    el.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('contextmenu', ctx);
    this.detach = () => {
      el.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('contextmenu', ctx);
    };
  }

  dispose(): void {
    this.detach();
    this.clearHold();
  }

  private pos(e: PointerEvent): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private clearHold(): void {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  private down(e: PointerEvent): void {
    if (e.button !== 0 && e.pointerType === 'mouse') {
      // right click: treat as hold (info / ping) for mouse users
      if (e.button === 2) {
        const [x, y] = this.pos(e);
        this.h.holdStart(x, y, false);
        setTimeout(() => this.h.holdEnd(), 900);
      }
      return;
    }
    const [x, y] = this.pos(e);
    const touch = e.pointerType !== 'mouse';
    this.el.setPointerCapture?.(e.pointerId);
    this.pts.set(e.pointerId, { id: e.pointerId, x, y, sx: x, sy: y, t: performance.now(), touch });
    if (this.pts.size === 1) {
      this.mode = 'press';
      this.claimed = false;
      this.clearHold();
      this.holdTimer = setTimeout(() => {
        if (this.mode === 'press') {
          this.mode = 'hold';
          this.h.holdStart(x, y, touch);
        }
      }, HOLD_MS);
    } else if (this.pts.size === 2) {
      this.clearHold();
      if (this.mode === 'drag') this.h.dragEnd(x, y, this.claimed);
      if (this.mode === 'hold') this.h.holdEnd();
      this.mode = 'pinch';
      const [a, b] = [...this.pts.values()];
      this.pinchD = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      this.pinchC = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
    }
  }

  private move(e: PointerEvent): void {
    const p = this.pts.get(e.pointerId);
    const [x, y] = this.pos(e);
    if (!p) {
      if (e.pointerType === 'mouse' && this.pts.size === 0) this.h.hover(x, y);
      return;
    }
    const dx = x - p.x;
    const dy = y - p.y;
    p.x = x;
    p.y = y;
    if (this.mode === 'press') {
      const slop = p.touch ? SLOP_TOUCH : SLOP_MOUSE;
      if (Math.hypot(x - p.sx, y - p.sy) > slop) {
        this.clearHold();
        this.mode = 'drag';
        this.claimed = this.h.dragStart(p.sx, p.sy, p.touch);
        this.h.dragMove(x, y, x - p.sx, y - p.sy, this.claimed);
      }
    } else if (this.mode === 'drag') {
      this.h.dragMove(x, y, dx, dy, this.claimed);
    } else if (this.mode === 'pinch' && this.pts.size >= 2) {
      const [a, b] = [...this.pts.values()];
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const c = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
      const f = this.pinchD > 0 ? d / this.pinchD : 1;
      this.h.pinch(c.x, c.y, f, c.x - this.pinchC.x, c.y - this.pinchC.y);
      this.pinchD = d;
      this.pinchC = c;
    }
  }

  private up(e: PointerEvent): void {
    const p = this.pts.get(e.pointerId);
    if (!p) return;
    this.pts.delete(e.pointerId);
    const [x, y] = this.pos(e);
    if (this.mode === 'press') {
      this.clearHold();
      const now = performance.now();
      if (now - this.lastTap.t < 300 && Math.hypot(x - this.lastTap.x, y - this.lastTap.y) < 30) {
        this.h.doubleTap(x, y);
        this.lastTap.t = 0;
      } else {
        this.h.tap(x, y, p.touch);
        this.lastTap = { t: now, x, y };
      }
    } else if (this.mode === 'drag') {
      this.h.dragEnd(x, y, this.claimed);
    } else if (this.mode === 'hold') {
      this.h.holdEnd();
    }
    if (this.pts.size === 0) this.mode = 'none';
    else if (this.mode === 'pinch' && this.pts.size === 1) this.mode = 'none';
  }
}
