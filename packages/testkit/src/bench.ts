/**
 * Deterministic performance benchmarks.
 *
 *   bun run bench [-- --quick] [--json out.json] [--check]
 *
 * Simulation speed is measured by stepping a level for 60 s of sim time with
 * no actions (median of 3 runs). Timings depend on the machine and its load.
 * `--check` fails if level 1000 runs below 20x real time (400 ticks/s at 20 Hz).
 * `--quick` uses fewer levels, 20 s of sim time and a single run.
 */
import { createGame, restore, snapshot, stateHash } from '@entropy/engine';
import { generateLevel, loadLevel } from '@entropy/procgen';

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const check = args.includes('--check');
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;

const SIM_SECONDS = quick ? 20 : 60;
const RUNS = quick ? 1 : 3;
const SIM_LEVELS = quick ? [1, 300, 1000] : [1, 100, 300, 600, 900, 1000];
const GEN_LEVELS = quick ? [100, 1000] : [1, 100, 500, 1000];
const REAL_TIME_FACTOR = 20;

interface Row {
  name: string;
  value: number;
  unit: string;
  note?: string;
}
const rows: Row[] = [];

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** Time `fn` over `runs` runs and return the median in milliseconds. */
function time(runs: number, fn: () => void): number {
  const t: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    t.push(performance.now() - t0);
  }
  return median(t);
}

let level1000Rate = Infinity;

// loadLevel: first call per level (levels not used below), so the cache does not hide the cost
for (const n of quick ? [2, 150] : [2, 150, 450, 750, 999]) {
  const t0 = performance.now();
  loadLevel(n);
  rows.push({ name: `loadLevel, level ${n} (first call)`, value: round(performance.now() - t0), unit: 'ms' });
}


for (const n of SIM_LEVELS) {
  const def = loadLevel(n);
  let ticks = 0;
  const ms = time(RUNS, () => {
    const sim = createGame(def);
    const t0 = sim.tick;
    while (sim.status === 'running' && sim.time < SIM_SECONDS) sim.step();
    ticks = sim.tick - t0;
  });
  const rate = ticks / (ms / 1000);
  if (n === 1000) level1000Rate = rate;
  rows.push({ name: `sim step, level ${n}`, value: Math.round(rate), unit: 'ticks/s', note: `${ticks} ticks, ${(rate / 20).toFixed(1)}x real time` });
}

// snapshot, restore and hash on a mid-game level-1000 state
{
  const def = loadLevel(1000);
  const sim = createGame(def);
  while (sim.status === 'running' && sim.time < 30) sim.step();
  const reps = quick ? 20 : 100;
  let snap = snapshot(sim);
  const snapMs = time(RUNS, () => { for (let i = 0; i < reps; i++) snap = snapshot(sim); }) / reps;
  const restoreMs = time(RUNS, () => { for (let i = 0; i < reps; i++) restore(def, snap); }) / reps;
  const hashMs = time(RUNS, () => { for (let i = 0; i < reps; i++) stateHash(sim); }) / reps;
  rows.push({ name: 'snapshot, level 1000 at 30 s', value: round(snapMs), unit: 'ms' });
  rows.push({ name: 'restore, level 1000 at 30 s', value: round(restoreMs), unit: 'ms' });
  rows.push({ name: 'stateHash, level 1000 at 30 s', value: round(hashMs), unit: 'ms' });
}

for (const n of GEN_LEVELS) {
  const ms = time(RUNS, () => { generateLevel(n, { preview: true }); });
  rows.push({ name: `generateLevel preview, level ${n}`, value: round(ms), unit: 'ms' });
}

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}

const width = Math.max(...rows.map((r) => r.name.length));
console.log(`ENTROPY bench${quick ? ' (quick)' : ''}: ${SIM_SECONDS} s sim time, median of ${RUNS}`);
for (const r of rows) console.log(`${r.name.padEnd(width)}  ${String(r.value).padStart(10)} ${r.unit.padEnd(8)} ${r.note ?? ''}`);

if (jsonOut) {
  await Bun.write(jsonOut, `${JSON.stringify({ quick, simSeconds: SIM_SECONDS, runs: RUNS, rows }, null, 1)}\n`);
  console.log(`wrote ${jsonOut}`);
}

if (check) {
  const need = REAL_TIME_FACTOR * 20;
  if (!SIM_LEVELS.includes(1000)) {
    console.error('check: level 1000 not benchmarked');
    process.exitCode = 1;
  } else if (level1000Rate < need) {
    console.error(`CHECK FAILED: level 1000 runs at ${Math.round(level1000Rate)} ticks/s, need at least ${need}`);
    process.exitCode = 1;
  } else {
    console.log(`check ok: level 1000 at ${Math.round(level1000Rate)} ticks/s (need ${need})`);
  }
}
