/**
 * Saved replays. A replay is the list of actions taken, so watching one
 * rebuilds the level from its id and runs the same simulation again.
 */
import { modifier } from '@entropy/engine';
import type { SavedReplay } from '@entropy/protocol';
import { audio } from '../audio.ts';
import { commit, save } from '../store.ts';
import { clear, h, icon } from './dom.ts';

export function replaysScreen(back: () => void, watch: (r: SavedReplay) => void): HTMLElement {
  const s = save();
  const list = h('div', { class: 'replay-list' });
  const render = () => {
    clear(list);
    if (!s.replays.length) {
      list.append(h('p', { class: 'note center' }, 'Finished shifts appear here, newest first. The last 20 are kept.'));
      return;
    }
    for (const r of s.replays) {
      const data = r.data as { mods?: string[]; ticks?: number } | null;
      const mods = (data?.mods ?? []).map((m) => {
        try {
          return modifier(m).name;
        } catch {
          return m;
        }
      });
      const when = new Date(r.date);
      const row = h('div', { class: 'replay panel' },
        h('div', { class: 'replay-main' },
          h('b', null, r.title),
          h('small', null, `${when.toLocaleDateString()} ${when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${r.status === 'won' ? 'survived' : r.status === 'lost' ? 'lost' : 'partial'} · ${r.score.toLocaleString()} pts${data?.ticks ? ` · ${Math.round(data.ticks / 20 / 6) / 10} min` : ''}`),
          mods.length ? h('small', { class: 'mods' }, mods.join(', ')) : null,
        ),
        h('button', { class: 'btn', onclick: () => { audio.click(); watch(r); } }, icon('film'), 'Watch'),
        h('button', {
          class: 'btn ghost',
          'aria-label': `Delete replay of ${r.title}`,
          onclick: () => {
            s.replays = s.replays.filter((x) => x.id !== r.id);
            commit(true);
            audio.click();
            render();
          },
        }, icon('close')),
      );
      list.append(row);
    }
  };
  render();
  return h('div', { class: 'screen replays' },
    h('div', { class: 'screen-head' },
      h('button', { class: 'btn', onclick: () => back() }, '← Back'),
      h('h1', null, 'Replays'),
    ),
    h('div', { class: 'screen-body' }, list),
  );
}
