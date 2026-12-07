import { describe, expect, test } from 'bun:test';
import { registry } from '@entropy/engine';
import { CHAPTERS } from '../../procgen/src/chapters.ts';
import { COMPONENT_HELP, LINK_HELP } from './help-components.ts';
import { helpFor, type ComponentHelp, type HelpItem } from './help.ts';

const reg = registry();
const mechanics = new Set(CHAPTERS.flatMap((c) => Object.keys(c.intro)));

function items(h: ComponentHelp): HelpItem[] {
  return [...(h.dependsOn ?? []), ...(h.readings ?? []), ...h.faults, ...h.recovery];
}

const all: [string, string, ComponentHelp][] = [
  ...Object.entries(COMPONENT_HELP).map(([id, h]) => ['node', id, h] as [string, string, ComponentHelp]),
  ...Object.entries(LINK_HELP).map(([id, h]) => ['link', id, h] as [string, string, ComponentHelp]),
];

describe('component help', () => {
  test('every node type and link kind has an entry', () => {
    for (const id of reg.types.keys()) expect(COMPONENT_HELP[id], `node ${id}`).toBeDefined();
    for (const id of reg.links.keys()) expect(LINK_HELP[id], `link ${id}`).toBeDefined();
  });

  test('no entries for unknown ids', () => {
    for (const id of Object.keys(COMPONENT_HELP)) expect(reg.types.has(id), id).toBe(true);
    for (const id of Object.keys(LINK_HELP)) expect(reg.links.has(id), id).toBe(true);
  });

  test('each entry has a purpose, a fault and a recovery', () => {
    for (const [kind, id, h] of all) {
      expect(h.purpose.length, `${kind} ${id} purpose`).toBeGreaterThan(0);
      expect(h.faults.length, `${kind} ${id} faults`).toBeGreaterThan(0);
      expect(h.recovery.length, `${kind} ${id} recovery`).toBeGreaterThan(0);
    }
  });

  test('mechanic tags are real mechanic ids', () => {
    for (const [kind, id, h] of all) {
      for (const it of items(h)) if (it.mechanic) expect(mechanics.has(it.mechanic), `${kind} ${id} ${it.title}: ${it.mechanic}`).toBe(true);
    }
  });

  test('texts are short and have no em dashes', () => {
    for (const [kind, id, h] of all) {
      const texts = [h.purpose, h.thinking ?? '', ...items(h).flatMap((i) => [i.title, i.text])];
      for (const t of texts) {
        expect(t.length, `${kind} ${id}: ${t}`).toBeLessThan(240);
        expect(t.includes('—'), `${kind} ${id} em dash: ${t}`).toBe(false);
      }
    }
  });

  test('with no mechanics active, no line is tagged', () => {
    for (const [kind, id] of all) {
      const table = kind === 'node' ? COMPONENT_HELP : LINK_HELP;
      const r = helpFor(kind as 'node' | 'link', id, []);
      expect(r, `${kind} ${id}`).not.toBeNull();
      for (const it of [...r!.readings, ...r!.faults, ...r!.recovery]) {
        const src = items(table[id]!).find((x) => x.title === it.title && x.text === it.text);
        expect(src?.mechanic, `${kind} ${id} ${it.title}`).toBeUndefined();
      }
    }
  });
});
