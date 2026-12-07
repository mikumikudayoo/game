import { describe, expect, test } from 'bun:test';
import { CursorSequence, matchAction, MENU_TICKS, MOVE_TICKS, TAP_TICKS, TOTAL_TICKS } from './spectator-seq.ts';

const act = { t: 'reboot', node: 3 } as const;

describe('cursor sequence', () => {
  test('one action lasts 8 ticks (0.4 s at 20 Hz) and is applied only at the end', () => {
    expect(TOTAL_TICKS).toBe(MOVE_TICKS + TAP_TICKS + MENU_TICKS);
    expect(TOTAL_TICKS / 20).toBeCloseTo(0.4);
    const s = new CursorSequence();
    s.push(100, 3, act, 1, 'Reboot');
    expect(s.view(99).item).toBeNull();
    expect(s.view(100).phase).toBe('move');
    expect(s.view(100 + MOVE_TICKS).phase).toBe('tap');
    expect(s.view(100 + MOVE_TICKS + TAP_TICKS).phase).toBe('menu');
    expect(s.due(100 + TOTAL_TICKS - 1)).toHaveLength(0);
    const done = s.due(100 + TOTAL_TICKS);
    expect(done.map((d) => d.action)).toEqual([act]);
    expect(s.view(200).rest).toBe(3);
    expect(s.due(300)).toHaveLength(0);
  });

  test('a second action waits for the first and remembers where the cursor came from', () => {
    const s = new CursorSequence();
    s.push(10, 1, act, 0, 'a');
    const b = s.push(12, 2, act, 0, 'b');
    expect(b.start).toBe(10 + TOTAL_TICKS);
    expect(b.from).toBe(1);
    expect(s.due(10 + TOTAL_TICKS).length).toBe(1);
    expect(s.due(10 + 2 * TOTAL_TICKS).length).toBe(1);
  });

  test('matchAction finds the radial entry and ignores the crew choice', () => {
    const list = [
      { action: { t: 'reboot', node: 3 } as const },
      { action: { t: 'dispatch', target: 5, task: 'repair' } as const },
    ];
    expect(matchAction(list, { t: 'reboot', node: 3, p: 0 })).toBe(0);
    expect(matchAction(list, { t: 'dispatch', target: 5, crew: 2, task: 'repair' })).toBe(1);
    expect(matchAction(list, { t: 'reboot', node: 4 })).toBe(-1);
  });
});
