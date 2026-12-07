import { describe, expect, test } from 'bun:test';
import { introLevel, levelKind, mechanicsAt } from './chapters.ts';
import { chapterMapLevel, dailyPlan, decodeChallenge, modeLock, unmetIntro, weeklyPlan } from './modes.ts';

const upTo = (last: number) => (n: number) => n <= last;

describe('mode gating', () => {
  test('a new player has met nothing', () => {
    expect(unmetIntro(1, () => false)).toBe(1);
  });

  test('systems count as met once their introduction is won', () => {
    expect(unmetIntro(17, upTo(1))).toBeNull();
    expect(unmetIntro(18, upTo(17))).toBe(18);
    expect(unmetIntro(18, upTo(18))).toBeNull();
  });

  test('the latest unmet introduction is reported', () => {
    // level 420 needs broadcast (401) and consensus (415)
    expect(unmetIntro(420, upTo(400))).toBe(415);
    expect(unmetIntro(420, upTo(414))).toBe(415);
    expect(unmetIntro(420, upTo(415))).toBeNull();
  });

  test('every mechanic at a level is covered by the check', () => {
    for (const n of [1, 60, 150, 260, 390, 480, 560, 700, 999]) {
      const need = Math.max(...mechanicsAt(n).map((m) => introLevel(m) ?? 0));
      expect(unmetIntro(n, upTo(need - 1))).toBe(need);
      expect(unmetIntro(n, upTo(need))).toBeNull();
    }
  });

  test('codes and maps are gated by the systems they use', () => {
    expect(modeLock('custom:0420:abc', upTo(1000))).toBeNull();
    expect(modeLock('custom:0420:abc', upTo(400))).toBe(415);
    const ch1 = chapterMapLevel(1);
    expect(modeLock(`endless:01:abc`, upTo(ch1))).toBeNull();
    expect(modeLock(`sandbox:01:abc`, upTo(20))).toBe(34);
    const d = decodeChallenge('E1-L42');
    expect(d.ok).toBe(true);
    expect(modeLock(d.id, upTo(33))).toBe(34);
  });

  test('daily shifts stay in chapters 1 to 3 on ordinary levels', () => {
    const start = Date.UTC(2026, 0, 1);
    for (let i = 0; i < 120; i++) {
      const day = new Date(start + i * 86400000).toISOString().slice(0, 10);
      const p = dailyPlan(day);
      expect(p.n).toBeGreaterThanOrEqual(12);
      expect(p.n).toBeLessThanOrEqual(200);
      expect(levelKind(p.n)).toBe('normal');
      expect(modeLock(`daily:${day}`, upTo(p.n))).toBeNull();
    }
  });

  test('dated twists respect the wear introduction throughout the published daily horizon', () => {
    const start = Date.UTC(2026, 11, 7);
    for (let k = 0; k < 400; k++) {
      const date = new Date(start + k * 86400000).toISOString().slice(0, 10);
      const plan = dailyPlan(date);
      if (plan.mods.includes('obsolete')) expect(mechanicsAt(plan.n)).toContain('wear');
    }
  });

  test('weekly shifts are gated like the campaign level they use', () => {
    const p = weeklyPlan('2026-W49');
    expect(modeLock('weekly:2026-W49', upTo(p.n))).toBeNull();
    expect(modeLock('weekly:2026-W49', upTo(100))).not.toBeNull();
  });
});
