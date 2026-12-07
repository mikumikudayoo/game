import { checkModifiers, fmtT, NONE, targetOf, type Action, type ReplayData } from '@entropy/engine';
import { loadLevel, MAIN } from '@entropy/procgen';
import { GameScreen, type GameResult } from './game.ts';
import { CONTROLLERS, type Controller, prepareRun, SpectatorDriver, type SpectatorView } from './spectator-driver.ts';
import { actionsFor } from './ui/actions.ts';
import { h } from './ui/dom.ts';
import { useTransientHelp } from './ui/help.ts';
import { modPicker } from './ui/modpicker.ts';
import './spectator.css';

const SPEEDS = [0.5, 1, 2, 4, 8];

export interface SpectatorOptions {
  level: number;
  controller?: Controller;
  mods?: string[];
  speed?: number;
  diagnostics?: boolean;
}

export interface SpectatorState {
  phase: 'setup' | 'preparing' | 'playing' | 'finished';
  level: number;
  controller: Controller;
  mods: string[];
  speed: number;
  tick: number;
  time: number;
  duration: number;
  incidents: number;
  actions: number;
  menus: number;
  result: { status: string; reason: string; score: number; uptime: number; hash: number; matchesReference: boolean } | null;
}

export interface SpectatorAPI {
  start(options: SpectatorOptions): Promise<void>;
  pause(): void;
  resume(): void;
  setSpeed(speed: number): void;
  setDiagnostics(enabled: boolean): void;
  state(): SpectatorState;
  replay(): ReplayData | null;
  setup(): void;
}
declare global { interface Window { __spectator?: SpectatorAPI } }

function matchingAction(action: Action, candidate: Action): boolean {
  return Object.entries(candidate).every(([key, value]) => key === 'p' || value === Reflect.get(action, key));
}

/** The visual pointer follows the real component and radial button positions as the camera moves. */
class BotPointer implements SpectatorView {
  readonly el = h('div', { class: 'spectator-pointer', 'aria-hidden': 'true', hidden: true });
  menus = 0;
  private target = NONE;
  private btn = -1;
  private selectedAt = 0;
  private lastButton: HTMLElement | null = null;

  constructor(private game: GameScreen) { game.root.append(this.el); }

  select(action: Action): void {
    const game = this.game;
    this.target = targetOf(game.sim, action);
    if (this.target === NONE) return;
    const p = game.sim.refPos(this.target);
    game.renderer.camera.flyTo(p.x, p.y, Math.max(game.renderer.camera.zoom, Math.min(0.68, game.renderer.camera.minZoom * 3)));
    game.select(this.target);
    this.menus++;
    this.selectedAt = game.sim.time;
    this.btn = actionsFor(game.sim, this.target).findIndex(item => matchingAction(action, item.action));
    this.el.hidden = false;
    this.lastButton?.classList.remove('spectator-target');
    this.lastButton = null;
    this.move(false);
  }

  private move(toButton: boolean): void {
    if (this.target === NONE) return;
    const p = this.game.sim.refPos(this.target);
    let [x, y] = this.game.renderer.camera.toScreen(p.x, p.y);
    const b = toButton && this.btn >= 0 ? this.game.root.querySelectorAll<HTMLElement>('.radial button')[this.btn] : null;
    if (b && this.game.sim.time - this.selectedAt > 0.12) {
      const box = b.getBoundingClientRect();
      x = box.x + box.width / 2;
      y = box.y + box.height / 2;
      this.lastButton?.classList.remove('spectator-target');
      b.classList.add('spectator-target');
      this.lastButton = b;
    }
    this.el.style.left = `${Math.min(innerWidth - 14, Math.max(1, x))}px`;
    this.el.style.top = `${Math.min(innerHeight - 18, Math.max(1, y))}px`;
  }

  frame(): void { this.move(this.game.sim.time - this.selectedAt > 0.3); }

  tap(): void {
    this.move(true);
    if (this.target === NONE) return;
    const ripple = h('i', { class: 'spectator-ripple', 'aria-hidden': 'true' });
    ripple.style.left = this.el.style.left;
    ripple.style.top = this.el.style.top;
    this.game.root.append(ripple);
    setTimeout(() => ripple.remove(), 550);
    const p = this.game.sim.refPos(this.target);
    this.game.renderer.fx.ring(p.x, p.y, '#8ef2f4', 40, 0.4);
  }

  clear(): void {
    this.target = NONE;
    this.el.hidden = true;
    this.lastButton?.classList.remove('spectator-target');
    this.lastButton = null;
    this.game.select(NONE);
    this.game.renderer.fitWorld(this.game.sim, false);
  }
}

export function mountSpectator(): void {
  useTransientHelp();
  const host = document.querySelector<HTMLElement>('#ui')!;
  const canvas = document.querySelector<HTMLCanvasElement>('#board')!;
  let game: GameScreen | null = null;
  let pointer: BotPointer | null = null;
  let job: AbortController | null = null;
  let plan: ReplayData | null = null;
  let replay: ReplayData | null = null;
  let result: SpectatorState['result'] = null;
  let phase: SpectatorState['phase'] = 'setup';
  let level = 1;
  let controller: Controller = 'expert';
  let mods: string[] = [];
  let speed = 1;
  let diagnostics = false;
  let raf = 0;
  const info = h('output', { class: 'spectator-diagnostics panel', hidden: true });

  function state(): SpectatorState {
    const sim = game?.sim;
    return { phase, level, controller, mods: [...mods], speed: game?.currentSpeed ?? speed, tick: sim?.tick ?? 0,
      time: sim?.time ?? 0, duration: sim?.def.duration ?? 0, incidents: sim?.incidents.size ?? 0, actions: sim?.log.length ?? 0,
      menus: pointer?.menus ?? 0, result: result ? { ...result } : null };
  }

  function clearGame(): void {
    job?.abort();
    job = null;
    cancelAnimationFrame(raf);
    game?.dispose();
    game = pointer = plan = replay = result = null;
    host.replaceChildren();
  }

  function onEnd(r: GameResult): void {
    replay = r.replay;
    const matchesReference = !!plan && plan.ticks === replay.ticks && plan.finalHash === replay.finalHash;
    result = { status: r.status, reason: r.reason, score: r.score.total, uptime: r.score.uptime, hash: replay.finalHash, matchesReference };
    phase = 'finished';
    pointer?.clear();
    const b = h('section', { class: 'spectator-result panel', role: 'status' },
      h('small', null, `Level ${level} · ${controller}`),
      h('h2', null, r.status === 'won' ? 'Shift recovered' : 'Shift lost'),
      h('p', null, r.reason), h('p', null, `${Math.round(100 * r.score.uptime)}% uptime · ${replay.actions.length} actions · ${r.score.total.toLocaleString()} points`),
      !matchesReference ? h('strong', null, 'Reference replay differs') : null,
      h('button', { class: 'btn', onclick: setup }, 'Choose another shift'));
    host.append(b);
  }

  function setSpeed(v: number): void {
    if (!SPEEDS.includes(v)) throw new RangeError('Choose a speed from 0.5, 1, 2, 4 or 8.');
    speed = v;
    game?.setSpeed(v);
  }

  function setDiagnostics(enabled: boolean): void { diagnostics = enabled; info.hidden = !enabled; }

  async function start(options: SpectatorOptions): Promise<void> {
    if (!Number.isInteger(options.level) || options.level < 1 || options.level > MAIN.count) throw new RangeError(`Choose a level from 1 to ${MAIN.count}.`);
    const preset = options.controller ?? 'expert';
    if (!CONTROLLERS.includes(preset)) throw new RangeError('Unknown reference controller.');
    const requestedSpeed = options.speed ?? 1;
    if (!SPEEDS.includes(requestedSpeed)) throw new RangeError('Invalid speed.');
    const selectedMods = [...new Set(options.mods ?? [])].sort();
    const def = loadLevel(options.level);
    const check = checkModifiers(selectedMods, def.mechanics);
    if (!check.ok) throw new Error(check.errors.join(' '));
    clearGame();
    level = options.level;
    controller = preset;
    mods = selectedMods;
    phase = 'preparing';
    const pending = new AbortController();
    job = pending;
    host.append(h('div', { class: 'spectator-result panel', role: 'status' },
      h('h2', null, 'Preparing shift'), h('p', null, `Level ${level} · ${controller}`),
      h('button', { class: 'btn', onclick: setup }, 'Cancel')));
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    pending.signal.throwIfAborted();
    const prepared = await prepareRun(def, mods, controller, pending.signal);
    pending.signal.throwIfAborted();
    plan = prepared;
    host.replaceChildren();
    const view: SpectatorView = { select: a => pointer?.select(a), tap: () => pointer?.tap(), clear: () => pointer?.clear() };
    game = new GameScreen(canvas, host, {
      def, mods, mode: 'spectator', quickStart: true, driver: sim => new SpectatorDriver(sim, plan!.actions, view), onEnd, onQuit: setup,
    });
    pointer = new BotPointer(game);
    phase = 'playing';
    setSpeed(requestedSpeed);
    setDiagnostics(options.diagnostics ?? false);

    const picker = h('select', { 'aria-label': 'Spectator speed', onchange: () => setSpeed(Number(picker.value)) },
      ...SPEEDS.map(s => h('option', { value: s, selected: s === speed }, `${s}×`)));
    const pause = h('button', { class: 'btn', 'aria-label': 'Pause or resume spectator', onclick: () => game?.setSpeed(game.currentSpeed === 0 ? speed : 0) }, 'Pause');
    const controls = h('details', { class: 'spectator-controls panel' },
      h('summary', null, `L${level} · ${controller}`),
      h('div', null, pause, picker, h('button', { class: 'btn', onclick: () => setDiagnostics(!diagnostics) }, 'Diagnostics'),
        h('button', { class: 'btn', onclick: setup }, 'Setup')));
    game.root.querySelector<HTMLElement>('.hud-top .speed')!.replaceChildren(controls);
    host.append(info);
    function frame(): void {
      if (!game) return;
      pointer?.frame();
      pause.textContent = game.currentSpeed === 0 ? 'Resume' : 'Pause';
      if (diagnostics) {
        const s = state();
        info.textContent = `Tick ${s.tick} · ${fmtT(s.time)} · ${s.incidents} incidents · ${s.actions} actions`;
      }
      if (phase === 'playing') raf = requestAnimationFrame(frame);
    }
    frame();
  }

  function setup(): void {
    clearGame();
    phase = 'setup';
    const input = h('input', { type: 'number', min: 1, max: MAIN.count, required: true, value: level });
    const preset = h('select', { 'aria-label': 'Controller' }, ...CONTROLLERS.map(c => h('option', { value: c, selected: c === controller }, c)));
    const tempo = h('select', { 'aria-label': 'Playback speed' }, ...SPEEDS.map(v => h('option', { value: v, selected: v === speed }, `${v}×`)));
    const diag = h('input', { type: 'checkbox', checked: diagnostics });
    const error = h('p', { role: 'alert' });
    const modButton = h('button', { class: 'btn', type: 'button', onclick: () => {
      if (!input.reportValidity()) return;
      const close = () => panel.remove();
      const panel = modPicker(mods, { mechanics: loadLevel(input.valueAsNumber).mechanics }, ids => {
        mods = ids; modButton.textContent = `Modifiers (${mods.length})`; close();
      }, close);
      panel.style.zIndex = '10'; host.append(panel);
    } }, `Modifiers (${mods.length})`);
    const form = h('form', { class: 'spectator-setup panel', onsubmit: (e: Event) => {
      e.preventDefault();
      void start({ level: input.valueAsNumber, controller: preset.value as Controller, mods, speed: Number(tempo.value), diagnostics: diag.checked })
        .catch((err: Error) => { if (err.name !== 'AbortError') { setup(); host.querySelector('[role=alert]')!.textContent = err.message; } });
    } }, h('h1', null, 'Spectator'), h('label', null, 'Campaign level', input), h('label', null, 'Controller', preset),
    h('label', null, 'Playback speed', tempo), h('label', null, 'Diagnostics', diag), modButton, error,
    h('button', { class: 'btn primary', type: 'submit' }, 'Watch shift'), h('a', { href: './' }, 'Return to game'));
    host.append(form);
  }

  window.__spectator = { start, state, setup, setSpeed, setDiagnostics, pause: () => game?.setSpeed(0), resume: () => game?.setSpeed(speed),
    replay: () => replay ? structuredClone(replay) : null };
  setup();
}
