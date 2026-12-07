/**
 * Offline check for daily and weekly shifts.
 *
 *   bun packages/tools/src/tune-modes.ts [--start 2026-12-01] [--days 400] [--weeks 60] [--jobs 4]
 *
 * For each upcoming day and week it searches for the intensity at which the
 * reference controller wins (with the shift's twists) and doing nothing
 * loses, and records it in packages/procgen/data/modes.validation.json.
 * Shifts past the recorded range fall back to an estimate from the campaign
 * tuning, so the game keeps working; re-run this before the range runs out.
 */
import { dailyLevel, dailyPlan, dayKey, GEN_VERSION, type ModeTuning, runBot, weekKey, weeklyLevel, weeklyPlan } from '@entropy/procgen';
import { join } from 'node:path';
import { renameSync, writeFileSync } from 'node:fs';

const DATA = join(import.meta.dir, '../../procgen/data/modes.validation.json');
const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const k = args.indexOf(`--${name}`);
  return k >= 0 ? args[k + 1] : undefined;
};

interface Out {
  key: string;
  a: number;
  i: number;
  ok: boolean;
  note: string;
}

function tuneOne(key: string): Out {
  const weekly = key.includes('W');
  const plan = weekly ? weeklyPlan(key) : dailyPlan(key);
  const level = weekly ? weeklyLevel : dailyLevel;
  const attempts = args.includes('--reroll') ? [...new Set([plan.attempt, 0, 1, 2])] : [plan.attempt];
  let best: Out | undefined;
  for (const a of attempts) {
    let i = plan.intensity;
    const lost = new Set<number>();
    for (let step = 0; step < 8; step++) {
      const m = level(key, { intensity: i, attempt: a });
      const expert = runBot(m.def, { mods: m.mods });
      if (expert.status !== 'won') {
        lost.add(i);
        if (i <= -3) break;
        i--;
        continue;
      }
      const idle = runBot(m.def, { mods: m.mods, apm: 0 });
      const note = `n=${plan.n} [${plan.mods.join(',')}] a${a} i${i} expert=${expert.trust}/up${expert.uptime} idle=${idle.status}`;
      if (idle.status === 'lost') return { key, a, i, ok: true, note };
      if (!best || best.i < i) best = { key, a, i, ok: false, note: `${note} (idle wins)` };
      if (i >= 4 || lost.has(i + 1)) break;
      i++;
    }
  }
  return best ?? { key, a: 0, i: -3, ok: false, note: `n=${plan.n} no winnable variant` };
}

async function main(): Promise<void> {
  if (args.includes('--worker')) {
    for (const key of (opt('keys') ?? '').split(',').filter(Boolean)) console.log(JSON.stringify(tuneOne(key)));
    return;
  }
  const start = new Date(`${opt('start') ?? dayKey()}T12:00:00Z`);
  const days = Number(opt('days') ?? 400);
  const weeks = Number(opt('weeks') ?? 60);
  const jobs = Math.max(1, Number(opt('jobs') ?? 4));
  const data = (await Bun.file(DATA).json()) as ModeTuning;
  if (data.genVersion !== GEN_VERSION) Object.assign(data, { genVersion: GEN_VERSION, daily: {}, weekly: {} });
  const keys: string[] = [];
  for (let k = 0; k < days; k++) keys.push(dayKey(new Date(start.getTime() + k * 86400000)));
  for (let k = 0; k < weeks; k++) keys.push(weekKey(new Date(start.getTime() + k * 7 * 86400000)));
  const selected = opt('keys')?.split(',').filter(Boolean) ?? keys;
  const todo = [...new Set(selected)].filter((k) => (k.includes('W') ? data.weekly[k] : data.daily[k]) === undefined || args.includes('--all'));
  const chunks: string[][] = Array.from({ length: jobs }, () => []);
  todo.forEach((k, j) => chunks[j % jobs]!.push(k));
  let done = 0;
  let soft = 0;
  const write = () => {
    data.checkedAt = new Date().toISOString();
    const sort = (o: ModeTuning['daily']) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
    data.daily = sort(data.daily);
    data.weekly = sort(data.weekly);
    writeFileSync(`${DATA}.${process.pid}.tmp`, `${JSON.stringify(data, null, 1)}\n`);
    renameSync(`${DATA}.${process.pid}.tmp`, DATA);
  };
  await Promise.all(chunks.map(async (list) => {
    // small batches per process keep memory flat and progress visible
    for (let b = 0; b < list.length; b += 10) {
      const batch = list.slice(b, b + 10);
      const proc = Bun.spawn([process.execPath, import.meta.path, '--worker', '--reroll', '--keys', batch.join(',')], { stdout: 'pipe', stderr: 'inherit' });
      const text = await new Response(proc.stdout).text();
      if (await proc.exited !== 0) throw new Error(`Tuning worker failed for ${batch.join(', ')}`);
      const rows = text.trim().split('\n').map(line => JSON.parse(line) as Out);
      if (rows.length !== batch.length || rows.some((o, k) => o.key !== batch[k])) throw new Error('Tuning worker returned incomplete results');
      for (const o of rows) {
        const table = o.key.includes('W') ? data.weekly : data.daily;
        if (o.ok) table[o.key] = o.a > 0 ? { a: o.a, i: o.i } : o.i;
        else delete table[o.key];
        done++;
        if (!o.ok) soft++;
        console.log(`[${done}/${todo.length}] ${o.key} ${o.ok ? 'ok  ' : 'SOFT'} ${o.note}`);
      }
      await write();
    }
  }));
  await write();
  console.log(`checked ${done} shift(s); ${soft} soft`);
  if (soft) process.exitCode = 1;
}

await main();
