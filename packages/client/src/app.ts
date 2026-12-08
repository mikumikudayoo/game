/**
 * Screen flow: title → level select → play → results, plus settings and the
 * manual as overlays. The title screen runs a live simulation behind the menu.
 */
import { createGame, type ReplayData, type ScenarioDef, type Sim, checkModifiers, fmtT } from '@entropy/engine';
import { Renderer, defaultView } from '@entropy/render';
import { datacenter, lookOf } from '@entropy/content';
import {
  dailyLevel, decodeChallenge, defFingerprint, encodeChallenge, endlessLevel, levelId, levelNumber, loadLevel, modeLock, newSeed, previewLevel,
  MAIN, resolveScenario, sandboxLevel, weeklyLevel,
} from '@entropy/procgen';
import type { RaceStanding, SavedReplay, ServerMsg } from '@entropy/protocol';
import { campaignScreen } from './ui/campaign.ts';
import { capsuleScreen } from './ui/capsules.ts';
import { modesScreen, type ModesState } from './ui/modes.ts';
import { modNames, modPicker } from './ui/modpicker.ts';
import { replaysScreen } from './ui/replays.ts';
import { audio } from './audio.ts';
import { GameScreen, type GameConfig, type GameResult, type Mode } from './game.ts';
import { h, clear, icon } from './ui/dom.ts';
import { manualScreen } from './ui/manual.ts';
import { settingsScreen } from './ui/settings.ts';
import { MpModel, multiplayerScreen, newDraft, standingsList, type MpDraft } from './ui/multiplayer.ts';
import { LocalDriver } from './driver.ts';
import { NetClient, NetDriver, wsUrl } from './net.ts';
import { cloud } from './sync.ts';
import { save, commit, record } from './store.ts';
import { devEnabled, Spectator, type SpectatorStatus } from './spectator.ts';

export class App {
  private game: GameScreen | null = null;
  private overlay: HTMLElement | null = null;
  private screen: HTMLElement | null = null;
  private attract: { sim: Sim; r: Renderer; raf: number } | null = null;
  /** modifiers chosen for campaign play; kept for the session */
  private campaignMods: string[] = [];
  private modesState: ModesState = {};
  private net: NetClient | null = null;
  private netKey = '';
  private mp = new MpModel();
  private mpDraft: MpDraft = newDraft();
  /** cleanup for the current screen (unsubscribes from the multiplayer model) */
  private cleanup: (() => void) | null = null;
  private onTitle = false;
  private spectator: Spectator | null = null;

  constructor(readonly canvas: HTMLCanvasElement, readonly ui: HTMLElement) {
    document.addEventListener('pointerdown', () => audio.unlock(), { once: true });
    document.addEventListener('keydown', () => audio.unlock(), { once: true });
  }

  start(): void {
    cloud.install();
    cloud.onPulled(() => {
      if (this.onTitle) this.title();
    });
    void cloud.start();
    const hash = location.hash.slice(1);
    if (hash.startsWith('play=')) {
      const id = decodeURIComponent(hash.slice(5));
      const def = this.findScenario(id);
      if (def) return this.play(def, [], 'quick');
    }
    if (hash.startsWith('c=')) {
      // shared challenge link: #c=E1-L42-blind
      history.replaceState(null, '', location.pathname + location.search);
      if (decodeChallenge(decodeURIComponent(hash.slice(2))).ok) return this.challenge(decodeURIComponent(hash.slice(2)));
    }
    this.title();
  }

  // ------------------------------------------------------------ helpers

  private show(el: HTMLElement): void {
    this.cleanup?.();
    this.cleanup = null;
    this.onTitle = false;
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
    return resolveScenario(id)?.def ?? null;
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
    const look = lookOf(save().capsules);
    view.look = { crewColor: look.crewColor, crewShape: look.crewShape, backdrop: look.backdrop, backdropTint: st.colorblind ? '' : look.backdropTint, particle: look.particle };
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
          item('calendar', 'Modes', 'daily, endless, sandbox', () => this.modes()),
          item('users', 'Multiplayer', 'co-op and races', () => this.multiplayer()),
          item('capsule', 'Locker', s.capsules.tokens ? `${s.capsules.tokens} capsule${s.capsules.tokens > 1 ? 's' : ''} to open` : 'cosmetics', () => this.locker()),
          ...(devEnabled() ? [item('film', 'Spectator (dev)', 'watch the bot play', () => this.spectate())] : []),
          item('film', 'Replays', `${s.replays.length} saved`, () => this.replays()),
          item('book', 'Reference manual', 'how it works', () => this.openOverlay(manualScreen(() => this.closeOverlay()))),
          item('gear', 'Settings', 'sound, access, profile', () => this.openOverlay(settingsScreen(() => this.closeOverlay(), () => { this.stopAttract(); this.startAttract(); }))),
        ),
      ),
    ));
    this.onTitle = true;
  }

  levels(focus?: number): void {
    this.endGame();
    this.startAttract();
    this.show(campaignScreen({
      back: () => this.title(),
      play: (n) => this.playLevel(n),
      mods: () => this.campaignMods,
      pickMods: (n) => {
        const mech = previewLevel(n).mechanics;
        this.show(modPicker(this.campaignMods, { mechanics: mech, title: `Modifiers · level ${n}` }, (m) => { this.campaignMods = m; this.levels(n); }, () => this.levels(n)));
      },
    }, focus));
  }

  /** Show a notice, let it paint, then do the slow synchronous build. */
  private prepare(label: string, build: () => void): void {
    this.show(h('div', { class: 'screen' }, h('div', { class: 'preparing panel', role: 'status' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), label)));
    // two frames: one to paint the notice, one to be sure it is on screen
    requestAnimationFrame(() => requestAnimationFrame(build));
  }

  /** Build a campaign level (up to a second on a big map), then start it. */
  playLevel(n: number): void {
    this.prepare(`Preparing level ${n}…`, () => this.play(loadLevel(n), this.campaignMods, 'campaign'));
  }

  /** Developer only: watch the reference bot play campaign level `n` (any level, unlocked or not). */
  spectate(n?: number, mods?: string[]): void {
    if (!devEnabled()) return;
    const sp = (this.spectator ??= new Spectator({ open: (k) => this.spectate(k), quit: () => this.title(), ended: (r) => this.spectatorResults(r), count: MAIN.count }));
    sp.level = sp.clampLevel(n ?? sp.level);
    if (mods) sp.mods = checkModifiers(mods).ok ? [...mods] : [];
    this.play(loadLevel(sp.level), sp.mods, 'campaign', sp.config());
  }

  /** End card for a spectated level: the same summary as the results screen, without touching the save. */
  private spectatorResults(r: GameResult): void {
    const won = r.status === 'won';
    const heading = won ? 'SHIFT SURVIVED' : 'SHIFT LOST';
    const rows = r.score.parts.map((p) => h('tr', null, h('td', null, p.label), h('td', { class: p.points < 0 ? 'neg' : '' }, p.points.toLocaleString())));
    const n = r.def.level ?? this.spectator?.level ?? 1;
    const card = h('div', { class: 'results panel', role: 'dialog', 'aria-label': heading },
      h('h1', { style: `color:${won ? 'var(--ok)' : 'var(--fail)'}` }, heading),
      h('div', { class: 'why' }, `Reference bot, level ${n}. ${r.reason}`),
      won ? h('div', { class: 'stars', 'aria-label': `${r.score.stars} stars` }, '★'.repeat(r.score.stars) + '☆'.repeat(3 - r.score.stars)) : null,
      h('div', { class: 'big' }, r.score.total.toLocaleString()),
      r.score.multiplier !== 1 ? h('div', { class: 'note' }, `includes modifier multiplier ×${r.score.multiplier} (${modNames(r.mods)})`) : null,
      h('table', null, h('tbody', null, ...rows)),
      h('div', { class: 'note' }, `Uptime ${Math.round(r.score.uptime * 100)}% · diagnosis ${Math.round(r.score.diagnostic * 100)}% · best chain ×${r.score.bestCombo} · ${r.score.prevented} failures prevented`),
      h('div', { class: 'row-buttons', style: 'margin-top:14px' },
        h('button', { class: 'btn', onclick: () => this.title() }, 'Leave'),
        h('button', { class: 'btn', onclick: () => this.spectate(n) }, icon('reboot'), 'Watch again'),
        n < MAIN.count ? h('button', { class: 'btn primary', onclick: () => this.spectate(n + 1) }, icon('play'), 'Next level') : null,
      ),
    );
    this.show(h('div', { class: 'screen' }, card));
  }

  /** Scripted control for browser automation; only handed out when dev mode is on. */
  spectatorApi(): NonNullable<Window['__spectator']> | null {
    if (!devEnabled()) return null;
    const sp = (): Spectator => {
      if (!this.spectator) this.spectate(1);
      return this.spectator!;
    };
    return {
      setLevel: (n, mods) => this.spectate(n, mods),
      setSpeed: (v) => sp().setSpeed(v),
      setPreset: (name) => sp().setPreset(name as never),
      status: (): SpectatorStatus => (this.spectator ? this.spectator.status() : { level: null, tick: 0, time: 0, status: 'idle', score: 0, reason: '', mods: [], open: 0, actions: 0, phase: null }),
    };
  }

  modes(): void {
    this.endGame();
    this.startAttract();
    this.show(modesScreen({
      back: () => this.title(),
      daily: (day) => this.prepare('Preparing today\'s shift…', () => { const m = dailyLevel(day); this.play(m.def, m.mods, 'daily'); }),
      weekly: (wk) => this.prepare('Preparing this week\'s crisis…', () => { const m = weeklyLevel(wk); this.play(m.def, m.mods, 'weekly'); }),
      endless: (c) => this.prepare('Drawing a new map…', () => this.play(endlessLevel(c, newSeed()), [], 'endless')),
      sandbox: (c) => this.prepare('Drawing a new map…', () => this.play(sandboxLevel(c, newSeed()), [], 'sandbox')),
      challenge: (code) => this.challenge(code),
      makeChallenge: (n, mods) => {
        this.modesState = { draftLevel: n, draftMods: mods };
        const mech = previewLevel(n).mechanics;
        this.show(modPicker(mods, { mechanics: mech, rankedOnly: true, title: `Challenge · level ${n}` }, (m) => {
          this.modesState = { draftLevel: n, draftMods: m };
          this.modes();
        }, () => this.modes()));
      },
    }, this.modesState));
  }

  challenge(code: string): void {
    const d = decodeChallenge(code);
    if (!d.ok) return this.modes();
    // a shared link can point past what this player has met; say which level opens it
    const s = save();
    const lock = modeLock(d.id, (n) => (s.progress[levelId(n)]?.wins ?? 0) > 0);
    if (lock) {
      this.endGame();
      this.startAttract();
      this.show(h('div', { class: 'screen' }, h('div', { class: 'results panel', role: 'alertdialog', 'aria-label': 'Challenge not open yet' },
        h('h1', null, 'Not open yet'),
        h('p', null, `This challenge uses systems the campaign introduces by level ${lock}. It opens when you win level ${lock}.`),
        h('div', { class: 'row-buttons' },
          h('button', { class: 'btn primary', onclick: () => this.levels() }, 'Campaign'),
          h('button', { class: 'btn', onclick: () => this.modes() }, 'Modes'),
        ),
      )));
      return;
    }
    this.prepare('Preparing the challenge…', () => {
      const m = resolveScenario(d.id);
      if (!m) return this.modes();
      const mods = [...new Set([...m.mods, ...d.mods])].sort();
      this.play(m.def, mods, 'challenge');
    });
  }

  // ------------------------------------------------------------ multiplayer

  /** The client for the saved server address, created on first use and replaced when the address or name changes. */
  private ensureNet(): NetClient | null {
    const st = save();
    const url = wsUrl(st.settings.server);
    if (!url) {
      this.net?.close();
      this.net = null;
      this.netKey = '';
      return null;
    }
    const key = `${url}|${st.playerId}|${st.name}`;
    if (this.net && this.netKey === key) return this.net;
    this.net?.close();
    const net = new NetClient({ url, playerId: st.playerId, name: st.name });
    this.net = net;
    this.netKey = key;
    const m = this.mp;
    m.reset();
    m.error = null;
    net.onState((c) => {
      m.conn = c;
      m.emit();
    });
    net.on('room', (r) => {
      m.room = r.room;
      m.you = r.you;
      m.queued = null;
      m.error = null;
      m.emit();
    });
    net.on('left', () => {
      m.reset();
      m.emit();
    });
    net.on('queued', (q) => {
      m.queued = q.waiting > 0 ? `Searching. ${q.waiting} waiting in this chapter.` : 'Searching for other players…';
      m.emit();
    });
    net.on('error', (e) => {
      m.error = e.code === 'version' ? 'This version of the game does not match the server. Reload to update.' : e.text;
      m.emit();
    });
    net.on('race', (r) => {
      m.standings = r.standings;
      m.emit();
    });
    net.on('start', (s) => this.netStart(s));
    return net;
  }

  multiplayer(): void {
    this.endGame();
    this.startAttract();
    const net = this.ensureNet();
    const { el, dispose } = multiplayerScreen({
      model: this.mp,
      draft: this.mpDraft,
      hasServer: !!net,
      send: (msg) => net?.send(msg) ?? false,
      connect: () => net?.connect(),
      pickMods: () => {
        const mech = previewLevel(this.mpDraft.level).mechanics;
        this.show(modPicker(this.mpDraft.mods, { mechanics: mech, title: `Modifiers · level ${this.mpDraft.level}` }, (m) => { this.mpDraft.mods = m; this.multiplayer(); }, () => this.multiplayer()));
      },
      openSettings: () => this.openOverlay(settingsScreen(() => { this.closeOverlay(); this.multiplayer(); }, () => {})),
      back: () => {
        if (this.net && !this.net.hasRoom) this.net.close();
        this.title();
      },
    });
    this.show(el);
    this.cleanup = dispose;
  }

  private leaveRoom(): void {
    this.net?.send({ t: 'leave' });
    this.mp.reset();
    this.mp.emit();
    this.multiplayer();
  }

  private netStart(s: Extract<ServerMsg, { t: 'start' }>): void {
    const net = this.net;
    const m = resolveScenario(s.scenarioId);
    if (!net || !m) {
      this.mp.error = 'This version cannot build the level the room chose.';
      net?.send({ t: 'leave' });
      this.mp.emit();
      return;
    }
    this.mp.standings = [];
    this.prepare(s.mode === 'coop' ? 'Joining the shift…' : 'Preparing the race…', () => {
      try {
        if (s.mode === 'coop') {
          const sim = createGame(m.def, s.mods, {}, s.players);
          this.play(m.def, s.mods, 'coop', {
            sim,
            quickStart: true,
            driver: (sm) => new NetDriver(sm, net, s.you, { onReject: (r) => this.game?.notice(r) }),
            onQuit: () => this.leaveRoom(),
            onEnd: (r) => this.netResults(r),
            onRestart: undefined,
          });
        } else {
          this.play(m.def, s.mods, 'versus', {
            quickStart: true,
            driver: (sm) => new LocalDriver(sm, { iron: true }),
            onQuit: () => this.leaveRoom(),
            onEnd: (r) => this.raceEnd(r),
            onRestart: undefined,
          });
        }
      } catch {
        this.mp.error = 'Could not start this shift with the room\'s modifiers.';
        net.send({ t: 'leave' });
        this.multiplayer();
      }
    });
  }

  /** Co-op result card. Nothing is recorded in the campaign. */
  private netResults(r: GameResult): void {
    const won = r.status === 'won';
    this.endGame();
    this.startAttract();
    this.show(h('div', { class: 'screen' }, h('div', { class: 'results panel', role: 'dialog', 'aria-label': won ? 'Shift survived' : 'Shift lost' },
      h('h1', { style: `color:${won ? 'var(--ok)' : 'var(--fail)'}` }, won ? 'SHIFT SURVIVED' : 'SHIFT LOST'),
      h('div', { class: 'why' }, r.reason),
      h('div', { class: 'big' }, r.score.total.toLocaleString()),
      h('div', { class: 'note' }, `Uptime ${Math.round(r.score.uptime * 100)}% · ${fmtT(r.time)}`),
      h('div', { class: 'row-buttons', style: 'margin-top:14px' },
        h('button', { class: 'btn primary', onclick: () => this.multiplayer() }, 'Back to the room'),
        h('button', { class: 'btn', onclick: () => this.leaveRoom() }, 'Leave'),
      ),
    )));
  }

  /** Race finished locally: send the replay, then show live standings. */
  private raceEnd(r: GameResult): void {
    this.net?.send({ t: 'result', replay: r.replay });
    this.endGame();
    this.startAttract();
    const list = h('div', { class: 'race-list' });
    const draw = () => {
      list.replaceChildren(this.mp.standings.length ? standingsList(this.mp.standings as RaceStanding[]) : h('div', { class: 'note' }, 'Waiting for the server to check your run…'));
    };
    draw();
    const off = this.mp.on(draw);
    const won = r.status === 'won';
    this.show(h('div', { class: 'screen' }, h('div', { class: 'results panel', role: 'dialog', 'aria-label': 'Race standings' },
      h('h1', { style: `color:${won ? 'var(--ok)' : 'var(--fail)'}` }, won ? 'YOU SURVIVED' : 'YOU LOST'),
      h('div', { class: 'why' }, r.reason),
      h('div', { class: 'big' }, r.score.total.toLocaleString()),
      h('div', { class: 'note' }, 'Only runs the server has re-played and confirmed are ranked.'),
      list,
      h('div', { class: 'row-buttons', style: 'margin-top:14px' },
        h('button', { class: 'btn primary', onclick: () => this.multiplayer() }, 'Back to the room'),
        h('button', { class: 'btn', onclick: () => this.leaveRoom() }, 'Leave'),
      ),
    )));
    this.cleanup = off;
  }

  locker(): void {
    this.endGame();
    this.startAttract();
    this.show(capsuleScreen(() => {
      // the attract map picks up a newly equipped look
      this.stopAttract();
      this.title();
    }));
  }

  replays(): void {
    this.endGame();
    this.startAttract();
    this.show(replaysScreen(() => this.title(), (r) => this.watch(r)));
  }

  private watch(r: SavedReplay): void {
    this.prepare('Loading the replay…', () => {
      const data = r.data as ReplayData;
      const m = resolveScenario(r.scenarioId);
      if (!m || !data?.actions) {
        this.show(h('div', { class: 'screen' }, h('div', { class: 'results panel', role: 'alertdialog' },
          h('h1', null, 'Cannot play this replay'),
          h('p', null, 'Its level cannot be rebuilt in this version of the game.'),
          h('div', { class: 'row-buttons' }, h('button', { class: 'btn primary', onclick: () => this.replays() }, 'Back')),
        )));
        return;
      }
      const changed = r.fingerprint !== undefined && r.fingerprint !== defFingerprint(m.def);
      this.play(m.def, data.mods ?? [], 'replay', { watch: data, onQuit: () => this.replays(), onEnd: () => this.replays() });
      if (changed) this.game?.notice('This level has changed since the replay was recorded, so events may play out differently.');
    });
  }

  play(def: ScenarioDef, mods: string[], mode: Mode, extra: Partial<GameConfig> = {}): void {
    this.stopAttract();
    this.endGame();
    this.cleanup?.();
    this.cleanup = null;
    this.onTitle = false;
    this.screen?.remove();
    this.screen = null;
    const cfg: GameConfig = {
      def, mods, mode,
      onEnd: (r) => this.results(r),
      onQuit: () => (mode === 'campaign' ? this.levels(def.level) : this.modes()),
      onRestart: () => this.play(def, mods, mode, { ...extra, quickStart: true }),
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
    const chk = checkModifiers(r.mods);
    const won = r.status === 'won';
    const endless = r.def.tags?.includes('endless') ?? false;
    const shift = r.mode === 'daily' || r.mode === 'weekly';
    s.stats.played++;
    s.stats.playSeconds += r.time;
    s.stats.combos += r.score.combos;
    s.stats.bestCombo = Math.max(s.stats.bestCombo, r.score.bestCombo);
    s.stats.prevented += r.score.prevented;
    let tokens = 0;
    let newBest = false;
    let stars = 0;
    const notes: string[] = [];
    if (endless) {
      // records per map size, not per random map
      const key = `endless:${r.def.id.split(':')[1]}`;
      const rec = record(key);
      rec.plays++;
      const prev = rec.bestTime ?? 0;
      if (r.time > prev) {
        rec.bestTime = r.time;
        newBest = prev > 0;
        // a capsule for every five minutes added to your longest hold
        tokens += Math.floor(r.time / 300) - Math.floor(prev / 300);
      }
      if (r.ranked) rec.best = Math.max(rec.best, r.score.total);
      s.stats.endlessBest = Math.max(s.stats.endlessBest, r.time);
    } else {
      const rec = record(r.def.id);
      const prevBest = rec.best;
      rec.plays++;
      if (won) {
        rec.wins++;
        s.stats.won++;
        // practice runs (unranked modifiers) count as wins but earn one star at most
        stars = r.ranked ? r.score.stars : Math.min(1, r.score.stars);
        if (r.ranked && r.score.total > rec.best) {
          rec.best = r.score.total;
          newBest = prevBest > 0;
        }
        if (stars > rec.stars) {
          tokens += stars - rec.stars;
          rec.stars = stars;
        }
        if (r.ranked) rec.byMods[chk.key] = Math.max(rec.byMods[chk.key] ?? 0, r.score.total);
        if (shift) {
          if (!s.daily[r.def.id]) {
            tokens += 1;
            notes.push(`First ${r.mode === 'daily' ? 'daily' : 'weekly'} win: +1 capsule`);
          }
          s.daily[r.def.id] = Math.max(s.daily[r.def.id] ?? 0, r.score.total);
        }
      }
    }
    s.capsules.tokens += tokens;
    s.replays.unshift({ id: `${Date.now().toString(36)}`, scenarioId: r.def.id, title: r.def.title, date: Date.now(), score: r.score.total, status: r.status, data: r.replay, fingerprint: defFingerprint(r.def) });
    s.replays = s.replays.slice(0, 20);
    commit(true);

    const shareable = r.def.id.startsWith('main:') || r.def.id.startsWith('daily:') || r.def.id.startsWith('weekly:') || r.def.id.startsWith('custom:');
    const code = shareable && chk.ranked ? encodeChallenge({ id: r.def.id, mods: r.mods }) : null;
    const copy = code ? h('button', { class: 'btn small', onclick: async () => {
      try {
        await navigator.clipboard.writeText(code);
        copy!.textContent = 'Copied';
      } catch {
        copy!.textContent = 'Select and copy';
      }
    } }, 'Copy') : null;

    const rankEl = h('div', { class: 'note', 'aria-live': 'polite' });
    if (shift && r.ranked && save().settings.server.trim()) {
      void cloud.postResult(r.replay).then((res) => {
        if (res?.verified && res.rank) rankEl.textContent = `Rank ${res.rank} among verified runs on this shift. Score ${res.score.toLocaleString()}.`;
      });
    }
    const rows = r.score.parts.map((p) => h('tr', null, h('td', null, p.label), h('td', { class: p.points < 0 ? 'neg' : '' }, p.points.toLocaleString())));
    const heading = endless ? 'TRUST GONE' : won ? 'SHIFT SURVIVED' : 'SHIFT LOST';
    const color = endless ? 'var(--warn)' : won ? 'var(--ok)' : 'var(--fail)';
    const campaign = r.mode === 'campaign';
    const card = h('div', { class: 'results panel', role: 'dialog', 'aria-label': heading },
      h('h1', { style: `color:${color}` }, heading),
      h('div', { class: 'why' }, endless ? `You held the grid for ${fmtT(r.time)}.` : r.reason),
      won ? h('div', { class: 'stars', 'aria-label': `${stars} stars` }, '★'.repeat(stars) + '☆'.repeat(3 - stars)) : null,
      h('div', { class: 'big' }, endless ? fmtT(r.time) : r.score.total.toLocaleString()),
      endless ? h('div', { class: 'note' }, `${r.score.total.toLocaleString()} points`) : null,
      r.score.multiplier !== 1 ? h('div', { class: 'note' }, `includes modifier multiplier ×${r.score.multiplier} (${modNames(r.mods)})`) : null,
      rankEl,
      newBest ? h('div', { class: 'pb' }, endless ? 'Longest hold yet' : 'New personal best') : null,
      !r.ranked ? h('div', { class: 'note' }, 'Practice run: counts as a win, one star at most, no best score') : null,
      h('table', null, h('tbody', null, ...rows)),
      h('div', { class: 'note' }, `Uptime ${Math.round(r.score.uptime * 100)}% · diagnosis ${Math.round(r.score.diagnostic * 100)}% · best chain ×${r.score.bestCombo} · ${r.score.prevented} failures prevented`),
      ...notes.map((n) => h('p', null, n)),
      r.rewinds ? h('div', { class: 'note small' }, `Rewound ${r.rewinds} ${r.rewinds === 1 ? 'time' : 'times'}`) : null,
      tokens ? h('p', null, `+${tokens} recovery capsule${tokens > 1 ? 's' : ''} in the locker`) : null,
      code ? h('div', { class: 'code-row' }, h('small', null, 'Challenge a friend:'), h('code', { class: 'code' }, code), copy) : null,
      h('div', { class: 'row-buttons', style: 'margin-top:14px' },
        campaign
          ? h('button', { class: 'btn', onclick: () => this.levels(r.def.level) }, 'Campaign')
          : h('button', { class: 'btn', onclick: () => this.modes() }, 'Modes'),
        campaign && won && r.def.level ? h('button', { class: 'btn primary', onclick: () => this.playLevel(r.def.level! + 1) }, icon('play'), 'Next level') : null,
        endless ? h('button', { class: 'btn primary', onclick: () => this.prepare('Drawing a new map…', () => this.play(endlessLevel(Number(r.def.id.split(':')[1]), newSeed()), [], 'endless')) }, icon('infinity'), 'New map') : null,
        h('button', { class: 'btn', onclick: () => this.play(r.def, r.mods, r.mode, { watch: r.replay, onQuit: () => this.results(r), onEnd: () => this.results(r) }) }, icon('film'), 'Watch replay'),
        h('button', { class: `btn${won || endless ? '' : ' primary'}`, onclick: () => this.play(r.def, r.mods, r.mode, { quickStart: true }) }, icon('reboot'), endless ? 'Same map' : won ? 'Replay' : 'Retry'),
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
