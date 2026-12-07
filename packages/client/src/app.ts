/**
 * Screen flow: title → level select → play → results, plus settings and the
 * manual as overlays. The title screen runs a live simulation behind the menu.
 */
import { createGame, type ScenarioDef, type Sim, checkModifiers } from '@entropy/engine';
import { Renderer, defaultView } from '@entropy/render';
import { datacenter } from '@entropy/content';
import { levelNumber, loadLevel } from '@entropy/procgen';
import { campaignScreen } from './ui/campaign.ts';
import { audio } from './audio.ts';
import { GameScreen, type GameConfig, type GameResult, type Mode } from './game.ts';
import { h, clear, icon } from './ui/dom.ts';
import { manualScreen } from './ui/manual.ts';
import { settingsScreen } from './ui/settings.ts';
import { save, commit, record } from './store.ts';

export class App {
  private game: GameScreen | null = null;
  private overlay: HTMLElement | null = null;
  private screen: HTMLElement | null = null;
  private attract: { sim: Sim; r: Renderer; raf: number } | null = null;

  constructor(readonly canvas: HTMLCanvasElement, readonly ui: HTMLElement) {
    document.addEventListener('pointerdown', () => audio.unlock(), { once: true });
    document.addEventListener('keydown', () => audio.unlock(), { once: true });
  }

  start(): void {
    const hash = location.hash.slice(1);
    if (hash.startsWith('play=')) {
      const id = decodeURIComponent(hash.slice(5));
      const def = this.findScenario(id);
      if (def) return this.play(def, [], 'quick');
    }
    this.title();
  }

  // ------------------------------------------------------------ helpers

  private show(el: HTMLElement): void {
    this.screen?.remove();
    this.screen = el;
    this.ui.append(el);
    (el.querySelector('button') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  private openOverlay(el: HTMLElement): void {
    this.overlay?.remove();
    this.overlay = el;
    el.style.zIndex = '10';
    this.ui.append(el);
  }

  private closeOverlay(): void {
    this.overlay?.remove();
    this.overlay = null;
    this.game?.refresh();
  }

  /** Any playable definition by id: campaign levels are rebuilt from their number. */
  findScenario(id: string): ScenarioDef | null {
    const n = levelNumber(id);
    if (n !== null && id.startsWith('main:')) return loadLevel(n);
    return null;
  }

  // ------------------------------------------------------------ attract mode

  private startAttract(): void {
    if (this.attract) return;
    const sim = createGame(datacenter());
    const r = new Renderer(this.canvas);
    const view = defaultView();
    view.hints = 'full';
    const st = save().settings;
    view.reducedMotion = st.reducedMotion ?? (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
    view.colorblind = st.colorblind;
    const resize = () => {
      r.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
      r.fitWorld(sim);
      r.camera.zoom *= 1.25;
    };
    resize();
    window.addEventListener('resize', resize);
    let last = performance.now();
    let acc = 0;
    const loop = (t: number) => {
      if (!this.attract) {
        window.removeEventListener('resize', resize);
        return;
      }
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      acc += dt;
      while (acc >= sim.dt) {
        if (sim.status !== 'running' || sim.time > sim.def.duration - 5) {
          // loop the shift
          this.attract.sim = createGame(datacenter());
        }
        this.attract.sim.step();
        acc -= sim.dt;
      }
      this.attract.sim.drain();
      if (!view.reducedMotion) {
        r.camera.x += Math.sin(t / 9000) * 0.15;
        r.camera.y += Math.cos(t / 11000) * 0.1;
      }
      r.draw(this.attract.sim, view, t / 1000, dt);
      this.attract.raf = requestAnimationFrame(loop);
    };
    this.attract = { sim, r, raf: requestAnimationFrame(loop) };
  }

  private stopAttract(): void {
    if (!this.attract) return;
    cancelAnimationFrame(this.attract.raf);
    this.attract = null;
  }

  // ------------------------------------------------------------ screens

  title(): void {
    this.endGame();
    this.startAttract();
    const s = save();
    const item = (ic: Parameters<typeof icon>[0], label: string, hint: string, fn: () => void, primary = false) =>
      h('button', { class: `btn${primary ? ' primary' : ''}`, onclick: () => { audio.click(); fn(); } }, icon(ic), label, h('small', null, hint));
    const totalStars = Object.values(s.progress).reduce((a, r) => a + r.stars, 0);
    this.show(h('div', { class: 'screen' },
      h('div', { class: 'title-screen' },
        h('div', null,
          h('h1', { class: 'logo' }, 'ENTR', h('span', { class: 'flick' }, 'O'), 'PY'),
          h('div', { class: 'tagline' }, 'Everything is down'),
          h('p', { class: 'pitch' }, 'Phones, power, networks and datacenters, all failing at once and all depending on each other. Find what actually broke. Fix that.'),
          h('p', { class: 'note' }, `${s.name} · ${totalStars} ★ · ${s.stats.won} shifts survived`),
        ),
        h('nav', { class: 'menu panel', 'aria-label': 'Main menu' },
          item('play', 'Campaign', '1000 shifts', () => this.levels(), true),
          item('book', 'Reference manual', 'how it works', () => this.openOverlay(manualScreen(() => this.closeOverlay()))),
          item('gear', 'Settings', 'sound, access', () => this.openOverlay(settingsScreen(() => this.closeOverlay(), () => {}))),
        ),
      ),
    ));
  }

  levels(focus?: number): void {
    this.endGame();
    this.startAttract();
    this.show(campaignScreen({ back: () => this.title(), play: (n) => this.playLevel(n) }, focus));
  }

  /** Build a campaign level (up to a second on a big map), then start it. */
  playLevel(n: number): void {
    const wait = h('div', { class: 'screen' }, h('div', { class: 'preparing panel', role: 'status' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), `Preparing level ${n}…`));
    this.show(wait);
    // two frames: one to paint the notice, one to be sure it is on screen
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const def = loadLevel(n);
      this.play(def, [], 'campaign');
    }));
  }

  play(def: ScenarioDef, mods: string[], mode: Mode, extra: Partial<GameConfig> = {}): void {
    this.stopAttract();
    this.endGame();
    this.screen?.remove();
    this.screen = null;
    const cfg: GameConfig = {
      def, mods, mode,
      onEnd: (r) => this.results(r),
      onQuit: () => this.levels(def.level),
      onRestart: () => this.play(def, mods, mode, extra),
      openSettings: () => this.openOverlay(settingsScreen(() => this.closeOverlay(), () => this.game?.refresh())),
      openManual: () => this.openOverlay(manualScreen(() => this.closeOverlay())),
      ...extra,
    };
    this.game = new GameScreen(this.canvas, this.ui, cfg);
  }

  private endGame(): void {
    this.game?.dispose();
    this.game = null;
  }

  /** Record the result, then show the score breakdown. */
  results(r: GameResult): void {
    const s = save();
    const rec = record(r.def.id);
    const chk = checkModifiers(r.mods);
    const prevBest = rec.best;
    const won = r.status === 'won';
    rec.plays++;
    s.stats.played++;
    s.stats.playSeconds += r.time;
    s.stats.combos += r.score.combos;
    s.stats.bestCombo = Math.max(s.stats.bestCombo, r.score.bestCombo);
    s.stats.prevented += r.score.prevented;
    let tokens = 0;
    let newBest = false;
    if (won) {
      rec.wins++;
      s.stats.won++;
      if (r.ranked && r.score.total > rec.best) {
        rec.best = r.score.total;
        newBest = prevBest > 0;
      }
      if (r.score.stars > rec.stars) {
        tokens += r.score.stars - rec.stars;
        rec.stars = r.score.stars;
      }
      if (r.ranked) rec.byMods[chk.key] = Math.max(rec.byMods[chk.key] ?? 0, r.score.total);
    }
    s.capsules.tokens += tokens;
    s.replays.unshift({ id: `${Date.now().toString(36)}`, scenarioId: r.def.id, title: r.def.title, date: Date.now(), score: r.score.total, status: r.status, data: r.replay });
    s.replays = s.replays.slice(0, 20);
    commit(true);

    const rows = r.score.parts.map((p) => h('tr', null, h('td', null, p.label), h('td', { class: p.points < 0 ? 'neg' : '' }, p.points.toLocaleString())));
    const card = h('div', { class: 'results panel', role: 'dialog', 'aria-label': won ? 'Shift survived' : 'Shift lost' },
      h('h1', { style: `color:${won ? 'var(--ok)' : 'var(--fail)'}` }, won ? 'SHIFT SURVIVED' : 'SHIFT LOST'),
      h('div', { class: 'why' }, r.reason),
      won ? h('div', { class: 'stars', 'aria-label': `${r.score.stars} stars` }, '★'.repeat(r.score.stars) + '☆'.repeat(3 - r.score.stars)) : null,
      h('div', { class: 'big' }, r.score.total.toLocaleString()),
      r.score.multiplier !== 1 ? h('div', { class: 'note' }, `includes modifier multiplier ×${r.score.multiplier}`) : null,
      newBest ? h('div', { class: 'pb' }, 'New personal best') : null,
      !r.ranked ? h('div', { class: 'note' }, 'Practice run: not ranked') : null,
      h('table', null, h('tbody', null, ...rows)),
      h('div', { class: 'note' }, `Uptime ${Math.round(r.score.uptime * 100)}% · diagnosis ${Math.round(r.score.diagnostic * 100)}% · best chain ×${r.score.bestCombo} · ${r.score.prevented} failures prevented`),
      tokens ? h('p', null, `+${tokens} recovery capsule token${tokens > 1 ? 's' : ''}`) : null,
      h('div', { class: 'row-buttons', style: 'margin-top:14px' },
        h('button', { class: 'btn', onclick: () => this.levels(r.def.level) }, 'Campaign'),
        won && r.def.id.startsWith('main:') && r.def.level ? h('button', { class: 'btn primary', onclick: () => this.playLevel(r.def.level! + 1) }, icon('play'), 'Next level') : null,
        h('button', { class: 'btn', onclick: () => this.play(r.def, r.mods, r.mode, { watch: r.replay }) }, icon('film'), 'Watch replay'),
        h('button', { class: `btn${won ? '' : ' primary'}`, onclick: () => this.play(r.def, r.mods, r.mode) }, icon('reboot'), won ? 'Replay' : 'Retry'),
      ),
    );
    this.endGame();
    this.startAttract();
    this.show(h('div', { class: 'screen' }, card));
  }
}

export function mount(): App {
  const canvas = document.getElementById('board') as HTMLCanvasElement;
  const ui = document.getElementById('ui') as HTMLElement;
  clear(ui);
  const app = new App(canvas, ui);
  app.start();
  return app;
}
