/**
 * Developer CLI dispatcher.
 *
 *   bun run tools help
 *   bun run tools <command> [args]
 *
 * Most commands forward to a script in this folder with inherited stdio and
 * exit with its code. `campaign` is implemented here: it checks a range of
 * campaign levels (structure, quiet run, introduction order, reference bot)
 * across worker processes.
 */
import { CASUAL, checkIntroOrder, loadLevel, MAIN_LEVELS, runBot, validateQuiet } from '@entropy/procgen';
import { join } from 'node:path';
import { createWriteStream } from 'node:fs';
import { finished } from 'node:stream/promises';

const here = import.meta.dir;

const FORWARD: Record<string, { script: string; sub?: string; help: string }> = {
  generate: { script: 'levels.ts', sub: 'generate', help: 'print a level as JSON, or write a range to a folder (--out dir)' },
  edit: { script: 'levels.ts', sub: 'edit', help: 'edit JSON fields and validate before saving (--set /path value --out file)' },
  preview: { script: 'levels.ts', sub: 'preview', help: 'draw a level map as an SVG' },
  validate: { script: 'levels.ts', sub: 'validate', help: 'check a level or pack JSON file' },
  bot: { script: 'levels.ts', sub: 'bot', help: 'run the reference controller on one level or file' },
  export: { script: 'levels.ts', sub: 'export', help: 'write a range of levels as a pack' },
  import: { script: 'levels.ts', sub: 'import', help: 'validate a community pack' },
  modes: { script: 'levels.ts', sub: 'modes', help: 'run the reference controller on upcoming daily and weekly shifts' },
  tune: { script: 'tune.ts', help: 'search a variant per generated level and record par (slow)' },
  'tune-modes': { script: 'tune-modes.ts', help: 'tune the daily, weekly and endless modes' },
  qualify: { script: 'qualify.ts', help: 'record measured campaign pars from all passing --report JSONL files' },
  lessons: { script: 'lessons.ts', help: 'run the lessons script' },
};

const HELP = `Usage: bun run tools <command> [args]

${Object.entries(FORWARD).map(([k, v]) => `  ${k.padEnd(11)} ${v.help}`).join('\n')}
  campaign    check levels --from N --to M --jobs J: structure, quiet run, introduction order, reference bot
  help        show this list

Details for forwarded commands are in the header of levels.ts, tune.ts, tune-modes.ts and lessons.ts.`;

const [cmd, ...rest] = process.argv.slice(2);

function opt(name: string, d: number): number {
  const k = rest.indexOf(`--${name}`);
  return k >= 0 ? Number(rest[k + 1]) : d;
}

interface CampaignCheck {
  n: number;
  problems: string[];
  expert?: ReturnType<typeof runBot>;
  casual?: ReturnType<typeof runBot>;
  idle?: ReturnType<typeof runBot>;
}

function checkLevel(n: number): CampaignCheck {
  const result: CampaignCheck = { n, problems: [] };
  try {
    const def = loadLevel(n);
    const q = validateQuiet(def);
    for (const e of q.errors) result.problems.push(`validate: ${e}`);
    for (const i of checkIntroOrder(def, n)) result.problems.push(`order: ${i.what} needs ${i.needs}`);
    result.expert = runBot(def);
    result.casual = runBot(def, CASUAL);
    result.idle = runBot(def, { apm: 0 });
    if (result.expert.status !== 'won') result.problems.push(`expert ${result.expert.status}: ${result.expert.reason}`);
    if (result.idle.status !== 'lost') result.problems.push(`idle ${result.idle.status}`);
  } catch (e) {
    result.problems.push(`error: ${(e as Error).message}`);
  }
  return result;
}

async function campaign(): Promise<number> {
  const from = opt('from', 1), to = opt('to', MAIN_LEVELS);
  const listAt = rest.indexOf('--levels');
  const levels = listAt >= 0 ? [...new Set((rest[listAt + 1] ?? '').split(',').map(Number))] :
    Array.from({ length: to - from + 1 }, (_, k) => from + k);
  if (!levels.length || levels.some(n => !Number.isSafeInteger(n) || n < 1)) throw new Error('Expected a nonempty range of positive level numbers');
  if (rest.includes('--worker')) {
    for (const n of levels) console.log(JSON.stringify(checkLevel(n)));
    return 0;
  }
  const jobs = opt('jobs', 4);
  if (!Number.isSafeInteger(jobs) || jobs < 1 || jobs > 64) throw new Error('Expected 1–64 workers');
  const reportAt = rest.indexOf('--report');
  const report = reportAt >= 0 ? createWriteStream(rest[reportAt + 1]!) : null;
  const t0 = performance.now();
  const failures: CampaignCheck[] = [];
  const batchSize = Math.min(4, Math.ceil(levels.length / jobs));
  let next = 0, done = 0, casualWins = 0;
  const worker = async () => {
    while (next < levels.length) {
      const batch = levels.slice(next, next + batchSize);
      next += batch.length;
      const proc = Bun.spawn([process.execPath, import.meta.path, 'campaign', '--worker', '--levels', batch.join(',')], { stdout: 'pipe', stderr: 'inherit' });
      const output = await new Response(proc.stdout).text();
      if (await proc.exited !== 0) throw new Error(`Validation worker failed on levels ${batch.join(',')}`);
      const rows = output.trim().split('\n').map(line => JSON.parse(line) as CampaignCheck);
      if (rows.length !== batch.length || rows.some((row, k) => row.n !== batch[k])) throw new Error(`Incomplete results for levels ${batch.join(',')}`);
      for (const r of rows) {
        done++;
        if (r.casual?.status === 'won') casualWins++;
        report?.write(`${JSON.stringify(r)}\n`);
        if (r.problems.length) {
          failures.push(r);
          console.log(`FAIL L${r.n}: ${r.problems.join(' | ')}`);
        }
        if (done % 25 === 0) console.log(`[${done}/${levels.length}] ${Math.round((performance.now() - t0) / 1000)}s`);
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(jobs, levels.length) }, worker));
  } finally {
    if (report) { report.end(); await finished(report); }
  }
  const secs = Math.round((performance.now() - t0) / 1000);
  console.log(`checked ${done} level(s) in ${secs}s: ${done - failures.length} ok, ${failures.length} failed, ${casualWins} casual wins`);
  return failures.length ? 1 : 0;
}

if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log(HELP);
} else if (cmd === 'campaign') {
  process.exitCode = await campaign();
} else if (FORWARD[cmd]) {
  const f = FORWARD[cmd]!;
  const proc = Bun.spawn(['bun', join(here, f.script), ...(f.sub ? [f.sub] : []), ...rest], { stdio: ['inherit', 'inherit', 'inherit'] });
  process.exitCode = await proc.exited;
} else {
  console.error(`Unknown command "${cmd}".\n\n${HELP}`);
  process.exitCode = 2;
}
