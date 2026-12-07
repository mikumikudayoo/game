import { checkModifiers } from '@entropy/engine';
import { SHARDS_PER_STAR } from '@entropy/content';
import type { SaveData } from '@entropy/protocol';
import type { GameResult } from './game.ts';

/** Milestones derive from saved records, so existing players keep credit. */
export function achievements(s: SaveData) {
  return [
    { name: 'First responder', detail: 'Survive a shift.', earned: s.stats.won > 0 },
    { name: 'Chain reaction', detail: 'Resolve three incidents with one repair.', earned: s.stats.bestCombo >= 3 },
    { name: 'Ahead of the storm', detail: 'Prevent a forecast failure.', earned: s.stats.prevented > 0 },
    { name: 'Three stars', detail: 'Earn three stars in a campaign shift.', earned: Object.entries(s.progress).some(([id, rec]) => id.startsWith('main:') && rec.stars === 3) },
    { name: 'Long shift', detail: 'Hold the grid for five minutes in Endless.', earned: s.stats.endlessBest >= 300 },
  ];
}

/** Called once by a completed shift. Reading a result card or replay never awards progress. */
export function creditShift(s: SaveData, r: GameResult) {
  const prior = achievements(s).map((a) => a.earned);
  const endless = r.def.tags?.includes('endless') ?? false;
  const key = endless ? `endless:${r.def.id.split(':')[1]}` : r.def.id;
  const rec = s.progress[key] ??= { best: 0, stars: 0, wins: 0, plays: 0, byMods: {} };
  const modifiers = checkModifiers(r.mods).key;
  const modKey = r.mode === 'coop' ? `coop-${r.replay.players}:${modifiers}` : modifiers;
  let tokens = 0;
  let shards = 0;
  let stars = 0;
  let newBest = false;
  let firstShift = false;
  rec.plays++;
  s.stats.played++;
  s.stats.playSeconds += r.time;
  s.stats.combos += r.score.combos;
  s.stats.bestCombo = Math.max(s.stats.bestCombo, r.score.bestCombo);
  s.stats.prevented += r.score.prevented;
  s.stats.rootFixes += r.rootFixes ?? 0;
  if (endless && r.ranked) {
    const prev = rec.bestTime ?? 0;
    if (r.time > prev) {
      newBest = prev > 0;
      rec.bestTime = r.time;
      tokens += Math.floor(r.time / 300) - Math.floor(prev / 300);
    }
    s.stats.endlessBest = Math.max(s.stats.endlessBest, r.time);
  }
  if (r.status === 'won') {
    rec.wins++;
    s.stats.won++;
    stars = r.ranked ? r.score.stars : Math.min(1, r.score.stars);
    const newStars = Math.max(0, stars - rec.stars);
    tokens += newStars;
    shards += newStars * SHARDS_PER_STAR;
    rec.stars = Math.max(rec.stars, stars);
    if ((r.mode === 'daily' || r.mode === 'weekly') && r.ranked) {
      firstShift = !Object.hasOwn(s.daily, r.def.id);
      if (firstShift) tokens++;
      s.daily[r.def.id] = Math.max(s.daily[r.def.id] ?? 0, r.score.total);
    }
  }
  if (r.ranked && (endless || r.status === 'won')) {
    const previous = rec.byMods[modKey];
    if (!endless && previous !== undefined) newBest = r.score.total > previous;
    if (r.mode !== 'coop') rec.best = Math.max(rec.best, r.score.total);
    rec.byMods[modKey] = Math.max(previous ?? 0, r.score.total);
  }
  if (r.def.tags?.includes('community')) { tokens = 0; shards = 0; }
  s.capsules.tokens += tokens;
  s.capsules.shards += shards;
  const milestones = achievements(s).filter((a, i) => a.earned && !prior[i]);
  return { tokens, shards, stars, newBest, firstShift, milestones };
}
