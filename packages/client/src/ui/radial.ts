/**
 * Radial menu: up to six contextual actions arranged around the selection, so
 * the most likely fix is one tap away from where the player is looking.
 */
import { h, clear, icon } from './dom.ts';
import { signature, type UiAction } from './actions.ts';

const RADIUS = 78;

export class Radial {
  readonly el = h('div', { class: 'radial', role: 'menu', 'aria-label': 'Actions' });
  private sig = '';
  private buttons: HTMLButtonElement[] = [];

  constructor(private onAct: (a: UiAction) => void) {}

  hide(): void {
    if (!this.sig && !this.buttons.length) return;
    this.sig = '';
    this.buttons = [];
    clear(this.el);
  }

  /** Place around a screen point. Rebuilds buttons only when the actions change. */
  show(list: UiAction[], x: number, y: number, vw: number, vh: number): void {
    const shown = list.slice(0, 6);
    const sig = signature(shown);
    if (sig !== this.sig) {
      this.sig = sig;
      clear(this.el);
      this.buttons = shown.map((a, i) => {
        const b = h('button', {
          class: `${a.hot ? 'hot' : ''}${a.reason ? ' blocked' : ''}`,
          role: 'menuitem',
          'aria-label': a.reason ? `${a.label} (${a.reason})` : a.label,
          title: a.reason ?? a.label,
          style: `animation-delay:${i * 25}ms`,
          onclick: (e: Event) => {
            e.stopPropagation();
            this.onAct(a);
          },
        }, icon(a.icon), h('span', null, a.label));
        this.el.append(b);
        return b;
      });
    }
    const n = this.buttons.length;
    if (!n) return;
    // open toward the side of the screen with the most room
    const roomX = x < vw / 2 ? 1 : -1;
    const roomY = y < vh / 2 ? 1 : -1;
    const center = Math.atan2(roomY * 0.6, roomX);
    const spread = Math.min(Math.PI * 1.7, 0.75 * (n - 1) + 0.001);
    for (let i = 0; i < n; i++) {
      const a = n === 1 ? center : center - spread / 2 + (spread * i) / (n - 1);
      let bx = x + Math.cos(a) * RADIUS;
      let by = y + Math.sin(a) * RADIUS;
      bx = Math.max(34, Math.min(vw - 34, bx));
      by = Math.max(84, Math.min(vh - 50, by));
      const b = this.buttons[i]!;
      b.style.left = `${bx}px`;
      b.style.top = `${by}px`;
    }
  }

  /**
   * Draw attention to the suggested action (the nudge's last step): 'pulse'
   * animates it, 'mark' outlines it without motion, null clears both.
   */
  nudge(mode: 'pulse' | 'mark' | null): void {
    const hot = this.buttons.find((b) => b.classList.contains('hot') && !b.classList.contains('blocked'));
    for (const b of this.buttons) {
      b.classList.toggle('nudge', mode === 'pulse' && b === hot);
      b.classList.toggle('nudge-mark', mode === 'mark' && b === hot);
    }
  }

  /** Mark entry `i` as the chosen action (spectator mode); -1 clears. */
  highlight(i: number): void {
    this.buttons.forEach((b, k) => b.classList.toggle('chosen', k === i));
  }

  trigger(i: number): boolean {
    const b = this.buttons[i];
    if (!b) return false;
    b.click();
    return true;
  }
}
