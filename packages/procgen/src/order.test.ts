import { describe, expect, test } from 'bun:test';
import { MAIN_LEVELS } from './chapters.ts';
import { generateLevel } from './generate.ts';
import { levelEntry, loadLevel } from './manifest.ts';
import { checkIntroOrder, checkIntroTable } from './order.ts';

describe('introduction order', () => {
  test('the chapter table introduces every mechanic after its dependencies', () => {
    expect(checkIntroTable()).toEqual([]);
  });

  test('handcrafted levels only use systems introduced by then', () => {
    for (const n of [1, 150, 220, 362, 435, 455, 850, 1000]) {
      expect({ n, issues: checkIntroOrder(loadLevel(n), n) }).toEqual({ n, issues: [] });
    }
  });

  test('generated levels only use systems introduced by then (every 9th level)', () => {
    for (let n = 2; n < MAIN_LEVELS; n += 9) {
      const e = levelEntry(n);
      if (e.source.type === 'handcrafted') continue;
      // preview skips calibration; the layout and schedule are the campaign's
      const def = generateLevel(n, { attempt: e.source.attempt, intensity: e.source.intensity, preview: true });
      expect({ n, issues: checkIntroOrder(def, n) }).toEqual({ n, issues: [] });
    }
  });
});
