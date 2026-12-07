import { expect, test } from 'bun:test';
import { firstCall, SHARDS_PER_STAR } from '@entropy/content';
import { computeScore, createGame, recordReplay } from '@entropy/engine';
import { defaultSave, loadSave, mergeSaves } from '@entropy/protocol';
import type { GameResult } from './game.ts';
import { achievements, creditShift } from './progress.ts';

function result(): GameResult {
  const def = firstCall();
  const sim = createGame(def);
  return { def, mode: 'campaign', ranked: true, mods: [], time: 55, reason: 'finished', rootFixes: 2,
    status: 'won', replay: recordReplay(sim, []), score: { ...computeScore(sim), stars: 3, total: 14000 } };
}

test('new stars earn direct currency and replays of the same successful shift do not farm it', () => {
  const s = defaultSave();
  const r = result();
  const first = creditShift(s, r);
  expect(first.stars).toBe(3);
  expect(first.shards).toBe(3 * SHARDS_PER_STAR);
  expect(first.milestones.map(a => a.name)).toContain('First responder');
  const repeat = creditShift(s, r);
  expect(repeat.tokens).toBe(0);
  expect(repeat.shards).toBe(0);
  expect(repeat.milestones).toHaveLength(0);
  expect(s.stats.rootFixes).toBe(4);
  expect(achievements(loadSave(s))).toEqual(achievements(s));
});

test('records keep ranked modifier categories and survival time across saves', () => {
  const a = defaultSave(0), b = defaultSave(1000);
  const r = result();
  creditShift(a, r);
  const practice = { ...r, ranked: false, score: { ...r.score, total: 20000 } };
  expect(creditShift(a, practice).newBest).toBe(false);
  const rec = a.progress[r.def.id]!;
  expect(rec.best).toBe(14000);
  const modded = { ...r, mods: ['overclock'], score: { ...r.score, total: 8000 } };
  creditShift(b, modded);
  expect(creditShift(b, { ...modded, score: { ...modded.score, total: 8500 } }).newBest).toBe(true);
  a.progress['endless:01'] = { ...rec, bestTime: 600 };
  b.progress['endless:01'] = { ...rec, bestTime: 300 };
  const merged = mergeSaves(a, b);
  expect(merged.progress[r.def.id]!.best).toBe(14000);
  expect(Object.values(merged.progress[r.def.id]!.byMods).sort((x,y) => x - y)).toEqual([8500, 14000]);
  expect(merged.progress['endless:01']!.bestTime).toBe(600);
});

test('old progress survives migration, including already-earned milestones', () => {
  const s = loadSave({v: 1, settings: {volume: .35}, progress: {'main:0001': { stars: 3, wins: 1, plays: 1, best: 100 }}});
  expect(s.settings.volumes.master).toBe(.35);
  expect(s.progress['main:0001']!.stars).toBe(3);
  expect(achievements(s).find(a => a.name === 'Three stars')?.earned).toBe(true);
});

test('daily bonus credits a first ranked win once even for a zero-score result', () => {
  const s = defaultSave();
  const r = result();
  r.mode = 'daily'; r.def.id = 'daily:2026-01-01'; r.score.total = 0;
  expect(creditShift(s, { ...r, ranked: false }).firstShift).toBe(false);
  expect(creditShift(s, r).firstShift).toBe(true);
  expect(creditShift(s, r).firstShift).toBe(false);
});

test('team victories earn direct currency and keep their own score category', () => {
  const s = defaultSave();
  const r = result();
  const team = creditShift(s, { ...r, mode: 'coop', replay: { ...r.replay, players: 2 } });
  expect(team.shards).toBe(3 * SHARDS_PER_STAR);
  expect(s.progress[r.def.id]).toMatchObject({ wins: 1, stars: 3, best: 0, byMods: { 'coop-2:none': 14000 } });
  expect(creditShift(s, r).tokens).toBe(0);
  expect(s.progress[r.def.id]!.byMods).toEqual({ 'coop-2:none': 14000, none: 14000 });
});
