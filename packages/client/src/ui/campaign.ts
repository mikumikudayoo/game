/**
 * Campaign map: chapters along the top, the chapter's levels as a grid of
 * tiles, and a card for the selected level. Locked levels show why they are
 * locked. Nothing here builds a level: previews are cheap, and the full
 * build happens when Play is pressed.
 */
import { registry } from '@entropy/engine';
import { CHAPTERS, type ChapterDef, chapterOf, levelId, MAIN, nextLevel, previewLevel, unlockedLevels } from '@entropy/procgen';
import { audio } from '../audio.ts';
import { save } from '../store.ts';
import { clear, h, icon } from './dom.ts';
import { checkModifiers } from '@entropy/engine';
import { modNames } from './modpicker.ts';

export interface CampaignCallbacks {
  back(): void;
  play(n: number): void;
  /** modifiers currently chosen for campaign play */
  mods(): string[];
  pickMods(n: number): void;
}

const KIND_MARK: Record<string, string> = { intro: '◆', milestone: '▲', crisis: '✕', finale: '◎', normal: '' };
const KIND_LABEL: Record<string, string> = { intro: 'New system', milestone: 'Milestone', crisis: 'Crisis', finale: 'Finale', normal: 'Shift' };

export function campaignScreen(cb: CampaignCallbacks, focus?: number): HTMLElement {
  const progress = save().progress;
  const won = (id: string) => (progress[id]?.wins ?? 0) > 0;
  const open = unlockedLevels(won);
  const next = nextLevel(won);
  let selected = focus && open.has(focus) ? focus : next;
  let chapter = chapterOf(selected);

  const rail = h('div', { class: 'chapters', role: 'tablist', 'aria-label': 'Chapters' });
  const tiles = h('div', { class: 'tiles', role: 'grid', 'aria-label': 'Levels' });
  const card = h('section', { class: 'level-card panel', 'aria-live': 'polite' });
  const chapterHead = h('div', { class: 'chapter-head' });

  const starsOf = (n: number) => progress[levelId(n)]?.stars ?? 0;
  const total = Object.values(progress).reduce((a, r) => a + r.stars, 0);

  const renderRail = () => {
    clear(rail);
    for (const c of CHAPTERS) {
      const count = c.to - c.from + 1;
      let wins = 0;
      for (let n = c.from; n <= c.to; n++) if (won(levelId(n))) wins++;
      const locked = !open.has(c.from);
      const b = h('button', {
        class: `chap${c.id === chapter.id ? ' on' : ''}${locked ? ' locked' : ''}`,
        role: 'tab',
        'aria-selected': c.id === chapter.id ? 'true' : 'false',
        'aria-label': `Chapter ${c.id}: ${c.title}${locked ? ', locked' : `, ${wins} of ${count} won`}`,
        onclick: () => {
          audio.click();
          chapter = c;
          selected = locked ? c.from : firstOpenOrNext(c);
          render();
        },
      },
        h('span', { class: 'num' }, String(c.id)),
        h('span', { class: 'name' }, c.title),
        h('i', { class: 'bar' }, h('b', { style: `width:${Math.round((wins / count) * 100)}%` })),
      );
      rail.append(b);
    }
  };

  const firstOpenOrNext = (c: ChapterDef): number => {
    for (let n = c.from; n <= c.to; n++) if (open.has(n) && !won(levelId(n))) return n;
    return c.from;
  };

  const renderTiles = () => {
    clear(tiles);
    clear(chapterHead);
    chapterHead.append(
      h('div', null, h('small', null, `Chapter ${chapter.id} · levels ${chapter.from}–${chapter.to}`), h('h2', null, chapter.title)),
      h('p', null, chapter.theme),
    );
    for (let n = chapter.from; n <= chapter.to; n++) {
      const e = MAIN.entry(n);
      const isOpen = open.has(n);
      const st = starsOf(n);
      const t = h('button', {
        class: `tile k-${e.kind}${n === selected ? ' sel' : ''}${isOpen ? '' : ' locked'}${won(e.id) ? ' won' : ''}${n === next ? ' next' : ''}`,
        'aria-label': `Level ${n}, ${KIND_LABEL[e.kind]}${isOpen ? (st ? `, ${st} stars` : '') : ', locked'}`,
        'aria-pressed': n === selected ? 'true' : 'false',
        onclick: () => {
          audio.select();
          selected = n;
          render();
        },
      },
        h('span', { class: 'n' }, String(n)),
        KIND_MARK[e.kind] ? h('span', { class: 'mark', 'aria-hidden': 'true' }, KIND_MARK[e.kind]!) : null,
        h('span', { class: 'st', 'aria-hidden': 'true' }, isOpen ? '★'.repeat(st) : '🔒'),
      );
      tiles.append(t);
    }
  };

  const renderCard = () => {
    clear(card);
    const n = selected;
    const e = MAIN.entry(n);
    const isOpen = open.has(n);
    const rec = progress[e.id];
    const head = h('div', { class: 'card-top' },
      h('small', null, `Level ${n} · ${KIND_LABEL[e.kind]}`),
      h('div', { class: 'stars', 'aria-label': `${rec?.stars ?? 0} of 3 stars` }, h('span', null, '★'.repeat(rec?.stars ?? 0)), h('span', { class: 'off' }, '☆'.repeat(3 - (rec?.stars ?? 0)))),
    );
    const title = h('h3', null, '…');
    const brief = h('p', { class: 'brief' }, '');
    const facts = h('div', { class: 'facts' });
    const mods = cb.mods();
    const modsLabel = h('small', null, mods.length ? modNames(mods) : 'none');
    card.append(head, title, brief, facts);
    // previews are cheap but not free on big maps: let the card paint first
    setTimeout(() => {
      if (selected !== n) return;
      const p = previewLevel(n);
      title.textContent = p.title;
      brief.textContent = p.brief;
      if (mods.length) {
        const chk = checkModifiers(mods, p.mechanics);
        modsLabel.textContent = `${modNames(mods)} · ×${chk.mult}${chk.ranked ? '' : ' · practice'}`;
      }
      const reg = registry();
      const intro = e.introduces.map((m) => reg.mechanics.get(m)?.name ?? m);
      facts.append(
        h('span', { class: 'chip' }, `${Math.round(p.duration / 60 * 10) / 10} min`),
        h('span', { class: 'chip' }, `${p.regions} region${p.regions > 1 ? 's' : ''}`),
        h('span', { class: 'chip' }, `${p.crews} crew${p.crews > 1 ? 's' : ''}`),
        ...intro.map((m) => h('span', { class: 'chip hot' }, `new: ${m}`)),
      );
    }, 0);
    if (rec?.plays) card.append(h('p', { class: 'note' }, `Played ${rec.plays}× · won ${rec.wins}× · best ${rec.best.toLocaleString()}`));
    if (isOpen) {
      card.append(
        h('button', { class: 'btn mods-btn', onclick: () => { audio.click(); cb.pickMods(n); } },
          h('span', null, 'Modifiers'),
          modsLabel,
        ),
        h('button', { class: 'btn primary play', onclick: () => { audio.click(); cb.play(n); } }, icon('play'), rec?.wins ? 'Play again' : 'Start shift'),
      );
    } else {
      card.append(h('p', { class: 'locked-why' }, lockReason(n)));
    }
  };

  const lockReason = (n: number): string => {
    const c = chapterOf(n);
    const closed = CHAPTERS.find(ch => ch.id <= c.id && !open.has(ch.from));
    if (closed) {
      const prev = CHAPTERS[CHAPTERS.indexOf(closed) - 1]!;
      const lessons = Object.values(prev.intro).filter(level => !won(levelId(level)));
      const requirement = `To open chapter ${closed.id}, win level ${prev.to} or at least three quarters of chapter ${prev.id}.`;
      return lessons.length
        ? `${requirement} Also win the remaining introduction levels in chapter ${prev.id} (${lessons.join(', ')}).`
        : requirement;
    }
    return `Win level ${n - 1} to open this shift.`;
  };

  const render = () => {
    renderRail();
    renderTiles();
    renderCard();
    tiles.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  };

  render();
  return h('div', { class: 'screen campaign' },
    h('div', { class: 'screen-head' },
      h('button', { class: 'btn', onclick: () => cb.back() }, '← Back'),
      h('h1', null, 'Campaign'),
      h('span', { class: 'grow' }),
      h('span', { class: 'chip' }, `${total} ★`),
      h('button', { class: 'btn primary', onclick: () => { audio.click(); cb.play(next); } }, icon('play'), `Continue · ${next}`),
    ),
    h('div', { class: 'screen-body campaign-body' },
      rail,
      h('div', { class: 'campaign-main' }, h('div', { class: 'campaign-left' }, chapterHead, tiles), card),
    ),
  );
}
