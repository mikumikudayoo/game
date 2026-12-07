import { expect, test } from 'bun:test';
import { loadSave, mergeSaves } from '../../protocol/src/save.ts';
import { CHAPTERS, MAIN, decodeChallenge, defFingerprint, encodeChallenge, exportPack, levelEntry, loadLevel, loadPack, unlockedLevels } from './index.ts';

test('appending chapter 13 preserves migrated records and opens the next level', () => {
  const chapter = { ...CHAPTERS[CHAPTERS.length - 1]!, id: 13, from: 1001, to: 1004, title: 'Next shift', intro: {} };
  const manifest = { ...MAIN, count: 1004, chapters: [...CHAPTERS, chapter] };
  const save = loadSave({ v: 1, settings: { volume: 0.4 }, progress: { 'main:1000': { best: 700, wins: 1 } } });
  expect(save.settings.volumes.master).toBe(0.4);
  const merged = mergeSaves(save, loadSave({ v: 2, progress: { 'main:1001': { best: 800, wins: 1 } } }));
  expect(merged.progress['main:1000']?.best).toBe(700);
  expect(merged.progress['main:1001']?.best).toBe(800);
  expect(unlockedLevels((id) => Number(id.split(':')[1]) <= 1000, manifest).has(1001)).toBe(true);
  const alternate = { ...manifest, id: 'night', entry: (n: number) => levelEntry(n, 'night') };
  expect([...unlockedLevels((id) => id.startsWith('main:'), alternate)]).toEqual([1]);
});

test('the generator can build a playable scenario beyond the current manifest', () => {
  const level = loadLevel(1001);
  expect(level.id).toBe('main:1001');
  expect(level.nodes.length).toBeGreaterThan(1);
  expect(level.duration).toBeGreaterThan(0);
}, 120000);

test('custom challenge codes round-trip digit-leading seeds and read older codes', () => {
  const id = 'custom:0001:4amber';
  const mods = ['blind'];
  expect(decodeChallenge(encodeChallenge({ id, mods }))).toMatchObject({ id, mods, ok: true });
  expect(decodeChallenge('E1-G420K3X9').id).toBe('custom:0420:k3x9');
  expect(decodeChallenge('E1-D20260231').ok).toBe(false);
});

test('a pack round-trips edited content and sanitizes nested data before simulation', () => {
  const meta = { name: 'First shift', id: 'first-shift', author: 'Maker', description: '', version: 1 };
  const level = loadLevel(1);
  const doc = JSON.parse(exportPack(meta, [level]));
  doc.levels[0].nodes[0].extension = 'ignore';
  doc.levels[0].links[0].srlg = 'Harbor corridor';
  doc.levels[0].links[1].srlg = '';
  doc.levels[0].events.push({ kind: 'srlgCut', t: 40, srlg: 'Harbor corridor' });
  const valid = loadPack(JSON.stringify(doc), { quiet: true });
  expect(valid.ok).toBe(true);
  expect(valid.pack?.levels[0]?.nodes[0]).not.toHaveProperty('extension');
  expect(valid.pack?.levels[0]?.id).toBe('pack-first-shift:0001');
  level.events[0]!.t++;
  expect(defFingerprint(level)).not.toBe(defFingerprint(loadLevel(1)));
  for (const edit of [{ nodes: [null] }, { events: [{ t: 0, kind: 'unknown' }] },
    { crews: 1.5 }, { objectives: [{ kind: 'uptime', target: 0.9, svc: 'absent' }] }]) {
    const rejected = loadPack(JSON.stringify({ ...doc, levels: [{ ...doc.levels[0], ...edit }] }), { quiet: true });
    expect(rejected.ok).toBe(false);
    expect(rejected.pack).toBeNull();
  }
});
