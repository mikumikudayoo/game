/**
 * Offline campaign tuner.
 *
 *   bun packages/tools/src/tune.ts [--from 1] [--to 1000] [--jobs 4] [--missing]
 *
 * For every generated level it searches for a variant (layout re-roll and
 * intensity) that the reference controller wins and that doing nothing
 * loses, then records the choice and the controller's uptime ("par", used
 * for star thresholds) in packages/procgen/data/main.validation.json.
 * Handcrafted levels only get a par.
 *
 * Clients never run this: they read the recorded choice and generate the
 * level directly. Re-run it whenever GEN_VERSION or the engine balance
 * changes.
 */
import { generateLevel, GEN_VERSION, type LevelTuning, loadLevel, MAIN_LEVELS, runBot, validateQuiet, type ValidationData, levelEntry } from '@entropy/procgen';
import { join } from 'node:path';
import { writeFileSync, renameSync } from 'node:fs';

const DATA = join(import.meta.dir, '../../procgen/data/main.validation.json');

const args = process.argv.slice(2);
const opt = (name: string, d: number) => {
  const k = args.indexOf(`--${name}`);
  return k >= 0 ? Number(args[k + 1]) : d;
};
const flag = (name: string) => args.includes(`--${name}`);

const I_MIN = -3;
const I_MAX = 4;
const ATTEMPTS = 3;

interface Outcome {
  n: number;
  t: LevelTuning;
  note: string;
  ms: number;
}

function tuneLevel(n: number): Outcome {
  const t0 = performance.now();
  const entry = levelEntry(n);
  if (entry.source.type === 'handcrafted') {
    const def = loadLevel(n);
    const e = runBot(def);
    const idle = runBot(def, { apm: 0 });
    return { n, t: { par: round(e.uptime), ok: e.status === 'won' && idle.status === 'lost' }, note: `handcrafted expert=${e.status} idle=${idle.status}`, ms: performance.now() - t0 };
  }
  let fallback: { t: LevelTuning; note: string } | null = null;
  for (let a = 0; a < ATTEMPTS; a++) {
    let i = 0;
    const expertLost = new Set<number>();
    for (let step = 0; step < 8; step++) {
      const def = generateLevel(n, { attempt: a, intensity: i });
      const q = validateQuiet(def);
      if (!q.ok) {
        break;
      }
      const expert = runBot(def);
      if (expert.status !== 'won') {
        expertLost.add(i);
        if (i <= I_MIN) break;
        i--;
        continue;
      }
      const idle = runBot(def, { apm: 0 });
      const t: LevelTuning = { a, i, par: round(expert.uptime), ok: idle.status !== 'won' };
      const note = `a${a} i${i} expert=${expert.trust}/up${expert.uptime} idle=${idle.status}/${idle.trust}`;
      if (idle.status !== 'won') return { n, t, note, ms: performance.now() - t0 };
      // too easy: push harder unless one step harder already beat the controller
      if (!fallback || (fallback.t.i ?? 0) < i) fallback = { t, note: `${note} (idle wins)` };
      if (i >= I_MAX || expertLost.has(i + 1)) break;
      i++;
    }
  }
  if (fallback) return { n, t: fallback.t, note: fallback.note, ms: performance.now() - t0 };
  return { n, t: { a: 0, i: I_MIN, ok: false }, note: 'no variant the controller could win', ms: performance.now() - t0 };
}

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}

function compact(t: LevelTuning): LevelTuning {
  const out: LevelTuning = {};
  if (t.a) out.a = t.a;
  if (t.i) out.i = t.i;
  if (t.par !== undefined) out.par = t.par;
  out.ok = t.ok;
  return out;
}

async function main(): Promise<void> {
  const from = opt('from', 1);
  const to = opt('to', MAIN_LEVELS);
  if (flag('worker')) {
    for (let n = from; n <= to; n++) {
      const o = tuneLevel(n);
      console.log(JSON.stringify(o));
    }
    return;
  }
  const jobs = Math.max(1, opt('jobs', 4));
  const data = (await Bun.file(DATA).json()) as ValidationData;
  if (data.genVersion !== GEN_VERSION) {
    data.genVersion = GEN_VERSION;
    data.levels = {};
  }
  const ix = args.indexOf('--levels');
  const selected = ix >= 0 ? new Set((args[ix + 1] ?? '').split(',').map(Number)) : null;
  if (selected && [...selected].some(n => !Number.isSafeInteger(n) || n < from || n > to)) throw new Error('Invalid list of campaign levels');
  const todo: number[] = [];
  for (let n = from; n <= to; n++) if ((!selected || selected.has(n)) && (!flag('missing') || !data.levels[String(n)]) && (!flag('failed') || !data.levels[String(n)]?.ok)) todo.push(n);
  // interleave so every job gets a mix of small and large levels
  const chunks: number[][] = Array.from({ length: jobs }, () => []);
  todo.forEach((n, k) => chunks[k % jobs]!.push(n));
  const t0 = performance.now();
  let done = 0;
  let accepted = 0;
  const save = () => {
    data.checkedAt = new Date().toISOString();
    const sorted: Record<string, LevelTuning> = {};
    for (const k of Object.keys(data.levels).sort((a, b) => Number(a) - Number(b))) sorted[k] = data.levels[k]!;
    data.levels = sorted;
    writeFileSync(`${DATA}.${process.pid}.tmp`, `${JSON.stringify(data, null, 1)}\n`);
    renameSync(`${DATA}.${process.pid}.tmp`, DATA);
  };
  await Promise.all(
    chunks.map(async (list) => {
      for (const n of list) {
        const proc = Bun.spawn([process.execPath, import.meta.path, '--worker', '--from', String(n), '--to', String(n)], { stdout: 'pipe', stderr: 'inherit' });
        const out = await new Response(proc.stdout).text();
        if (await proc.exited !== 0 || !out.trim()) throw new Error(`No tuning result for level ${n}`);
        for (const line of out.split('\n')) {
          if (!line.trim()) continue;
          const o = JSON.parse(line) as Outcome;
          data.levels[String(o.n)] = compact(o.t);
          done++;
          if (o.t.ok) accepted++;
          console.log(`[${done}/${todo.length}] L${o.n} ${o.t.ok ? 'ok ' : 'SOFT'} ${o.note} ${Math.round(o.ms)}ms`);
          if (done % 25 === 0) await save();
        }
      }
    }),
  );
  await save();
  if (accepted !== done) process.exitCode = 1;
  console.log(`tuned ${done} level(s) in ${Math.round((performance.now() - t0) / 1000)}s; ${accepted} accepted, ${done - accepted} soft`);
}

await main();
