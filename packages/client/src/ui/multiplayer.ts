/**
 * Multiplayer screen: create or join a room, quick match, and the room view
 * (players, ready marks, start, leave). It renders from an MpModel that the
 * app keeps up to date from server messages; it sends through the client.
 */
import { modNames } from './modpicker.ts';
import { chapterMapLevel, CHAPTERS, levelId, levelNumber, unlockedLevels, unmetIntro } from '@entropy/procgen';
import { MAX_PLAYERS, SLOT_COLORS, type ClientMsg, type RaceStanding, type RoomInfo, type RoomMode } from '@entropy/protocol';
import { fmtT, type ReplayData } from '@entropy/engine';
import { audio } from '../audio.ts';
import type { ConnState } from '../net.ts';
import { save } from '../store.ts';
import { h, icon } from './dom.ts';

/** What the screen shows. The app updates it and calls `emit`. */
export class MpModel {
  room: RoomInfo | null = null;
  /** own slot, -1 when spectating */
  you = -1;
  queued: string | null = null;
  error: string | null = null;
  standings: RaceStanding[] = [];
  activeRace = '';
  creditedRound = '';
  raceResult: ReplayData | null = null;
  conn: ConnState = 'idle';
  private fns = new Set<() => void>();
  on(fn: () => void): () => void {
    this.fns.add(fn);
    return () => this.fns.delete(fn);
  }
  emit(): void {
    for (const f of [...this.fns]) f();
  }
  reset(): void {
    this.room = null;
    this.you = -1;
    this.queued = null;
    this.standings = [];
    this.activeRace = '';
    this.creditedRound = '';
    this.raceResult = null;
  }
}

/** Choices that survive a trip to the modifier picker. */
export interface MpDraft {
  level: number;
  seed: string;
  mode: RoomMode;
  mods: string[];
  max: number;
  public: boolean;
  code: string;
  band: number;
}

export interface MpDeps {
  model: MpModel;
  draft: MpDraft;
  /** false when settings.server is empty */
  hasServer: boolean;
  send(m: ClientMsg): boolean;
  connect(): void;
  pickMods(): void;
  openSettings(): void;
  back(): void;
}

export function newDraft(): MpDraft {
  return { level: 0, seed: '', mode: 'coop', mods: [], max: 2, public: false, code: '', band: 0 };
}

const won = (n: number) => (save().progress[levelId(n)]?.wins ?? 0) > 0;

/** Campaign levels the player has open and whose systems they have all met. */
/**
 * Campaign levels a room may use: the ones open to this player in the
 * campaign. An open level never uses a system the campaign has not taught
 * yet; the newest open level may be the one that teaches it, which is the
 * point of playing it.
 */
export function offeredLevels(): number[] {
  return [...unlockedLevels((id) => (save().progress[id]?.wins ?? 0) > 0)].sort((a, b) => b - a);
}

/** Chapters whose systems the player has met. */
export function offeredBands(): number[] {
  return CHAPTERS.filter((c) => unmetIntro(chapterMapLevel(c.id), won) === null).map((c) => c.id);
}

const MODE_LABEL: Record<RoomMode, string> = { coop: 'Co-op', race: 'Race' };

export function scenarioLabel(id: string): string {
  const m = /^main:0*(\d+)$/.exec(id);
  return m ? `Level ${m[1]}` : id;
}

export function standingsList(list: RaceStanding[]): HTMLElement {
  const sorted = [...list].sort((a, b) => Number(b.verified) - Number(a.verified) || b.score - a.score);
  return h('ol', { class: 'standings', 'aria-label': 'Standings' },
    ...sorted.map((s) => h('li', null,
      h('span', { class: 'dot', style: `background:${SLOT_COLORS[s.slot % SLOT_COLORS.length]}` }),
      h('span', { class: 'who' }, s.name),
      h('span', { class: 'what' }, s.status === 'running' ? 'playing' : s.status === 'won' ? 'survived' : 'lost'),
      h('span', { class: 'pts' }, s.status === 'running' ? '' : `${s.score.toLocaleString()} · ${fmtT(s.time)}`),
      s.verified ? h('span', { class: 'chip ok', title: 'The server re-ran this replay and got the same result' }, 'verified') : null,
    )));
}

export function multiplayerScreen(d: MpDeps): { el: HTMLElement; dispose(): void } {
  const body = h('div', { class: 'mp-body' });
  const el = h('div', { class: 'screen opaque' },
    h('div', { class: 'screen-head' }, h('button', { class: 'btn', onclick: () => { audio.click(); d.back(); } }, icon('back'), 'Back'), h('h1', null, 'Multiplayer')),
    body,
  );

  if (!d.hasServer) {
    body.append(h('section', { class: 'panel mp-panel' },
      h('h2', null, 'No server set'),
      h('p', null, 'Multiplayer needs a server address. Enter one in Settings, under Multiplayer and sync, then come back here.'),
      h('div', { class: 'row-buttons' }, h('button', { class: 'btn primary', onclick: () => d.openSettings() }, icon('gear'), 'Open Settings')),
    ));
    return { el, dispose() {} };
  }
  const status = h('div', { class: 'note mp-status', role: 'status' });
  const error = h('div', { class: 'mp-error', role: 'alert' });
  body.append(status, error);
  let lobby: ReturnType<typeof lobbyView> | undefined;
  let panel: HTMLElement | undefined;
  const render = () => {
    const m = d.model;
    status.textContent = m.conn === 'open' ? '' : m.conn === 'idle' ? 'Not connected.' : m.conn === 'connecting' ? 'Connecting…' : 'Reconnecting…';
    status.hidden = !status.textContent;
    error.textContent = m.error ?? '';
    error.hidden = !m.error;
    if (!m.room && lobby) {
      lobby.update();
      return;
    }
    panel?.remove();
    if (m.room) {
      lobby = undefined;
      panel = roomView(d, m.room, m.you, m.standings);
    } else {
      lobby = lobbyView(d);
      lobby.update();
      panel = lobby.el;
    }
    body.append(panel);
  };

  const off = d.model.on(render);
  d.connect();
  render();
  return { el, dispose: off };
}

function lobbyView(d: MpDeps): { el: HTMLElement; update(): void } {
  const dr = d.draft;
  const m = d.model;
  const levels = offeredLevels();
  if (levels.length && !levels.includes(dr.level)) dr.level = levels[0]!;
  const bands = offeredBands();
  if (bands.length && !bands.includes(dr.band)) dr.band = bands[bands.length - 1]!;

  const levelSel = h('select', { id: 'mp-level', 'aria-label': 'Level' }, ...levels.map((n) => h('option', { value: String(n) }, `Level ${n}`))) as HTMLSelectElement;
  levelSel.value = String(dr.level);
  levelSel.addEventListener('change', () => { dr.level = Number(levelSel.value); dr.mods = []; modLine.textContent = modNames(dr.mods) || 'none'; });
  const modLine = h('span', { class: 'val' }, modNames(dr.mods) || 'none');
  const maxSel = h('select', { id: 'mp-max', 'aria-label': 'Players' }, ...Array.from({ length: MAX_PLAYERS - 1 }, (_, i) => h('option', { value: String(i + 2) }, String(i + 2)))) as HTMLSelectElement;
  maxSel.value = String(dr.max);
  maxSel.addEventListener('change', () => (dr.max = Number(maxSel.value)));
  const mode = h('select', { id: 'mp-mode' }, h('option', { value: 'coop' }, 'Shared co-op'), h('option', { value: 'race' }, 'Seeded race'));
  mode.value = dr.mode;
  mode.addEventListener('change', () => { dr.mode = mode.value as RoomMode; });
  const seed = h('input', { id: 'mp-seed', maxlength: '8', placeholder: 'Campaign layout', value: dr.seed, autocomplete: 'off', autocapitalize: 'none' });
  seed.addEventListener('input', () => { dr.seed = seed.value.trim().toLowerCase(); });
  const pub = h('input', { id: 'mp-public', type: 'checkbox' }) as HTMLInputElement;
  pub.checked = dr.public;
  pub.addEventListener('change', () => (dr.public = pub.checked));

  const code = h('input', { id: 'mp-code', type: 'text', maxlength: '5', placeholder: 'Room code', autocapitalize: 'characters', autocomplete: 'off', 'aria-label': 'Room code', value: dr.code }) as HTMLInputElement;
  code.addEventListener('input', () => (dr.code = code.value.trim().toUpperCase()));
  const join = (spectate: boolean) => {
    if (dr.code.length < 5) {
      m.error = 'Room codes have 5 characters.';
      return m.emit();
    }
    m.error = null;
    d.send({ t: 'join', code: dr.code, ...(spectate ? { spectate: true } : {}) });
  };

  const bandSel = h('select', { id: 'mp-band', 'aria-label': 'Chapter' }, ...bands.map((b) => h('option', { value: String(b) }, `Chapter ${b}: ${CHAPTERS[b - 1]!.title}`))) as HTMLSelectElement;
  bandSel.value = String(dr.band);
  bandSel.addEventListener('change', () => (dr.band = Number(bandSel.value)));
  const quick = (mode: RoomMode) => {
    m.error = null;
    d.send({ t: 'quick', mode, band: dr.band });
  };

  const matchNote = h('p', { class: 'note' });
  const stopSearch = h('button', { class: 'btn', onclick: () => { d.send({ t: 'unqueue' }); m.queued = null; m.emit(); } }, 'Stop searching');
  const coop = h('button', { class: 'btn primary', 'data-online': bands.length > 0, disabled: true, onclick: () => quick('coop') }, 'Co-op');
  const race = h('button', { class: 'btn', 'data-online': bands.length > 0, disabled: true, onclick: () => quick('race') }, 'Race');
  const el = h('div', { class: 'mp-grid' },
    h('section', { class: 'panel mp-panel' }, h('h2', null, 'Create a room'),
      h('div', { class: 'field' }, h('label', { for: 'mp-mode' }, 'Mode'), mode),
      h('div', { class: 'field' }, h('label', { for: 'mp-level' }, 'Level'), levelSel),
      h('div', { class: 'field' }, h('label', { for: 'mp-seed' }, 'Custom seed (optional)'), seed),
      h('div', { class: 'field' }, h('label', null, 'Modifiers'), modLine, h('button', { class: 'btn small', onclick: () => d.pickMods() }, 'Change')),
      h('div', { class: 'field' }, h('label', { for: 'mp-max' }, 'Players'), maxSel),
      h('div', { class: 'field' }, h('label', { for: 'mp-public' }, 'Listed for quick match'), pub),
      h('div', { class: 'row-buttons' }, h('button', { class: 'btn primary', 'data-online': levels.length > 0, disabled: true, onclick: () => {
        m.error = null;
        if (dr.seed && !/^[a-z0-9]{1,8}$/.test(dr.seed)) {
          m.error = 'Use 1 to 8 letters or digits for a custom seed.';
          return m.emit();
        }
        const scenarioId = dr.seed ? `custom:${String(dr.level).padStart(4, '0')}:${dr.seed}` : levelId(dr.level);
        d.send({ t: 'create', mode: dr.mode, scenarioId, mods: dr.mods, maxPlayers: dr.max, public: dr.public });
      } }, 'Create room')),
    ),
    h('section', { class: 'panel mp-panel' }, h('h2', null, 'Join by code'),
      h('div', { class: 'field' }, h('label', { for: 'mp-code' }, 'Code'), code),
      h('div', { class: 'row-buttons' },
        h('button', { class: 'btn primary', 'data-online': true, disabled: true, onclick: () => join(false) }, 'Join'),
        h('button', { class: 'btn', 'data-online': true, disabled: true, onclick: () => join(true) }, 'Watch'),
      ),
    ),
    h('section', { class: 'panel mp-panel' }, h('h2', null, 'Quick match'),
      matchNote,
      h('div', { class: 'field' }, h('label', { for: 'mp-band' }, 'Chapter'), bandSel),
      h('div', { class: 'row-buttons' }, coop, race, stopSearch),
    ),
  );
  const update = () => {
    // Connection and queue notifications can arrive between keydown and input.
    // Keep draft controls and their focus in place while updating available commands.
    for (const button of el.querySelectorAll<HTMLButtonElement>('button[data-online]')) button.disabled = m.conn !== 'open';
    stopSearch.hidden = !m.queued;
    coop.hidden = race.hidden = !!m.queued;
    matchNote.textContent = m.queued ?? (bands.length ? 'Pairs you with other players waiting in the same chapter.' : 'Opens when you have won the level that introduces the chapter 1 systems.');
  };
  return { el, update };
}

function roomView(d: MpDeps, room: RoomInfo, you: number, standings: RaceStanding[]): HTMLElement {
  const m = d.model;
  const me = room.players.find((p) => p.slot === you);
  const isHost = you >= 0 && room.host === you;
  const everyoneReady = room.players.filter((p) => p.connected).every((p) => p.ready);
  const n = levelNumber(room.scenarioId);
  const next = n && offeredLevels().includes(n + 1) ? n + 1 : null;
  const seated = room.players.filter((p) => p.connected).length;
  const rows = room.players.map((p) => h('li', { class: p.connected ? '' : 'away' },
    h('span', { class: 'dot', style: `background:${SLOT_COLORS[p.slot % SLOT_COLORS.length]}` }),
    h('span', { class: 'who' }, p.name, p.slot === room.host ? h('small', null, ' host') : null, p.slot === you ? h('small', null, ' you') : null),
    h('span', { class: `chip${p.ready ? ' ok' : ''}` }, !p.connected ? 'away' : p.ready ? 'ready' : 'not ready'),
  ));
  return h('section', { class: 'panel mp-panel mp-room' },
    h('h2', null, `${MODE_LABEL[room.mode]} · ${scenarioLabel(room.scenarioId)}`),
    h('div', { class: 'code-row' }, h('small', null, 'Room code'), h('code', { class: 'code big-code', 'aria-label': `Room code ${room.code.split('').join(' ')}` }, room.code)),
    h('div', { class: 'note' }, `${seated} of ${room.maxPlayers} players${room.spectators ? ` · ${room.spectators} watching` : ''}${room.public ? ' · listed' : ''}${room.mods.length ? ` · ${modNames(room.mods)}` : ''}`),
    you < 0 ? h('div', { class: 'note' }, 'You are watching this room.') : null,
    h('ul', { class: 'mp-players' }, ...rows),
    standings.length ? standingsList(standings) : null,
    h('div', { class: 'row-buttons' },
      me && room.state === 'lobby'
        ? h('button', { class: 'btn', onclick: () => d.send({ t: 'ready', ready: !me.ready }) }, me.ready ? 'Not ready' : 'Ready')
        : null,
      isHost && room.state === 'lobby'
        ? h('button', { class: 'btn primary', disabled: everyoneReady && seated > 0 ? null : true, title: everyoneReady ? '' : 'Everyone connected must be ready', onclick: () => d.send({ t: 'start' }) }, 'Start')
        : null,
      isHost && room.state === 'ended' && next
        ? h('button', { class: 'btn primary', onclick: () => d.send({ t: 'setup', scenarioId: levelId(next), mods: room.mods }) }, `Level ${next}`)
        : null,
      isHost && room.state === 'ended'
        ? h('button', { class: 'btn', onclick: () => d.send({ t: 'setup', scenarioId: room.scenarioId, mods: room.mods }) }, 'Play again')
        : null,
      h('button', { class: 'btn', onclick: () => { d.send({ t: 'leave' }); m.reset(); m.emit(); } }, 'Leave'),
    ),
    isHost && room.state === 'lobby' && !everyoneReady ? h('div', { class: 'note' }, 'Start unlocks when everyone connected is ready.') : null,
  );
}
