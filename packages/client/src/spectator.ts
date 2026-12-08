/**
 * Developer spectator mode: watch the reference bot play any campaign level.
 *
 * Reachable only with `?dev=1` (remembered in localStorage until `?dev=0`).
 * The bot decides every 4 ticks; each action it emits is queued and played as
 * a short cursor sequence (see spectator-seq.ts), then applied through the
 * game's normal action path. Everything is counted in ticks, so the outcome
 * is the same at every speed. Only the number of 20 Hz steps per frame changes.
 */
import {
  type Action, computeScore, NONE, type Ref, type Sim, targetOf, traceChain, validateAction,
} from '@entropy/engine';
import { Bot, CASUAL, EXPERT } from '@entropy/procgen';
import type { Cursor, Ping } from '@entropy/render';
import type { Driver } from './driver.ts';
import type { GameConfig, GameResult, GameScreen, SpectatorHook } from './game.ts';
import { actionsFor } from './ui/actions.ts';
import { h } from './ui/dom.ts';
import { CursorSequence, matchAction, MOVE_TICKS, type SeqItem } from './spectator-seq.ts';

const DEV_KEY = 'entropy.dev';

/** `?dev=1` turns developer tools on and remembers it; `?dev=0` turns them off. */
export function devEnabled(): boolean {
  try {
    const q = new URLSearchParams(location.search).get('dev');
    if (q === '1') localStorage.setItem(DEV_KEY, '1');
    else if (q === '0') localStorage.removeItem(DEV_KEY);
    return localStorage.getItem(DEV_KEY) === '1';
  } catch {
    return false;
  }
}

/** `?cursor=1`: show the virtual cursor and keep the panel out of the way (for recordings). */
export function cursorForced(): boolean {
  return new URLSearchParams(location.search).get('cursor') === '1';
}

export const SPEEDS = [0, 0.5, 1, 2, 4, 8] as const;
const PRESETS = { expert: EXPERT, casual: CASUAL } as const;
export type PresetName = keyof typeof PRESETS;

export interface SpectatorStatus {
  level: number | null;
  tick: number;
  time: number;
  status: string;
  score: number;
  /** why the shift ended, once it has */
  reason: string;
  mods: string[];
  /** incidents not yet resolved */
  open: number;
  /** actions the bot has applied so far */
  actions: number;
  /** what the cursor is doing right now, if anything */
  phase: string | null;
}

export interface SpectatorHost {
  /** start (or restart) a level */
  open(n: number): void;
  quit(): void;
  /** show how the shift ended (nothing is saved) */
  ended?(r: GameResult): void;
  count: number;
}

interface Overlays {
  blame: boolean;
  plan: boolean;
  load: boolean;
  readout: boolean;
  cursor: boolean;
}

/** Steps the sim at the chosen speed and lets the spectator act before each step. */
class SpectatorDriver implements Driver {
  readonly player = 0;
  readonly canPause = false;
  readonly canSpeed = false;
  private acc = 0;

  constructor(readonly sim: Sim, private owner: Spectator) {}

  issue(a: Action): string | null {
    return this.sim.queue({ ...a, p: 0 });
  }

  advance(frameDt: number, speed: number): number {
    const eff = speed * this.owner.speed;
    if (eff <= 0) return 0;
    const dt = this.sim.dt;
    this.acc += Math.min(0.25, frameDt) * eff;
    const max = Math.max(4, Math.ceil(eff * 3));
    let n = 0;
    while (this.acc >= dt && n < max && this.sim.status === 'running') {
      this.owner.beforeStep();
      this.sim.step();
      this.acc -= dt;
      n++;
    }
    if (n === max) this.acc = Math.min(this.acc, dt);
    return n;
  }

  alpha(): number {
    return this.owner.speed > 0 ? Math.min(1, this.acc / this.sim.dt) : 0;
  }

  cursors(): Cursor[] {
    return [];
  }

  pings(): Ping[] {
    return [];
  }

  status(): string | null {
    return null;
  }

  dispose(): void {}
}

export class Spectator implements SpectatorHook {
  level = 1;
  /** modifiers for the next level started from the spectator */
  mods: string[] = [];
  speed = 1;
  preset: PresetName = 'expert';
  overlays: Overlays = { blame: false, plan: false, load: false, readout: true, cursor: true };
  private forced = cursorForced();
  private collapsed = this.forced;
  private game: GameScreen | null = null;
  private sim: Sim | null = null;
  private bot: Bot | null = null;
  private seq = new CursorSequence();
  private driver: SpectatorDriver | null = null;
  private panel: HTMLElement | null = null;
  private body: HTMLElement | null = null;
  private readout: HTMLElement | null = null;
  private levelInput: HTMLInputElement | null = null;
  private cursorEl: HTMLElement | null = null;
  /** the sequence item the camera last moved for */
  private followed: SeqItem | null = null;
  private ripple: HTMLElement | null = null;
  private ov: HTMLCanvasElement | null = null;
  private selectedItem: SeqItem | null = null;
  private mySelection = false;
  private pos: [number, number] = [0, 0];
  private ended = '';
  private speedBtns = new Map<number, HTMLButtonElement>();

  constructor(private host: SpectatorHost) {}

  // ------------------------------------------------------------ wiring

  /** Extra game config for the level: our driver, no saving, no start card. */
  config(): Partial<GameConfig> {
    return {
      quickStart: true,
      spectator: this,
      driver: (sim) => {
        this.sim = sim;
        this.bot = new Bot(sim, PRESETS[this.preset]);
        this.seq.clear();
        this.ended = '';
        this.driver = new SpectatorDriver(sim, this);
        return this.driver;
      },
      // results are not recorded; the panel shows how the shift ended
      onEnd: (r: GameResult) => {
        this.ended = `${r.status}: ${r.reason}`;
        this.updateReadout();
        this.host.ended?.(r);
      },
      onQuit: () => this.host.quit(),
      onRestart: () => this.host.open(this.level),
    };
  }

  attach(game: GameScreen, root: HTMLElement): void {
    this.game = game;
    this.selectedItem = null;
    this.mySelection = false;
    this.speedBtns.clear();
    this.ov = h('canvas', { class: 'spec-ov', style: 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none' });
    this.ripple = h('div', { class: 'spec-ripple', style: 'pointer-events:none;display:none' });
    this.cursorEl = h('div', { class: 'spec-cursor', style: 'pointer-events:none;display:none' });
    root.append(this.ov, this.ripple, this.cursorEl, this.buildPanel());
    this.pos = [game.renderer.camera.w / 2, game.renderer.camera.h / 2];
  }

  detach(): void {
    this.game = null;
    this.panel = this.body = this.readout = this.levelInput = this.cursorEl = this.ripple = this.ov = null;
  }

  // ------------------------------------------------------------ simulation side

  /** Called before every simulation step: apply finished sequences, then let the bot think. */
  beforeStep(): void {
    const sim = this.sim;
    const game = this.game;
    if (!sim || !game || !this.bot) return;
    for (const it of this.seq.due(sim.tick)) {
      const a = { ...it.action, p: 0 } as Action;
      // the bot checked this when it decided; the world may have moved on
      if (validateAction(sim, a) === null) game.perform(a, it.ref);
    }
    if (sim.tick % 4 === 0) {
      for (const a of this.bot.think()) {
        const ref = targetOf(sim, a);
        const list = ref >= 0 ? actionsFor(sim, ref) : [];
        const hl = matchAction(list, a);
        this.seq.push(sim.tick, ref, a, hl, hl >= 0 ? list[hl]!.label : a.t);
      }
    }
  }

  setPreset(name: PresetName): void {
    if (!(name in PRESETS)) return;
    this.preset = name;
    if (this.sim) this.bot = new Bot(this.sim, PRESETS[name]);
  }

  setSpeed(v: number): void {
    if (!SPEEDS.includes(v as never)) return;
    this.speed = v;
    for (const [k, b] of this.speedBtns) b.classList.toggle('on', k === v);
  }

  clampLevel(n: number): number {
    return Math.max(1, Math.min(this.host.count, Math.round(Number.isFinite(n) ? n : 1)));
  }

  status(): SpectatorStatus {
    const sim = this.sim;
    if (!sim) return { level: null, tick: 0, time: 0, status: 'idle', score: 0, reason: '', mods: [], open: 0, actions: 0, phase: null };
    return { level: sim.def.level ?? this.level, tick: sim.tick, time: sim.time, status: sim.status, score: computeScore(sim, 1).total, reason: sim.endReason ?? '', mods: [...this.mods],
      open: [...sim.incidents.values()].filter((i) => i.end < 0).length, actions: sim.score.actions, phase: this.seq.view(sim.tick).phase };
  }

  // ------------------------------------------------------------ presentation

  frame(): void {
    const game = this.game;
    const sim = this.sim;
    if (!game || !sim || !this.driver) return;
    const cam = game.renderer.camera;
    const t = sim.tick + this.driver.alpha();
    const v = this.seq.view(t);
    const at = (r: Ref): [number, number] | null => {
      if (r === NONE) return null;
      const p = sim.refPos(r);
      return cam.toScreen(p.x, p.y);
    };
    // selection and menu follow the sequence
    if (v.item && (v.phase === 'tap' || v.phase === 'menu')) {
      if (this.selectedItem !== v.item) {
        this.selectedItem = v.item;
        this.mySelection = true;
        game.select(v.item.ref);
      }
      game.setRadialHighlight(v.phase === 'menu' ? v.item.hl : -1);
    } else {
      game.setRadialHighlight(-1);
      if (v.phase === 'move' && this.mySelection) {
        this.mySelection = false;
        game.select(NONE);
      }
    }
    // keep the bot's target on screen, left of the component panel that opens on the right
    const show = (this.overlays.cursor || this.forced) && sim.status === 'running';
    if (show && v.item && v.item !== this.followed) {
      this.followed = v.item;
      const r = v.item.ref;
      if (r !== NONE) {
        const p = sim.refPos(r);
        const [sx, sy] = cam.toScreen(p.x, p.y);
        if (sx < 40 || sx > cam.w * 0.58 || sy < 90 || sy > cam.h - 50) {
          cam.flyTo(p.x - (cam.w * 0.32 - cam.w / 2) / cam.zoom, p.y - (cam.h * 0.55 - cam.h / 2) / cam.zoom);
        }
      }
    }
    // cursor
    let tapP = -1;
    if (v.item) {
      const to = at(v.item.ref);
      const from = at(v.item.from) ?? this.pos;
      if (to) {
        const k = v.phase === 'move' ? 1 - (1 - v.p) ** 3 : 1;
        this.pos = [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k];
      }
      if (v.phase === 'tap' || v.phase === 'menu') tapP = Math.min(1, (v.elapsed - MOVE_TICKS) / 4);
    } else {
      const to = at(v.rest);
      if (to) this.pos = to;
    }
    if (this.cursorEl && this.ripple) {
      this.cursorEl.style.display = show ? 'block' : 'none';
      this.cursorEl.style.transform = `translate(${this.pos[0]}px,${this.pos[1]}px) scale(${tapP >= 0 && tapP < 0.3 ? 0.8 : 1})`;
      if (show && tapP >= 0) {
        this.ripple.style.display = 'block';
        this.ripple.style.transform = `translate(${this.pos[0]}px,${this.pos[1]}px) scale(${0.3 + tapP * 1.7})`;
        this.ripple.style.opacity = String(1 - tapP);
      } else this.ripple.style.display = 'none';
    }
    this.drawOverlay(game, sim);
    this.updateReadout();
  }

  private drawOverlay(game: GameScreen, sim: Sim): void {
    const cv = this.ov;
    if (!cv) return;
    const cam = game.renderer.camera;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(cam.w * dpr);
    const hh = Math.round(cam.h * dpr);
    if (cv.width !== w || cv.height !== hh) {
      cv.width = w;
      cv.height = hh;
    }
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cam.w, cam.h);
    const o = this.overlays;
    const pt = (r: Ref): [number, number] => {
      const p = sim.refPos(r);
      return cam.toScreen(p.x, p.y);
    };
    g.font = '11px monospace';
    g.textBaseline = 'middle';
    const label = (text: string, x: number, y: number, color: string) => {
      const m = g.measureText(text).width;
      g.fillStyle = 'rgba(5,7,15,0.8)';
      g.fillRect(x - 2, y - 7, m + 4, 14);
      g.fillStyle = color;
      g.fillText(text, x, y);
    };
    if (o.blame) {
      const seen = new Set<Ref>();
      g.lineWidth = 2;
      for (const inc of sim.incidents.values()) {
        const { chain, root } = traceChain(sim, inc.target);
        g.strokeStyle = '#ff6b2c';
        g.setLineDash([6, 4]);
        g.beginPath();
        chain.forEach((r, i) => {
          const [x, y] = pt(r);
          if (i === 0) g.moveTo(x, y);
          else g.lineTo(x, y);
        });
        g.stroke();
        g.setLineDash([]);
        if (!seen.has(root)) {
          seen.add(root);
          const [x, y] = pt(root);
          g.beginPath();
          g.arc(x, y, 16, 0, Math.PI * 2);
          g.stroke();
          label(`root: ${sim.refName(root)}`, x + 20, y, '#ff9a6b');
        }
      }
    }
    if (o.plan) {
      const items = this.seq.pending;
      items.forEach((it, i) => {
        if (it.ref === NONE) return;
        const [x, y] = pt(it.ref);
        g.strokeStyle = i === 0 ? '#2de2e6' : '#6c7aa0';
        g.lineWidth = i === 0 ? 3 : 1.5;
        g.beginPath();
        g.arc(x, y, 22, 0, Math.PI * 2);
        g.stroke();
        label(`${i === 0 ? 'target' : `next ${i}`}: ${it.label} on ${sim.refName(it.ref)}`, x + 26, y + (i === 0 ? 0 : 14 * i), i === 0 ? '#2de2e6' : '#9aa7c7');
      });
      if (!items.length) label(`bot (${this.preset}): watching`, 10, cam.h - 14, '#9aa7c7');
    }
    if (o.load) {
      for (let i = 0; i < sim.nodes.length; i++) {
        const n = sim.nodes[i]!;
        const [x, y] = pt(i);
        if (x < -40 || y < -20 || x > cam.w + 40 || y > cam.h + 20) continue;
        const bad = n.hp < 0.5 || !n.alive;
        label(`${Math.round(n.hp * 100)}% hp  ${Math.round(n.cpuUse * 100)}% load`, x - 36, y + 22, bad ? '#ff6b6b' : '#c8d3f0');
      }
    }
  }

  private updateReadout(): void {
    if (!this.readout) return;
    const s = this.status();
    this.readout.style.display = this.overlays.readout ? 'block' : 'none';
    this.readout.textContent = `L${s.level} tick ${s.tick} · ${s.time.toFixed(1)} s · ${s.status} · score ${s.score}${this.ended ? ` · ${this.ended}` : ''}`;
  }

  // ------------------------------------------------------------ panel

  private buildPanel(): HTMLElement {
    const input = h('input', { type: 'number', min: 1, max: this.host.count, value: this.level, 'aria-label': 'Level number', style: 'width:64px' }) as HTMLInputElement;
    this.levelInput = input;
    const go = (n: number) => this.host.open(this.clampLevel(n));
    input.addEventListener('change', () => go(Number(input.value)));
    input.addEventListener('keydown', (e) => e.stopPropagation());
    const preset = h('select', { 'aria-label': 'Bot preset', onchange: (e: Event) => this.setPreset((e.target as HTMLSelectElement).value as PresetName) },
      ...Object.keys(PRESETS).map((k) => h('option', { value: k, selected: k === this.preset }, k))) as HTMLSelectElement;
    const speedRow = h('div', { class: 'spec-row' });
    for (const v of SPEEDS) {
      const b = h('button', { class: `btn${v === this.speed ? ' on' : ''}`, onclick: () => this.setSpeed(v) }, v === 0 ? 'Pause' : `${v}x`);
      this.speedBtns.set(v, b);
      speedRow.append(b);
    }
    const toggle = (key: keyof Overlays, text: string) => h('label', null,
      h('input', { type: 'checkbox', checked: this.overlays[key], onchange: (e: Event) => { this.overlays[key] = (e.target as HTMLInputElement).checked; } }), ` ${text}`);
    this.readout = h('div', { class: 'spec-readout' });
    this.body = h('div', { class: 'spec-body', style: this.collapsed ? 'display:none' : '' },
      h('div', { class: 'spec-row' },
        h('button', { class: 'btn', onclick: () => go(this.level - 1) }, '‹'), input,
        h('button', { class: 'btn', onclick: () => go(this.level + 1) }, '›'),
        h('span', null, `of ${this.host.count}`)),
      h('div', { class: 'spec-row' }, h('span', null, 'Bot'), preset,
        h('button', { class: 'btn', onclick: () => go(this.level) }, 'Restart')),
      speedRow,
      h('div', { class: 'spec-checks' },
        toggle('blame', 'blame chains'), toggle('plan', 'bot target and plan'), toggle('load', 'node load and health'),
        toggle('readout', 'tick, time, score'), toggle('cursor', 'cursor')),
      h('div', { class: 'spec-row' }, h('button', { class: 'btn', onclick: () => this.host.quit() }, 'Leave')),
    );
    this.panel = h('div', { class: 'spec-panel panel' },
      h('button', { class: 'spec-head', onclick: () => { this.collapsed = !this.collapsed; this.body!.style.display = this.collapsed ? 'none' : ''; } }, 'Spectator (dev)'),
      this.readout, this.body);
    return this.panel;
  }
}

declare global {
  interface Window {
    __spectator?: {
      /** start level n; `mods` replaces the modifier list (ignored when the combination is invalid) */
      setLevel(n: number, mods?: string[]): void;
      setSpeed(v: number): void;
      setPreset(name: string): void;
      status(): SpectatorStatus;
    };
  }
}
