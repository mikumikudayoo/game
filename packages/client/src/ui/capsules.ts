/**
 * The locker: open Recovery Capsules, see the exact odds, and equip or make
 * cosmetics. Tokens come only from play; there is nothing to buy.
 */
import {
  collection, COSMETICS, type Cosmetic, CRAFT_COST, craft, DUPLICATE_SHARDS, equip, equipped, ODDS, openCapsule, type OpenResult, owns,
  SHARDS_PER_STAR, PITY_LIMIT, RARITIES, type Rarity, SLOT_NAMES, type Slot,
} from '@entropy/content';
import { achievements } from '../progress.ts';
import { audio } from '../audio.ts';
import { commit, save } from '../store.ts';
import { clear, h, icon } from './dom.ts';

const RARITY_NAME: Record<Rarity, string> = { common: 'Common', rare: 'Rare', epic: 'Epic', legendary: 'Legendary' };
const SLOTS: Slot[] = ['crew', 'backdrop', 'particle', 'chassis', 'repair', 'sound', 'badge'];

/** A small picture of a cosmetic, drawn as SVG so it needs no assets. */
function swatch(c: Cosmetic): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 40 40');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('swatch');
  const el = (tag: string, attrs: Record<string, string>) => {
    const e = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    svg.append(e);
    return e;
  };
  el('rect', { x: '0', y: '0', width: '40', height: '40', rx: '6', fill: c.slot === 'backdrop' ? c.look.tint! : '#0b1024' });
  if (c.slot === 'crew') {
    const col = c.look.color!;
    const shape = c.look.shape;
    const poly = (pts: [number, number][]) => el('polygon', { points: pts.map((p) => p.join(',')).join(' '), fill: col });
    if (shape === 'circle') el('circle', { cx: '20', cy: '20', r: '8', fill: col });
    else if (shape === 'triangle') poly([[20, 10], [29, 27], [11, 27]]);
    else if (shape === 'hex') poly([0, 1, 2, 3, 4, 5].map((k) => [20 + 9 * Math.cos((k * Math.PI) / 3), 20 + 9 * Math.sin((k * Math.PI) / 3)] as [number, number]));
    else if (shape === 'star') poly(Array.from({ length: 10 }, (_, k) => { const r = k % 2 ? 4.5 : 11; const a = -Math.PI / 2 + (k * Math.PI) / 5; return [20 + r * Math.cos(a), 20 + r * Math.sin(a)] as [number, number]; }));
    else poly([[20, 11], [29, 20], [20, 29], [11, 20]]);
  } else if (c.slot === 'backdrop') {
    const g = 'rgba(120,150,255,0.35)';
    const p = c.look.pattern;
    if (p === 'dots') for (let x = 8; x < 40; x += 8) for (let y = 8; y < 40; y += 8) el('rect', { x: String(x - 0.8), y: String(y - 0.8), width: '1.6', height: '1.6', fill: g });
    if (p === 'lines') for (let k = 8; k < 40; k += 8) { el('line', { x1: String(k), y1: '0', x2: String(k), y2: '40', stroke: g, 'stroke-width': '0.6' }); el('line', { x1: '0', y1: String(k), x2: '40', y2: String(k), stroke: g, 'stroke-width': '0.6' }); }
    if (p === 'cross') for (let x = 10; x < 40; x += 10) for (let y = 10; y < 40; y += 10) { el('line', { x1: String(x - 2), y1: String(y), x2: String(x + 2), y2: String(y), stroke: g }); el('line', { x1: String(x), y1: String(y - 2), x2: String(x), y2: String(y + 2), stroke: g }); }
    if (p === 'rings') for (let r = 5; r < 28; r += 6) el('circle', { cx: '20', cy: '20', r: String(r), fill: 'none', stroke: g, 'stroke-width': '0.7' });
  } else if (c.slot === 'particle') {
    el('line', { x1: '4', y1: '30', x2: '36', y2: '10', stroke: 'rgba(45,226,230,0.35)', 'stroke-width': '2' });
    const st = c.look.style;
    for (const t of [0.25, 0.55, 0.85]) {
      const x = 4 + 32 * t;
      const y = 30 - 20 * t;
      if (st === 'round') el('circle', { cx: String(x), cy: String(y), r: '2', fill: '#2de2e6' });
      else if (st === 'streak') el('line', { x1: String(x - 5), y1: String(y + 3), x2: String(x), y2: String(y), stroke: '#2de2e6', 'stroke-width': '2' });
      else if (st === 'spark') { el('rect', { x: String(x - 3), y: String(y - 0.6), width: '6', height: '1.2', fill: '#2de2e6' }); el('rect', { x: String(x - 0.6), y: String(y - 3), width: '1.2', height: '6', fill: '#2de2e6' }); }
      else if (st === 'comet') for (let k = 0; k < 4; k++) el('rect', { x: String(x - k * 2.6 - 1.2), y: String(y + k * 1.6 - 1.2), width: '2.4', height: '2.4', fill: '#2de2e6', opacity: String(1 - k * 0.25) });
      else el('rect', { x: String(x - 1.5), y: String(y - 1.5), width: '3', height: '3', fill: '#2de2e6' });
    }
  } else if (c.slot === 'chassis') {
    el('rect', { x: '8', y: '8', width: '24', height: '24', rx: '4', fill: '#18363e', stroke: '#2de2e6' });
    if (c.look.finish !== 'plain') {
      for (const y of [14, 20, 26]) {
        const d = c.look.finish === 'brushed' ? `M12 ${y + 2} l16 -4` : `M12 ${y} h6 l3 -3 h7`;
        el('path', { d, fill: 'none', stroke: '#88dadf' });
      }
    }
  } else if (c.slot === 'repair') {
    el('circle', { cx: '20', cy: '20', r: '8', fill: 'none', stroke: '#3cffa0' });
    if (c.look.effect === 'echo') el('circle', { cx: '20', cy: '20', r: '14', fill: 'none', stroke: '#9fe8ff' });
    if (c.look.effect === 'burst') for (let i = 0; i < 8; i++) el('path', { d: 'M20 8v-4', transform: `rotate(${i * 45} 20 20)`, stroke: '#9fe8ff' });
  } else if (c.slot === 'sound') {
    const d = c.look.voice === 'glass' ? 'M4 21q4 -18 8 0t8 0t8 0t8 0' : 'M4 24h4V13h8v14h8V13h8v11h4';
    el('path', { d, fill: 'none', stroke: '#b388ff', 'stroke-width': '2' });
  } else {
    const t = el('text', { x: '20', y: '24', 'text-anchor': 'middle', fill: '#e8f1ff', 'font-size': '7', 'font-weight': '700' });
    t.textContent = c.look.text || '—';
  }
  return svg;
}

export function capsuleScreen(back: () => void): HTMLElement {
  const s = save();
  const w = s.capsules;
  const head = h('div', { class: 'locker-head' });
  const reveal = h('div', { class: 'reveal', 'aria-live': 'polite' });
  const items = h('div', { class: 'locker-items' });

  const renderHead = () => {
    clear(head);
    const col = collection(w);
    const left = PITY_LIMIT - w.pity;
    head.append(
      h('div', { class: 'wallet' },
        h('div', null, h('b', null, String(w.tokens)), h('small', null, w.tokens === 1 ? 'capsule' : 'capsules')),
        h('div', null, h('b', null, String(w.shards)), h('small', null, 'shards')),
        h('div', null, h('b', null, `${col.owned}/${col.total}`), h('small', null, 'collected')),
      ),
      h('button', {
        class: 'btn primary open-btn',
        disabled: w.tokens < 1 ? true : undefined,
        onclick: () => doOpen(),
      }, icon('capsule'), 'Open a capsule'),
      h('p', { class: 'note' }, w.tokens < 1
        ? 'Capsules come from play: one for every new star, and one for your first win of each daily and weekly shift.'
        : `Epic or better guaranteed within ${left} open${left === 1 ? '' : 's'}.`),
    );
  };

  const doOpen = () => {
    let r: OpenResult;
    try {
      r = openCapsule(w, s.playerId);
    } catch {
      return;
    }
    commit(true);
    audio.capsule(RARITIES.indexOf(r.rarity));
    clear(reveal);
    reveal.className = `reveal r-${r.rarity}`;
    reveal.append(
      h('div', { class: 'reveal-card panel' },
        h('small', null, `${RARITY_NAME[r.rarity]}${r.pity ? ' · guaranteed' : ''}`),
        r.item ? swatch(r.item) : h('div', { class: 'shard-big' }, `+${r.shards}`),
        h('b', null, r.item ? r.item.name : `${r.shards} shards`),
        h('span', { class: 'note' }, r.item ? SLOT_NAMES[r.item.slot] : `You already own every ${r.rarity} item, so this one pays shards.`),
        r.item ? h('button', { class: 'btn', onclick: () => { equip(w, r.item!.id); commit(true); audio.click(); render(); } }, 'Equip') : null,
      ),
    );
    render();
  };

  const renderItems = () => {
    clear(items);
    for (const slot of SLOTS) {
      const on = equipped(w, slot);
      const row = h('div', { class: 'locker-row' });
      for (const c of COSMETICS.filter((x) => x.slot === slot)) {
        const have = owns(w, c.id);
        const isOn = on.id === c.id;
        const cost = CRAFT_COST[c.rarity];
        const btn = isOn
          ? h('span', { class: 'chip ok' }, 'Equipped')
          : have
            ? h('button', { class: 'btn small', onclick: () => { equip(w, c.id); commit(true); audio.click(); render(); } }, 'Equip')
            : h('button', {
              class: 'btn small ghost',
              disabled: w.shards < cost ? true : undefined,
              title: w.shards < cost ? `Needs ${cost} shards` : undefined,
              onclick: () => { if (!craft(w, c.id)) { commit(true); audio.click(); render(); } },
            }, `Make · ${cost}`);
        row.append(h('div', { class: `item r-${c.rarity}${have ? '' : ' missing'}${isOn ? ' on' : ''}` },
          swatch(c),
          h('div', { class: 'item-text' }, h('b', null, c.name), h('small', null, RARITY_NAME[c.rarity])),
          btn,
        ));
      }
      items.append(h('section', null, h('h3', null, SLOT_NAMES[slot]), row));
    }
  };

  const odds = h('section', { class: 'odds panel' },
    h('h3', null, 'Odds per capsule'),
    h('p', { class: 'note' }, `Each new star earns ${SHARDS_PER_STAR} shards. Choose Make in the collection to unlock a specific item.`),
    h('table', null, h('tbody', null,
      ...RARITIES.map((r) => h('tr', { class: `r-${r}` },
        h('td', null, RARITY_NAME[r]),
        h('td', null, `${ODDS[r]}%`),
        h('td', { class: 'note' }, `${COSMETICS.filter((c) => c.rarity === r).length} items · duplicate = ${DUPLICATE_SHARDS[r]} shards`),
      )),
    )),
    h('p', { class: 'note' }, `You never get an item you already own while its rarity still has items you lack. After ${PITY_LIMIT - 1} opens without an epic or legendary, the next one is epic or better. Everything here is cosmetic, earned only by playing, and cannot be bought or traded.`),
  );

  const render = () => {
    renderHead();
    renderItems();
  };
  render();
  return h('div', { class: 'screen locker' },
    h('div', { class: 'screen-head' },
      h('button', { class: 'btn', onclick: () => back() }, '← Back'),
      h('h1', null, 'Locker'),
      h('span', { class: 'grow' }),
    ),
    h('details', { class: 'achievements panel' }, h('summary', null, 'Achievements'),
      ...achievements(s).map((a) => h('div', { class: a.earned ? 'earned' : '' }, h('span', { 'aria-label': a.earned ? 'Earned' : 'Locked' }, a.earned ? '✓' : '◇'), h('b', null, a.name), a.detail))),
    h('div', { class: 'screen-body locker-body' },
      h('div', { class: 'locker-left' }, head, reveal, odds),
      items,
    ),
  );
}
