/**
 * The play screen: owns the simulation driver, renderer, HUD and input, and
 * turns gestures into actions.
 *
 * Gestures on the board:
 *   tap            select (opens the radial action menu)
 *   tap empty      deselect
 *   drag           pan; drag a crew onto a target to dispatch it there
 *   pinch / wheel  zoom (semantic: more detail appears as you zoom in)
 *   double tap     zoom to the spot
 *   hold           trace dependencies of what is under the finger (or ping in co-op)
 */
import {
  type Action, checkModifiers, computeScore, createGame, LINK_BASE, NONE, type Ref, type ReplayData, type ScenarioDef,
  type ScoreBreakdown, fmtT, type Sim, type SimEvent, recordReplay, traceChain, CrewMode, nodeStatus, modifier, stateHash,
} from '@entropy/engine';
import { lookOf } from '@entropy/content';
import { Renderer, defaultView, type ViewState } from '@entropy/render';
import { audio } from './audio.ts';
import { LocalDriver, type Driver } from './driver.ts';
import { Gestures } from './input.ts';
import { Tutorial } from './tutorial.ts';
import { Nudger, nudgeDelay } from './nudge.ts';
import { Hud } from './ui/hud.ts';
import { Inspector } from './ui/inspector.ts';
import { closePopover, modifierMark, termText } from './ui/help.ts';
import { Radial } from './ui/radial.ts';
import { actionsFor, crewTaskFor, type UiAction } from './ui/actions.ts';
import { h, icon } from './ui/dom.ts';
import { commit, save } from './store.ts';
import { StatusDelay } from './delay.ts';
import { RewindBuffer, REWIND_S, rewindAllowed } from './rewind.ts';

export type Mode = 'campaign' | 'quick' | 'endless' | 'sandbox' | 'daily' | 'weekly' | 'challenge' | 'replay' | 'coop' | 'versus' | 'spectator';

export interface GameResult {
  status: 'won' | 'lost';
  reason: string;
  score: ScoreBreakdown;
  def: ScenarioDef;
  mods: string[];
  mode: Mode;
  replay: ReplayData;
  time: number;
  ranked: boolean;
  /** how many times the player rewound this run (no effect on score) */
  rewinds?: number;
  rootFixes?: number;
}

export interface GameConfig {
  def: ScenarioDef;
  mods: string[];
  mode: Mode;
  /** build a non-local driver (multiplayer); defaults to local play */
  driver?: (sim: Sim) => Driver;
  /** prebuilt simulation (multiplayer joins, replays) */
  sim?: Sim;
  /** replay to watch instead of play */
  watch?: ReplayData;
  /** skip the start card and begin at once (retry, restart) */
  quickStart?: boolean;
  onEnd(r: GameResult): void;
  onQuit(): void;
  onRestart?(): void;
  openSettings?(): void;
  openManual?(): void;
}

export class GameScreen {
  readonly root: HTMLElement;
  readonly sim: Sim;
  readonly renderer: Renderer;
  private driver: Driver;
  private view: ViewState = defaultView();
  private hud: Hud;
  private inspector: Inspector;
  private radial: Radial;
  private gestures: Gestures;
  private tutorial: Tutorial | null = null;
  private nudger: Nudger | null = null;
  private speed = 1;
  private modSpeed = 1;
  private multiplier = 1;
  private ranked = true;
  private raf = 0;
  private last = 0;
  private uiTimer = 0;
  private ended = false;
  private holdRef: Ref = NONE;
  private dragCrew = -1;
  private intro: HTMLElement | null = null;
  private menuEl: HTMLElement | null = null;
  private keyHandler: (e: KeyboardEvent) => void;
  private resizeHandler: () => void;
  private visHandler: () => void;
  private delay: StatusDelay | null = null;
  private fpsEl: HTMLElement | null = null;
  private frames = 0;
  private fpsT = 0;
  private watchIdx = 0;
  private watchSeconds = 0;
  private repairEffect = 'ring';
  private rewindBuf: RewindBuffer | null = null;
  /** the defeat bar, while a lost run is waiting for the player's choice */
  private defeat: { bar: HTMLElement; reason: string } | null = null;

  constructor(private canvas: HTMLCanvasElement, private host: HTMLElement, private cfg: GameConfig) {
    const chk = checkModifiers(cfg.mods, cfg.def.mechanics);
    this.multiplier = chk.mult;
    this.modSpeed = chk.speed;
    this.ranked = chk.ranked && cfg.mode !== 'sandbox';
    this.sim = cfg.sim ?? createGame(cfg.def, cfg.mods, {}, cfg.watch?.players ?? 1);
    if (rewindAllowed(cfg.def, cfg.mods, cfg.mode, { watch: !!cfg.watch, remote: !!cfg.driver || !!cfg.sim, sandbox: this.sim.params.sandbox })) this.rewindBuf = new RewindBuffer(this.sim);
    const iron = !cfg.watch && cfg.mods.includes('iron');
    this.driver = cfg.driver ? cfg.driver(this.sim) : new LocalDriver(this.sim, { iron });
    this.renderer = new Renderer(canvas);
    const settings = save().settings;
    this.applySettings();
    if (this.sim.params.telemetryDelay > 0) {
      this.delay = new StatusDelay(this.sim, this.sim.params.telemetryDelay);
      this.view.status = this.delay;
    }
    this.view.noEdgeMarkers = cfg.mods.includes('tunnel');
    this.hud = new Hud(this.sim, {
      menu: () => this.openMenu(),
      speed: (v) => this.setSpeed(v),
      focus: (r) => this.focus(r, true),
      skipTutorial: () => {
        this.tutorial?.skip();
        this.hud.setCoach(null);
        this.view.spotlight = NONE;
      },
    }, { canPause: this.driver.canPause, canSpeed: this.driver.canSpeed, hintsHidden: () => this.view.hints === 'none', badge: lookOf(save().capsules).badge });
    this.inspector = new Inspector(this.sim, {
      browseParallel: !cfg.watch && cfg.mode !== 'spectator' && this.driver.player >= 0,
      close: () => this.select(NONE),
      goto: (r) => this.focus(r, true),
      act: (a) => this.act(a),
      hintsHidden: () => this.view.hints === 'none',
      ping: this.driver.sendPing && this.driver.player >= 0 ? (ref, kind) => {
        const { x, y } = this.sim.refPos(ref);
        this.driver.sendPing!({ x, y, kind, label: this.sim.refName(ref) });
      } : undefined,
    });
    this.radial = new Radial((a) => this.act(a));
    this.root = h('div', { class: 'passthrough game-root', style: 'position:absolute;inset:0' }, this.hud.el, this.inspector.el, this.radial.el);
    if (settings.showFps) {
      this.fpsEl = h('div', { style: 'position:absolute;right:12px;bottom:12px;font:12px monospace;color:#6c7aa0;pointer-events:none' });
      this.root.append(this.fpsEl);
    }
    host.append(this.root);
    if (cfg.def.tutorial?.length && !cfg.watch) this.tutorial = new Tutorial(cfg.def.tutorial, this.sim);
    if (!cfg.watch && !this.sim.params.sandbox) this.nudger = new Nudger(this.sim, nudgeDelay(cfg.def));
    if (!cfg.watch && cfg.mode !== 'spectator') this.markFresh();

    this.gestures = new Gestures(canvas, {
      tap: (x, y, touch) => this.tap(x, y, touch),
      doubleTap: (x, y) => {
        const cam = this.renderer.camera;
        const [wx, wy] = cam.toWorld(x, y);
        cam.flyTo(wx, wy, Math.min(cam.maxZoom, cam.zoom * 1.8));
      },
      holdStart: (x, y, touch) => this.holdStart(x, y, touch),
      holdEnd: () => {
        this.holdRef = NONE;
        this.view.trace = null;
      },
      dragStart: (x, y) => {
        const c = this.renderer.pickCrew(this.sim, x, y);
        if (c >= 0 && !cfg.watch) {
          this.dragCrew = c;
          audio.click();
          return true;
        }
        canvas.classList.add('grab');
        return false;
      },
      dragMove: (x, y, dx, dy, claimed) => {
        if (claimed && this.dragCrew >= 0) {
          const [wx, wy] = this.renderer.camera.toWorld(x, y);
          const target = this.renderer.pick(this.sim, x, y, true);
          this.view.drag = { crew: this.dragCrew, x: wx, y: wy, target };
          this.view.hover = target;
        } else this.renderer.camera.pan(dx, dy);
        this.driver.sendCursor?.(...this.renderer.camera.toWorld(x, y));
      },
      dragEnd: (x, y, claimed) => {
        canvas.classList.remove('grab');
        if (claimed && this.dragCrew >= 0) {
          const target = this.renderer.pick(this.sim, x, y, true);
          if (target !== NONE) {
            const task = crewTaskFor(this.sim, target);
            this.issue({ t: 'dispatch', target, crew: this.dragCrew, task }, target);
          }
          this.dragCrew = -1;
          this.view.drag = null;
          this.view.hover = NONE;
        }
      },
      pinch: (cx, cy, f, dx, dy) => {
        this.renderer.camera.pan(dx, dy);
        this.renderer.camera.zoomAt(cx, cy, f);
      },
      wheel: (x, y, f) => this.renderer.camera.zoomAt(x, y, f),
      hover: (x, y) => {
        const r = this.renderer.pick(this.sim, x, y, false);
        this.view.hover = r;
        canvas.classList.toggle('point', r !== NONE);
        this.driver.sendCursor?.(...this.renderer.camera.toWorld(x, y));
      },
    });

    this.keyHandler = (e) => this.key(e);
    window.addEventListener('keydown', this.keyHandler);
    this.resizeHandler = () => this.resize();
    window.addEventListener('resize', this.resizeHandler);
    this.visHandler = () => {
      if (document.hidden && this.driver.canPause && this.speed > 0 && !cfg.watch) this.setSpeed(0);
    };
    document.addEventListener('visibilitychange', this.visHandler);
    this.resize();
    this.renderer.fitWorld(this.sim);
    if (window.innerHeight <= 420 || window.innerWidth <= 560) this.hud.foldFeed(true);
    if (cfg.watch || cfg.quickStart || cfg.mode === 'campaign') this.speed = 1;
    else this.showIntro();
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  applySettings(): void {
    const st = save().settings;
    const sysReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    this.view.reducedMotion = st.reducedMotion ?? sysReduced;
    this.view.colorblind = st.colorblind;
    this.view.textScale = st.textScale;
    const look = lookOf(save().capsules);
    audio.soundPack = look.sound;
    this.repairEffect = look.repair;
    this.view.look = { crewColor: look.crewColor, crewShape: look.crewShape, backdrop: look.backdrop, backdropTint: st.colorblind ? '' : look.backdropTint, particle: look.particle, chassis: look.chassis };
    const forced = this.sim.params.hintOverride;
    const base = st.hints === 'auto' ? this.sim.def.hints : st.hints;
    this.view.hints = forced === 2 ? 'none' : forced === 1 ? 'partial' : base;
    document.body.classList.toggle('reduced', this.view.reducedMotion);
    document.body.classList.toggle('cb', st.colorblind);
    document.documentElement.style.setProperty('--text-scale', String(st.textScale));
    audio.setVolumes(st.volumes);
    audio.setMuted(st.muted);
  }

  private resize(): void {
    const w = window.innerWidth;
    const hh = window.innerHeight;
    this.renderer.resize(w, hh, window.devicePixelRatio || 1);
    // keep fitted content clear of the HUD: top bar, incident feed on the left, coach at the bottom
    const narrow = w <= 560;
    const short = hh <= 420;
    // on phones the map gets the whole screen and the incident list starts folded
    this.renderer.camera.insets = { l: narrow || short ? 0 : Math.min(300, w * 0.3), t: short ? 44 : 64, r: 0, b: narrow || short ? 0 : 40 };
  }

  private showIntro(): void {
    const def = this.sim.def;
    const chk = checkModifiers(this.cfg.mods, def.mechanics);
    const start = () => {
      audio.unlock();
      audio.click();
      this.intro?.remove();
      this.intro = null;
      this.setSpeed(1);
    };
    this.speed = 0;
    this.intro = h('div', { class: 'banner' },
      h('div', { class: 'card panel', role: 'dialog', 'aria-label': def.title },
        h('div', { class: 'meta' }, def.level ? `Level ${def.level}${def.chapter ? ` · Chapter ${def.chapter}` : ''}` : this.cfg.mode),
        h('h1', null, def.title),
        h('p', { class: 'brief' }, ...termText(def.brief, def.mechanics)),
        h('ul', { class: 'obj' }, ...(this.sim.objectives.length
          ? this.sim.objectives.map((o) => h('li', null, ...termText(o.label, def.mechanics)))
          : [h('li', null, this.sim.params.sandbox ? 'Select anything to fix it or to break it on purpose' : 'Keep public trust above zero for as long as you can')])),
        this.cfg.mods.length ? h('div', { class: 'mods' }, ...this.cfg.mods.flatMap((m) => [h('span', { class: 'chip hot', title: modifier(m).desc }, modifier(m).name), modifierMark(m, def.mechanics)]), h('span', { class: 'chip' }, `score ×${chk.mult}`)) : null,
        ...chk.warnings.map((w) => h('p', { class: 'note' }, w)),
        h('div', { class: 'row-buttons' },
          h('button', { class: 'btn', onclick: () => this.cfg.onQuit() }, icon('back'), 'Back'),
          h('button', { class: 'btn primary', autofocus: true, onclick: start }, icon('play'), 'Start shift', h('span', { class: 'kbd' }, 'Enter')),
        ),
      ),
    );
    this.root.append(this.intro);
    (this.intro.querySelector('.btn.primary') as HTMLElement | null)?.focus();
  }

  get currentSpeed(): number { return this.speed; }

  setSpeed(v: number): void {
    if ((v === 0 && !this.driver.canPause) || (v !== 0 && v !== 1 && !this.driver.canSpeed)) return;
    this.speed = v;
    this.hud.setSpeed(v);
  }

  private frame(t: number): void {
    if (this.ended) return;
    this.raf = requestAnimationFrame((tt) => this.frame(tt));
    const dt = Math.min(0.1, (t - this.last) / 1000);
    this.last = t;
    const sim = this.sim;
    if (!this.intro && (!this.menuEl || !this.driver.canPause)) {
      if (this.cfg.watch) this.advanceReplay(dt);
      else this.driver.advance(dt, this.speed * this.modSpeed);
    }
    if (!this.intro) this.rewindBuf?.sample();
    this.delay?.record();
    for (const e of sim.drain()) this.onEvent(e);
    // tutorial
    if (this.tutorial && !this.tutorial.done) {
      const c = this.tutorial.update(this.view.selected);
      this.hud.setCoach(c?.text ?? null, c?.index ?? 0, c?.total ?? 0);
      this.view.spotlight = c?.focus ?? NONE;
    } else if (this.tutorial) {
      this.hud.setCoach(null);
      this.view.spotlight = NONE;
    }
    this.view.cursors = this.driver.cursors();
    this.view.pings = this.driver.pings();
    if (this.holdRef !== NONE) this.view.trace = this.traceDeps(this.holdRef);
    if (this.nudger) {
      const running = !this.intro && !this.menuEl && !this.defeat && this.speed > 0;
      this.nudger.update(dt, running, this.view.selected, this.view.hints);
      this.view.nudge = this.nudger.view;
      this.radial.nudge(this.nudger.pulse && !this.view.reducedMotion ? 'pulse' : this.nudger.pulse ? 'mark' : null);
    }
    this.renderer.draw(sim, this.view, t / 1000, dt);
    const watched = this.cfg.watch;
    if (watched && (sim.tick >= watched.ticks || sim.status !== 'running')) {
      this.ended = true;
      audio.ambience(0, false);
      const matches = sim.tick === watched.ticks && stateHash(sim) === watched.finalHash;
      const status = sim.status === 'won' ? 'Shift survived' : sim.status === 'lost' ? 'Shift lost' : 'Recording stopped';
      this.root.append(h('div', { class: 'banner' }, h('div', { class: 'card panel', role: 'dialog', 'aria-label': 'End of replay' },
        h('h1', null, status),
        h('p', null, matches ? `Replay verified · ${fmtT(sim.time)}` : 'Playback differs from the saved result.'),
        h('button', { class: 'btn primary', onclick: () => this.cfg.onQuit() }, icon('back'), 'Back'),
      )));
      return;
    }
    // radial follows the selection on screen
    const sel = this.view.selected;
    if (sel !== NONE && !this.cfg.watch) {
      const p = sim.refPos(sel);
      const [sx, sy] = this.renderer.camera.toScreen(p.x, p.y);
      const list = actionsFor(sim, sel);
      if (sx > -40 && sy > -40 && sx < this.renderer.camera.w + 40 && sy < this.renderer.camera.h + 40) this.radial.show(list, sx, sy, this.renderer.camera.w, this.renderer.camera.h);
      else this.radial.hide();
    } else this.radial.hide();
    // DOM updates at 8 Hz
    this.uiTimer += dt;
    if (this.uiTimer > 0.125) {
      this.uiTimer = 0;
      this.hud.update(this.cfg.watch ? `Replay · ${fmtT(sim.time)}` : this.driver.status() ?? undefined);
      this.inspector.update();
      const stress = Math.min(1, (1 - sim.avgHappy) * 2 + sim.incidents.size * 0.03 + (sim.trust < 40 ? 0.3 : 0));
      audio.ambience(stress, this.speed > 0 && !this.intro && sim.status === 'running');
    }
    if (this.fpsEl) {
      this.frames++;
      this.fpsT += dt;
      if (this.fpsT > 0.5) {
        this.fpsEl.textContent = `${Math.round(this.frames / this.fpsT)} fps · tick ${sim.tick}`;
        this.frames = 0;
        this.fpsT = 0;
      }
    }
  }

  private advanceReplay(dt: number): void {
    const r = this.cfg.watch!;
    const sim = this.sim;
    this.watchSeconds += dt * this.speed * this.modSpeed;
    const steps = Math.floor(this.watchSeconds / sim.dt);
    this.watchSeconds -= steps * sim.dt;
    for (let k = 0; k < steps && sim.tick < r.ticks && sim.status === 'running'; k++) {
      while (this.watchIdx < r.actions.length && r.actions[this.watchIdx]!.tick === sim.tick) {
        sim.pending.push({ tick: sim.tick, action: r.actions[this.watchIdx]!.action });
        this.watchIdx++;
      }
      sim.step();
    }
  }

  private onEvent(e: SimEvent): void {
    const sim = this.sim;
    const st = save().settings;
    const mine = e.player === undefined || e.player === this.driver.player;
    this.renderer.onEvent(sim, e.type, e.ref, this.repairEffect);
    switch (e.type) {
      case 'incident':
        this.tutorial?.note('incident');
        audio.incident(e.sev ?? 1);
        if ((e.sev ?? 1) >= 2 && st.haptics) navigator.vibrate?.(30);
        break;
      case 'trip':
        audio.trip();
        if (st.screenShake && !this.view.reducedMotion) this.renderer.fx.shake = 6;
        if (st.haptics) navigator.vibrate?.([20, 40, 20]);
        this.hud.toast(e.text ?? 'Trip', 'fail');
        break;
      case 'repaired':
        this.tutorial?.note('repaired');
        audio.repaired();
        break;
      case 'resolved':
        this.tutorial?.note('repaired');
        break;
      case 'combo':
        audio.combo(e.n ?? 2);
        this.hud.toast(e.text ?? `Chain repair ×${e.n}`, 'combo');
        if (st.haptics) navigator.vibrate?.(15);
        break;
      case 'forecast':
        audio.forecast();
        this.hud.toast((e.text ?? '').replace(/^forecast: /, 'Forecast: '), 'warn', 4500);
        break;
      case 'event':
        this.tutorial?.note('event');
        if (e.kind?.endsWith('End')) this.hud.toast(e.text ?? '', 'ok');
        else {
          audio.event();
          this.hud.toast(e.text ?? '', 'fail', 4000);
        }
        break;
      case 'reject':
        if (mine) {
          audio.reject();
          this.hud.toast(e.text ?? 'Not possible', 'warn');
        }
        break;
      case 'prevented':
        this.hud.toast(e.text ?? 'Failure prevented', 'ok');
        break;
      case 'message':
        this.hud.toast(e.text ?? '', '', 5000);
        break;
      case 'objective':
        this.hud.toast(e.text ?? '', 'ok');
        break;
      case 'won':
      case 'lost':
        if (this.cfg.watch) break;
        if (e.type === 'lost' && this.rewindBuf?.size) this.showDefeat(e.text ?? '');
        else this.finish(e.type, e.text ?? '');
        break;
    }
  }

  /**
   * Component kinds the player has not met get a small glint until one of
   * them is selected or the shift ends. A brand-new player has met nothing,
   * so on the very first map nothing is marked as new.
   */
  private markFresh(): void {
    const s = save();
    const kinds = new Set([...this.sim.nodes.map((n) => n.t), ...this.sim.links.map((l) => l.k)]);
    if (!s.seen.length) {
      s.seen = [...kinds];
      commit();
      return;
    }
    const seen = new Set(s.seen);
    const fresh = new Set([...kinds].filter((k) => !seen.has(k)));
    this.view.fresh = fresh.size ? fresh : null;
  }

  /** Remember the kinds on this map as met. */
  private meet(kinds: Iterable<string>): void {
    const s = save();
    const seen = new Set(s.seen);
    let added = false;
    for (const k of kinds) {
      if (!seen.has(k)) {
        seen.add(k);
        added = true;
      }
      this.view.fresh?.delete(k);
    }
    if (this.view.fresh && !this.view.fresh.size) this.view.fresh = null;
    if (added) {
      s.seen = [...seen];
      commit();
    }
  }

  private finish(status: 'won' | 'lost', reason: string): void {
    if (this.ended) return;
    if (!this.cfg.watch && this.cfg.mode !== 'spectator') this.meet([...this.sim.nodes.map((n) => n.t), ...this.sim.links.map((l) => l.k)]);
    if (status === 'won') audio.won();
    else audio.lost();
    audio.ambience(0, false);
    const sim = this.sim;
    const score = computeScore(sim, this.multiplier);
    const replay = recordReplay(sim, this.cfg.mods);
    // let the last frame breathe before the results screen
    setTimeout(() => {
      if (!this.root.isConnected) return;
      this.cfg.onEnd({ status, reason, score, def: this.cfg.def, mods: this.cfg.mods, mode: this.cfg.mode, replay, time: sim.time, ranked: this.ranked, rootFixes: sim.score.rootActions, rewinds: this.rewindBuf?.count });
    }, this.view.reducedMotion ? 200 : 1400);
    this.ended = true;
    // keep rendering the final state behind the results
    const loop = (t: number) => {
      if (!this.root.isConnected) return;
      this.renderer.draw(sim, this.view, t / 1000, 0.016);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  // ------------------------------------------------------------ rewind

  /** Defeat in a rewind level: a small bar over the board instead of the results screen. */
  private showDefeat(reason: string): void {
    if (this.defeat) return;
    audio.lost();
    audio.ambience(0, false);
    this.setSpeed(0);
    const bar = h('div', { class: 'rewind-bar panel', role: 'group', 'aria-label': 'Shift lost' },
      h('div', { class: 'rw-text' }, h('strong', null, 'Shift lost'), h('span', null, reason)),
      h('div', { class: 'rw-buttons' },
        h('button', { class: 'btn primary', onclick: () => this.rewind() }, icon('reboot'), `Rewind ${REWIND_S} s`, h('span', { class: 'kbd' }, 'R')),
        h('button', { class: 'btn', onclick: () => this.restart() }, 'Restart', h('span', { class: 'kbd' }, 'Enter')),
        h('button', { class: 'btn', onclick: () => this.giveUp() }, 'Results'),
      ),
    );
    this.defeat = { bar, reason };
    this.root.append(bar);
    bar.querySelector<HTMLElement>('.btn.primary')?.focus({ preventScroll: true });
  }

  private clearDefeat(): void {
    this.defeat?.bar.remove();
    this.defeat = null;
  }

  private giveUp(): void {
    const reason = this.defeat?.reason ?? this.sim.endReason;
    this.clearDefeat();
    this.finish('lost', reason);
  }

  private restart(): void {
    if (this.cfg.onRestart) this.cfg.onRestart();
    else this.giveUp();
  }

  /** Put the sim back about 15 s, paused, so the player can look before resuming. */
  rewind(): void {
    const buf = this.rewindBuf;
    if (!buf || this.ended) return;
    const t = buf.rewind(REWIND_S);
    if (t === null) return;
    this.clearDefeat();
    this.closeMenu();
    this.sim.drain();
    this.delay?.reset();
    this.select(NONE);
    this.setSpeed(0);
    audio.click();
    this.hud.update(this.driver.status() ?? undefined);
    this.hud.toast(`Back to ${fmtT(t)}. Press Space to resume.`, 'ok', 5000);
  }

  // ------------------------------------------------------------ input

  private tap(x: number, y: number, touch: boolean): void {
    audio.unlock();
    if (this.cfg.watch) return;
    const edge = this.renderer.pickEdgeMarker(x, y);
    if (edge !== NONE) {
      this.focus(edge, true);
      return;
    }
    const r = this.renderer.pick(this.sim, x, y, touch);
    this.select(r === this.view.selected ? NONE : r);
  }

  private holdStart(x: number, y: number, touch: boolean): void {
    const r = this.renderer.pick(this.sim, x, y, touch);
    if (this.driver.sendPing) {
      const [wx, wy] = this.renderer.camera.toWorld(x, y);
      const affected = r !== NONE && [...this.sim.incidents.values()].some(fault => fault.root === r || fault.target === r);
      const kind = affected ? 'danger' : 'look';
      this.driver.sendPing({ x: wx, y: wy, kind, label: r !== NONE ? this.sim.refName(r) : undefined });
    }
    if (r === NONE) return;
    this.holdRef = r;
    this.nudger?.touch();
    if (save().settings.haptics) navigator.vibrate?.(10);
  }

  /** What this entity depends on and what depends on it (one hop each way, plus the blame chain). */
  private traceDeps(r: Ref): Ref[] {
    const sim = this.sim;
    const out = new Set<Ref>();
    if (r >= LINK_BASE) {
      const l = sim.links[r - LINK_BASE]!;
      out.add(l.a);
      out.add(l.b);
    } else {
      for (let j = 0; j < sim.links.length; j++) {
        const l = sim.links[j]!;
        if (l.a === r) out.add(l.b);
        else if (l.b === r) out.add(l.a);
      }
    }
    for (const c of traceChain(sim, r).chain) out.add(c);
    return [...out];
  }

  select(r: Ref): void {
    if (r !== this.view.selected && r !== NONE) {
      audio.select();
      this.tutorial?.note('selected');
      if (this.view.fresh) this.meet([r >= LINK_BASE ? this.sim.links[r - LINK_BASE]!.k : this.sim.nodes[r]!.t]);
    }
    this.view.selected = r;
    this.inspector.show(r);
    if (r !== NONE) this.keepVisible(r);
  }

  /** If the inspector panel would cover the selection, slide the map over. */
  private keepVisible(r: Ref): void {
    const cam = this.renderer.camera;
    const p = this.sim.refPos(r);
    const [sx, sy] = cam.toScreen(p.x, p.y);
    const panel = this.inspector.el.getBoundingClientRect();
    if (!panel.width) return;
    const covered = sx > panel.left - 50 && sx < panel.right + 20 && sy > panel.top - 20 && sy < panel.bottom + 20;
    if (!covered) return;
    const narrow = panel.left < cam.w * 0.2;
    const tx = narrow ? sx : Math.min(sx, panel.left - 120);
    const ty = narrow ? Math.min(sy, panel.top - 80) : sy;
    const [wx0, wy0] = cam.toWorld(sx, sy);
    const [wx1, wy1] = cam.toWorld(tx, ty);
    cam.flyTo(cam.x + (wx0 - wx1), cam.y + (wy0 - wy1), cam.zoom);
  }

  focus(r: Ref, select: boolean): void {
    if (r === NONE) return;
    const p = this.sim.refPos(r);
    const cam = this.renderer.camera;
    cam.flyTo(p.x, p.y, Math.max(cam.zoom, 0.75));
    if (select) this.select(r);
  }

  private act(a: UiAction): void {
    audio.unlock();
    if (a.reason) {
      audio.reject();
      this.hud.toast(a.reason, 'warn');
      return;
    }
    this.issue(a.action, this.view.selected);
  }

  private issue(action: Action, target: Ref): void {
    if (this.cfg.watch) return;
    const err = this.driver.issue(action);
    if (err) {
      audio.reject();
      this.hud.toast(err, 'warn');
      return;
    }
    this.tutorial?.note('action');
    this.nudger?.touch();
    if (action.t === 'dispatch') {
      this.tutorial?.note('dispatched');
      audio.dispatch();
    } else audio.command();
    if (target !== NONE) {
      const p = this.sim.refPos(target);
      this.renderer.fx.ring(p.x, p.y, '#ffffff', 40, 0.4);
    }
  }

  private nextIncident(): void {
    const list = [...this.sim.incidents.values()].sort((a, b) => b.sev - a.sev || a.start - b.start);
    if (!list.length) return;
    const refs = [...new Set(list.map((i) => (this.view.hints !== 'none' ? i.root : i.target)))];
    const k = refs.indexOf(this.view.selected);
    this.focus(refs[(k + 1) % refs.length]!, true);
  }

  private key(e: KeyboardEvent): void {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if (e.key === 'Escape' && closePopover()) return;
    if (e.target instanceof HTMLElement && e.target.closest('.hbtn, .parallel-link') && (e.key === ' ' || e.key === 'Enter')) return;
    if (this.defeat && !this.menuEl) {
      const onBtn = e.target instanceof HTMLElement && e.target.closest('.rewind-bar button');
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        this.rewind();
        return;
      }
      if (e.key === 'Enter' && !onBtn) {
        e.preventDefault();
        this.restart();
        return;
      }
    }
    if (this.intro) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        (this.intro.querySelector('.btn.primary') as HTMLElement | null)?.click();
      } else if (e.key === 'Escape') this.cfg.onQuit();
      return;
    }
    if (this.menuEl) {
      if (e.key === 'Escape') this.closeMenu();
      return;
    }
    const cam = this.renderer.camera;
    switch (e.key) {
      case ' ':
        e.preventDefault();
        this.setSpeed(this.speed === 0 ? 1 : 0);
        break;
      case 'Escape':
        if (this.view.selected !== NONE) this.select(NONE);
        else this.openMenu();
        break;
      case ']':
        this.inspector.nextParallel();
        break;
      case '?':
      case 'h':
      case 'H':
        this.inspector.toggleHelp();
        break;
      case 'Tab':
        e.preventDefault();
        this.nextIncident();
        break;
      case 'r':
      case 'R': {
        if (this.view.selected !== NONE && this.view.hints !== 'none') this.focus(traceChain(this.sim, this.view.selected).root, true);
        break;
      }
      case 'f':
      case 'F':
        this.renderer.fitWorld(this.sim, false);
        break;
      case '+':
      case '=':
        cam.zoomAt(cam.w / 2, cam.h / 2, 1.2);
        break;
      case '-':
      case '_':
        cam.zoomAt(cam.w / 2, cam.h / 2, 1 / 1.2);
        break;
      case ',':
        this.setSpeed(Math.max(this.driver.canPause ? 0 : 1, this.speed - 1));
        break;
      case '.':
        this.setSpeed(Math.min(this.driver.canSpeed ? 2 : 1, this.speed + 1));
        break;
      case 'ArrowLeft':
      case 'a':
        cam.pan(60, 0);
        break;
      case 'ArrowRight':
      case 'd':
        cam.pan(-60, 0);
        break;
      case 'ArrowUp':
      case 'w':
        cam.pan(0, 60);
        break;
      case 'ArrowDown':
      case 's':
        cam.pan(0, -60);
        break;
      case 'm':
      case 'M': {
        const st = save().settings;
        st.muted = !st.muted;
        audio.setMuted(st.muted);
        this.hud.toast(st.muted ? 'Sound off' : 'Sound on');
        break;
      }
      default:
        if (/^[1-6]$/.test(e.key) && this.view.selected !== NONE) {
          const list = actionsFor(this.sim, this.view.selected);
          const a = list[Number(e.key) - 1];
          if (a) this.act(a);
        }
    }
  }

  // ------------------------------------------------------------ pause menu

  openMenu(): void {
    if (this.menuEl) return;
    const wasSpeed = this.speed;
    if (this.driver.canPause) this.setSpeed(0);
    const close = () => {
      this.closeMenu();
      if (this.driver.canPause) this.setSpeed(wasSpeed || 1);
    };
    this.menuEl = h('div', { class: 'modal-back', onclick: (e: Event) => { if (e.target === this.menuEl) close(); } },
      h('div', { class: 'modal panel', role: 'dialog', 'aria-label': 'Paused' },
        h('h2', null, this.driver.canPause ? 'Paused' : 'Menu'),
        h('p', { class: 'note' }, this.sim.def.title),
        h('button', { class: 'btn primary', onclick: close }, icon('play'), 'Resume'),
        this.rewindBuf?.size ? h('button', { class: 'btn', onclick: () => this.rewind() }, icon('reboot'), `Rewind ${REWIND_S} s`) : null,
        this.cfg.onRestart && !this.cfg.watch ? h('button', { class: 'btn', onclick: () => { this.closeMenu(); this.cfg.onRestart!(); } }, icon('reboot'), 'Restart level') : null,
        h('button', { class: 'btn', onclick: () => { this.renderer.fitWorld(this.sim, false); close(); } }, icon('zoomfit'), 'Show whole map'),
        this.cfg.openManual ? h('button', { class: 'btn', onclick: () => this.cfg.openManual!() }, icon('book'), 'Reference manual') : null,
        this.cfg.openSettings ? h('button', { class: 'btn', onclick: () => this.cfg.openSettings!() }, icon('gear'), 'Settings') : null,
        h('button', { class: 'btn danger', onclick: () => { this.closeMenu(); this.cfg.onQuit(); } }, icon('back'), 'Leave level'),
        h('p', { class: 'note' }, 'Keys: Space pause · Tab next incident · R root cause · 1–6 actions · F fit · M mute'),
      ),
    );
    this.root.append(this.menuEl);
  }

  closeMenu(): void {
    this.menuEl?.remove();
    this.menuEl = null;
    this.applySettings();
  }

  /** A message for the player that is not about the simulation (e.g. a stale replay). */
  notice(text: string): void {
    this.hud.toast(text, 'warn', 7000);
  }

  /** Called by the app when an overlay (settings, manual) closes. */
  refresh(): void {
    this.applySettings();
  }

  /** Crews currently idle, for the bot/tests. */
  idleCrews(): number {
    return this.sim.crews.filter((c) => c.mode === CrewMode.Idle).length;
  }

  statusOf(i: number) {
    return nodeStatus(this.sim, i);
  }

  dispose(): void {
    this.ended = true;
    cancelAnimationFrame(this.raf);
    this.gestures.dispose();
    this.driver.dispose();
    window.removeEventListener('keydown', this.keyHandler);
    window.removeEventListener('resize', this.resizeHandler);
    document.removeEventListener('visibilitychange', this.visHandler);
    audio.ambience(0, false);
    this.root.remove();
  }
}
