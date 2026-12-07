/**
 * Everything outside the campaign: daily and weekly shifts, endless,
 * sandbox and custom challenge codes. Daily and weekly shifts are optional
 * extras: missing one costs nothing, and there are no streaks to lose.
 *
 * Every mode only uses systems the campaign has already introduced to the
 * player. Anything that would need more shows which level opens it.
 */
import { CHAPTERS, chapterMapLevel, chapterOf, dailyLevel, dailyPlan, dayKey, decodeChallenge, encodeChallenge, levelId, MAIN, modeLock, nextLevel, unlockedLevels, unmetIntro, weekKey, weeklyLevel, weeklyPlan } from '@entropy/procgen';
import { fmtT } from '@entropy/engine';
import { audio } from '../audio.ts';
import { save } from '../store.ts';
import { clear, h, icon } from './dom.ts';
import { modNames } from './modpicker.ts';

export interface ModesCallbacks {
  back(): void;
  community(): void;
  daily(day: string): void;
  weekly(week: string): void;
  endless(chapter: number): void;
  sandbox(chapter: number, mods: string[]): void;
  sandboxModifiers(chapter: number, mods: string[]): void;
  /** play a decoded challenge code */
  challenge(code: string): void;
  /** open the modifier picker for a code being made, then come back */
  makeChallenge(level: number, mods: string[], seed: string): void;
}

export interface ModesState {
  sandboxChapter?: number;
  sandboxMods?: string[];
  /** the challenge being assembled, kept while the picker is open */
  draftLevel?: number;
  draftSeed?: string;
  draftMods?: string[];
}

export function modesScreen(cb: ModesCallbacks, st: ModesState = {}): HTMLElement {
  const s = save();
  const won = (id: string) => (s.progress[id]?.wins ?? 0) > 0;
  const open = unlockedLevels(won);
  const wonLevel = (n: number) => won(levelId(n));
  const openChapters = CHAPTERS.filter((c) => unmetIntro(chapterMapLevel(c.id), wonLevel) === null);
  const opensAt = (n: number) => `Opens when you win level ${n} in the campaign.`;
  const today = dayKey();
  const week = weekKey();

  // ---------------------------------------------------------------- daily / weekly
  const shiftCard = (kind: 'daily' | 'weekly') => {
    const key = kind === 'daily' ? today : week;
    const id = `${kind}:${key}`;
    const best = s.daily[id] ?? 0;
    const plan = kind === 'daily' ? dailyPlan(today) : weeklyPlan(week);
    const lock = unmetIntro(plan.n, wonLevel);
    const title = h('h3', null, kind === 'daily' ? 'Daily shift' : 'Weekly crisis');
    const sub = h('p', null, lock ? `Uses the systems of campaign level ${plan.n}.` : '…');
    const twist = h('div', { class: 'chips' });
    if (!lock) {
      setTimeout(() => {
        const m = kind === 'daily' ? dailyLevel(today, { preview: true }) : weeklyLevel(week, { preview: true });
        sub.textContent = `${m.def.title.replace(/^(Daily|Weekly) · /, '')}. Uses systems from chapter ${chapterOf(m.def.level ?? 1).id}.`;
        twist.append(...m.mods.map((x) => h('span', { class: 'chip hot' }, modNames([x]))));
      }, 0);
    }
    const note = lock
      ? opensAt(lock)
      : best
        ? `Your best: ${best.toLocaleString()}`
        : kind === 'daily' ? 'Same map for everyone today. First win gives a capsule token.' : 'Bigger and meaner. First win gives a capsule token.';
    return h('section', { class: `card panel mode-card${lock ? ' locked' : ''}` },
      h('div', { class: 'meta' }, kind === 'daily' ? `Today · ${today}` : `This week · ${week}`),
      title, sub, twist,
      h('p', { class: 'note' }, note),
      h('button', { class: 'btn primary', disabled: lock ? true : undefined, onclick: () => { audio.click(); kind === 'daily' ? cb.daily(today) : cb.weekly(week); } }, icon('play'), lock ? 'Not open yet' : 'Play'),
    );
  };

  const archiveDate = h('input', { type: 'date', value: today, max: today, 'aria-label': 'Shift archive date' });
  const archiveMessage = h('p', { class: 'note', role: 'status' });
  const fromArchive = (weekly: boolean) => {
    const day = archiveDate.value;
    if (!day || day > today) { archiveMessage.textContent = 'Choose today or an earlier date.'; return; }
    const week = weekKey(new Date(day + 'T12:00:00Z'));
    const plan = weekly ? weeklyPlan(week) : dailyPlan(day);
    const lock = unmetIntro(plan.n, wonLevel);
    if (lock) { archiveMessage.textContent = opensAt(lock); return; }
    if (weekly) cb.weekly(week); else cb.daily(day);
  };
  const archive = h('section', { class: 'panel card' }, h('h3', null, 'Shift archive'), archiveDate,
    h('div', { class: 'row-buttons' }, h('button', { class: 'btn', onclick: () => fromArchive(false) }, 'Play daily'),
      h('button', { class: 'btn', onclick: () => fromArchive(true) }, 'Play weekly')), archiveMessage);

  // ---------------------------------------------------------------- endless / sandbox
  const chapterSelect = (label: string, id: string) => {
    const sel = h('select', { id, 'aria-label': label },
      ...openChapters.map((c) => h('option', { value: String(c.id) }, `${c.id}. ${c.title}`)),
    ) as HTMLSelectElement;
    sel.value = String(openChapters[openChapters.length - 1]?.id ?? 1);
    return sel;
  };
  const endSel = chapterSelect('Systems for endless', 'endless-ch');
  const endBest = h('p', { class: 'note' });
  const showBest = () => {
    const r = s.progress[`endless:${endSel.value.padStart(2, '0')}`];
    endBest.textContent = r?.bestTime ? `Longest hold on this map size: ${fmtT(r.bestTime)}` : 'No clock. Incidents speed up while you keep up.';
  };
  endSel.addEventListener('change', showBest);
  showBest();
  // the first chapter whose systems are not all met yet, for the "opens when" line
  const mapLock = openChapters.length ? null : unmetIntro(chapterMapLevel(1), wonLevel);
  const endless = h('section', { class: `card panel mode-card${mapLock ? ' locked' : ''}` },
    h('div', { class: 'meta' }, 'Survival'),
    h('h3', null, 'Endless'),
    h('p', null, 'A fresh map every run. Hold on as long as public trust lasts.'),
    mapLock ? h('p', { class: 'note' }, opensAt(mapLock)) : h('div', { class: 'field' }, h('label', { for: 'endless-ch' }, 'Systems up to'), endSel),
    mapLock ? null : endBest,
    h('button', { class: 'btn primary', disabled: mapLock ? true : undefined, onclick: () => { audio.click(); cb.endless(Number(endSel.value)); } }, icon('infinity'), mapLock ? 'Not open yet' : 'Start'),
  );
  const sbSel = chapterSelect('Systems for sandbox', 'sandbox-ch');
  if (openChapters.some(c => c.id === st.sandboxChapter)) sbSel.value = String(st.sandboxChapter);
  const sandboxMods = () => Number(sbSel.value) === st.sandboxChapter ? st.sandboxMods ?? [] : [];
  const modNote = h('span', { class: 'note' }, modNames(sandboxMods()));
  sbSel.addEventListener('change', () => { modNote.textContent = modNames(sandboxMods()); });
  const sandbox = h('section', { class: `card panel mode-card${mapLock ? ' locked' : ''}` },
    h('div', { class: 'meta' }, 'No failure'),
    h('h3', null, 'Sandbox'),
    h('p', null, 'Cut lines, trip plants and start storms yourself, then follow what breaks next. Nothing here can end the run.'),
    mapLock ? h('p', { class: 'note' }, opensAt(mapLock)) : h('div', { class: 'field' }, h('label', { for: 'sandbox-ch' }, 'Systems up to'), sbSel),
    mapLock ? null : h('div', { class: 'field' },
      h('button', { class: 'btn small', onclick: () => { audio.click(); cb.sandboxModifiers(Number(sbSel.value), sandboxMods()); } }, 'Modifiers…'), modNote),
    h('button', { class: 'btn', disabled: mapLock ? true : undefined, onclick: () => { audio.click(); cb.sandbox(Number(sbSel.value), sandboxMods()); } }, icon('sandbox'), mapLock ? 'Not open yet' : 'Open sandbox'),
  );

  // ---------------------------------------------------------------- challenges
  const codeIn = h('input', { type: 'text', id: 'code-in', placeholder: 'E1-L42-blind', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'code-msg' }) as HTMLInputElement;
  const codeMsg = h('p', { class: 'note', id: 'code-msg' }, 'Paste a code someone shared with you.');
  const playCode = () => {
    const d = decodeChallenge(codeIn.value);
    if (!d.ok) {
      codeMsg.textContent = d.error ?? 'That code does not work.';
      codeMsg.classList.add('bad');
      audio.reject();
      return;
    }
    const lock = modeLock(d.id, wonLevel);
    if (lock) {
      codeMsg.textContent = `This code uses systems you have not met yet. ${opensAt(lock)}`;
      codeMsg.classList.add('bad');
      audio.reject();
      return;
    }
    audio.click();
    cb.challenge(codeIn.value.trim());
  };
  codeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') playCode(); });

  const levelIn = h('input', { type: 'number', id: 'code-level', min: '1', max: String(Math.max(...open)), value: String(st.draftLevel ?? nextLevel(won)), inputmode: 'numeric' }) as HTMLInputElement;
  const seedIn = h('input', { type: 'text', id: 'code-seed', value: st.draftSeed ?? '', placeholder: 'Campaign layout',
    maxlength: 8, autocapitalize: 'none', spellcheck: 'false' });
  const draftMods = st.draftMods ?? [];
  const made = h('div', { class: 'made' });
  const showMade = () => {
    clear(made);
    const n = Math.round(Number(levelIn.value));
    if (!open.has(n)) {
      made.append(h('p', { class: 'note bad' }, `Level ${n} is not open for you yet.`));
      return;
    }
    const lock = unmetIntro(n, wonLevel);
    if (lock) {
      made.append(h('p', { class: 'note bad' }, opensAt(lock)));
      return;
    }
    const seed = seedIn.value.trim().toLowerCase();
    if (seed && !/^[a-z0-9]{1,8}$/.test(seed)) {
      made.append(h('p', { class: 'note bad' }, 'Use up to eight letters or digits for the map seed.'));
      return;
    }
    const id = seed ? `custom:${String(n).padStart(4, '0')}:${seed}` : levelId(n);
    const code = encodeChallenge({ id, mods: draftMods });
    const copy = h('button', { class: 'btn', onclick: async () => {
      try {
        await navigator.clipboard.writeText(code);
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = 'Select and copy';
      }
    } }, 'Copy');
    made.append(
      h('div', { class: 'code-row' }, h('code', { class: 'code' }, code), copy),
      h('p', { class: 'note' }, draftMods.length ? modNames(draftMods) : 'No modifiers yet'),
    );
  };
  levelIn.addEventListener('input', showMade);
  seedIn.addEventListener('input', showMade);
  showMade();
  const challenge = h('section', { class: 'card panel mode-card wide' },
    h('div', { class: 'meta' }, 'Compare runs'),
    h('h3', null, 'Challenge codes'),
    h('p', null, 'A code fixes a level and its modifiers, so friends play exactly the same shift.'),
    h('div', { class: 'field' }, h('label', { for: 'code-in' }, 'Code'), codeIn, h('button', { class: 'btn primary', onclick: playCode }, icon('play'), 'Play')),
    codeMsg,
    h('div', { class: 'field' },
      h('label', { for: 'code-level' }, 'Make one from level'),
      levelIn,
      h('button', { class: 'btn', onclick: () => { audio.click(); cb.makeChallenge(Math.round(Number(levelIn.value)) || 1, draftMods, seedIn.value); } }, 'Modifiers…'),
    ),
    h('div', { class: 'field' }, h('label', { for: 'code-seed' }, 'Map seed (optional)'), seedIn),
    made,
  );

  return h('div', { class: 'screen modes' },
    h('div', { class: 'screen-head' },
      h('button', { class: 'btn', onclick: () => cb.back() }, '← Back'),
      h('h1', null, 'Modes'),
      h('span', { class: 'grow' }),
      h('span', { class: 'chip' }, `${MAIN.count} campaign levels`),
    ),
    h('div', { class: 'screen-body' },
      h('div', { class: 'grid modes-grid' }, shiftCard('daily'), shiftCard('weekly'), endless, sandbox, challenge, archive),
      h('button', { class: 'btn', onclick: cb.community }, 'Community packs'),
      h('p', { class: 'note center' }, 'Daily and weekly shifts are optional. Skipping a day costs nothing.'),
    ),
  );
}
