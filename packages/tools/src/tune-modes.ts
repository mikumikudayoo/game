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

const DATA = join(import.meta.dir, '../../procgen/data/modes.validation.json');
const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const k = args.indexOf(`--${name}`);
  return k >= 0 ? args[k + 1] : undefined;
};

interface Out {
  key: string;
  i: number;
  ok: boolean;
  note: string;
}

function tuneOne(key: string): Out {
  const weekly = key.includes('W');
  const plan = weekly ? weeklyPlan(key) : dailyPlan(key);
  const build = (i: number) => (weekly ? weeklyLevel(key, { intensity: i }) : dailyLevel(key, { intensity: i }));
  let i = plan.intensity;
  const lost = new Set<number>();
  let best: Out | null = null;
  for (let step = 0; step < 8; step++) {
    const m = build(i);
    const e = runBot(m.def, { mods: m.mods });
    if (e.status !== 'won') {
      lost.add(i);
      if (i <= -3) break;
      i--;
      continue;
    }
    const idle = runBot(m.def, { mods: m.mods, apm: 0 });
    const note = `n=${plan.n} [${plan.mods.join(',')}] i${i} expert=${e.trust}/up${e.uptime} idle=${idle.status}`;
    if (idle.status !== 'won') return { key, i, ok: true, note };
    if (!best || best.i < i) best = { key, i, ok: false, note: `${note} (idle wins)` };
    if (i >= 4 || lost.has(i + 1)) break;
    i++;
  }
  return best ?? { key, i: -3, ok: false, note: `n=${plan.n} no winnable intensity` };
}

async function main(): Promise<void> {
  if (args.includes('--worker')) {
    for (const key of (opt('keys') ?? '').split(',').filter(Boolean)) process.stdout.write(`${JSON.stringify(tuneOne(key))}\n`);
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
  const todo = [...new Set(keys)].filter((k) => (k.includes('W') ? data.weekly[k] : data.daily[k]) === undefined || args.includes('--all'));
  const chunks: string[][] = Array.from({ length: jobs }, () => []);
  todo.forEach((k, j) => chunks[j % jobs]!.push(k));
  let done = 0;
  let soft = 0;
  const write = async () => {
    data.checkedAt = new Date().toISOString();
    const sort = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
    data.daily = sort(data.daily);
    data.weekly = sort(data.weekly);
    await Bun.write(DATA, `${JSON.stringify(data, null, 1)}\n`);
  };
  await Promise.all(chunks.map(async (list) => {
    // small batches per process keep memory flat and progress visible
    for (let b = 0; b < list.length; b += 10) {
      const batch = list.slice(b, b + 10);
      const proc = Bun.spawn(['bun', import.meta.path, '--worker', '--keys', batch.join(',')], { stdout: 'pipe', stderr: 'inherit' });
      const text = await new Response(proc.stdout).text();
      await proc.exited;
      for (const line of text.split('\n').filter(Boolean)) {
        const o = JSON.parse(line) as Out;
        if (o.key.includes('W')) data.weekly[o.key] = o.i;
        else data.daily[o.key] = o.i;
        done++;
        if (!o.ok) soft++;
        console.log(`[${done}/${todo.length}] ${o.key} ${o.ok ? 'ok  ' : 'SOFT'} ${o.note}`);
      }
      await write();
    }
  }));
  await write();
  console.log(`checked ${done} shift(s); ${soft} soft`);
}

await main();
