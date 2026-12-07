/**
 * Modifier picker: toggle modifiers by category and see, before starting,
 * what the set does to the score, whether it still counts as a ranked run,
 * and which combinations are impossible or likely to be.
 */
import { checkModifiers, MODIFIERS, MODIFIER_PRESETS, type ModCategory, type ScenarioDef, modifier } from '@entropy/engine';
import { audio } from '../audio.ts';
import { clear, h, icon } from './dom.ts';
import { closePopover, modifierMark } from './help.ts';

const CATEGORY: Record<ModCategory, string> = {
  tempo: 'Tempo',
  information: 'Information',
  resources: 'Crews and money',
  reliability: 'Reliability',
  trust: 'Trust and keys',
  compute: 'Computing',
  demand: 'Demand',
  meta: 'Rules',
};

export interface PickerOptions {
  /** mechanics of the level, to flag modifiers that would do nothing */
  mechanics?: string[];
  scenario?: ScenarioDef;
  /** modifiers fixed by the mode (daily twists): shown, not removable */
  locked?: string[];
  /** hide practice-only modifiers (custom challenge codes are meant to be compared) */
  rankedOnly?: boolean;
  sandbox?: boolean;
  title?: string;
}

export function modPicker(initial: string[], opts: PickerOptions, done: (mods: string[]) => void, cancel: () => void): HTMLElement {
  const mechanics = opts.scenario?.mechanics ?? opts.mechanics;
  const locked = new Set(opts.locked ?? []);
  const chosen = new Set(initial.filter((m) => !locked.has(m)));
  const summary = h('div', { class: 'mod-summary', 'aria-live': 'polite' });
  const list = h('div', { class: 'mod-list' });

  const all = () => [...locked, ...chosen];
  const presets = h('div', { class: 'row-buttons', 'aria-label': 'Modifier presets' });
  for (const preset of MODIFIER_PRESETS) {
    const ids = [...new Set([...locked, ...preset.ids])];
    if (!checkModifiers(ids, opts.scenario ?? mechanics).ok) continue;
    if (mechanics && preset.ids.some((id) => {
      const req = modifier(id).requires;
      return req && !req.some((m) => mechanics!.includes(m));
    })) continue;
    presets.append(h('button', { class: 'btn small', onclick: () => {
      chosen.clear();
      for (const id of preset.ids) if (!locked.has(id)) chosen.add(id);
      audio.click();
      render();
    } }, preset.name));
  }

  const render = () => {
    closePopover(false);
    clear(list);
    const ids = all();
    const cats = [...new Set(MODIFIERS.map((m) => m.category))];
    for (const cat of cats) {
      const mods = MODIFIERS.filter((m) => m.category === cat && (!opts.rankedOnly || m.ranked || locked.has(m.id)));
      if (!mods.length) continue;
      const row = h('div', { class: 'mod-row' });
      for (const m of mods) {
        const on = chosen.has(m.id) || locked.has(m.id);
        const clash = !on ? ids.find((o) => m.incompatible?.includes(o) || modifier(o).incompatible?.includes(m.id)) : undefined;
        const idle = mechanics && m.requires && !m.requires.some((r) => mechanics!.includes(r));
        const b = h('button', {
          class: `mod${on ? ' on' : ''}${clash ? ' clash' : ''}${idle ? ' idle' : ''}${locked.has(m.id) ? ' fixed' : ''}`,
          'aria-pressed': on ? 'true' : 'false',
          disabled: locked.has(m.id) || (clash && locked.has(clash)) ? true : undefined,
          onclick: () => {
            audio.click();
            if (chosen.has(m.id)) chosen.delete(m.id);
            else {
              // picking one side of an incompatible pair replaces the other
              for (const o of [...chosen]) if (m.incompatible?.includes(o) || modifier(o).incompatible?.includes(m.id)) chosen.delete(o);
              chosen.add(m.id);
            }
            render();
          },
        },
          h('span', { class: 'mod-top' }, h('b', null, m.name), h('span', { class: 'mult' }, m.ranked ? `×${idle ? 1 : m.mult}` : 'practice')),
          h('span', { class: 'mod-desc' }, m.desc),
          clash ? h('span', { class: 'mod-why' }, locked.has(clash) ? `Conflicts with fixed modifier ${modifier(clash).name}` : `Replaces ${modifier(clash).name}`) : null,
          idle ? h('span', { class: 'mod-why' }, 'No effect on this level') : null,
          locked.has(m.id) ? h('span', { class: 'mod-why' }, 'Part of this shift') : null,
        );
        const q = modifierMark(m.id, mechanics);
        row.append(h('div', { class: 'mod-cell' }, b, q));
      }
      list.append(h('section', null, h('h3', null, CATEGORY[cat]), row));
    }
    clear(summary);
    const chk = checkModifiers(ids, opts.scenario ?? mechanics);
    if (opts.sandbox) summary.append(h('div', { class: 'mod-rank practice' }, 'Sandbox practice'));
    else summary.append(
      h('div', { class: 'mod-mult' }, h('small', null, 'Score'), h('b', null, `×${chk.mult}`)),
      h('div', { class: `mod-rank${chk.ranked ? '' : ' practice'}` }, chk.ranked ? 'Ranked run' : 'Practice run: wins count, but stars stop at one and no best score is kept'),
    );
    summary.append(
      ...chk.errors.map((e) => h('p', { class: 'mod-err' }, e)),
      ...chk.warnings.map((w) => h('p', { class: 'mod-warn' }, w)),
    );
    apply.disabled = !chk.ok;
  };

  const apply = h('button', { class: 'btn primary', onclick: () => { audio.click(); done([...chosen].sort()); } }, icon('play'), 'Use these');
  render();
  return h('div', { class: 'screen opaque-soft', role: 'dialog', 'aria-label': opts.title ?? 'Modifiers' },
    h('div', { class: 'screen-head' },
      h('button', { class: 'btn', onclick: () => cancel() }, '← Back'),
      h('h1', null, opts.title ?? 'Modifiers'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn ghost', onclick: () => { chosen.clear(); audio.click(); render(); } }, 'Clear'),
      apply,
    ),
    h('div', { class: 'screen-body mod-body' }, summary, presets, list),
  );
}

/** Short human list: "Blind Diagnosis, Overclock". */
export function modNames(ids: string[]): string {
  return ids.map((id) => modifier(id).name).join(', ');
}
