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
import { checkIntroOrder, loadLevel, MAIN_LEVELS, runBot, validateQuiet } from '@entropy/procgen';
import { join } from 'node:path';

const here = import.meta.dir;

const FORWARD: Record<string, { script: string; sub?: string; help: string }> = {
  generate: { script: 'levels.ts', sub: 'generate', help: 'print a level as JSON, or write a range to a folder (--out dir)' },
  preview: { script: 'levels.ts', sub: 'preview', help: 'draw a level map as an SVG' },
  validate: { script: 'levels.ts', sub: 'validate', help: 'check a level or pack JSON file' },
  bot: { script: 'levels.ts', sub: 'bot', help: 'run the reference controller on one level or file' },
  export: { script: 'levels.ts', sub: 'export', help: 'write a range of levels as a pack' },
  import: { script: 'levels.ts', sub: 'import', help: 'validate a community pack' },
  modes: { script: 'levels.ts', sub: 'modes', help: 'run the reference controller on upcoming daily and weekly shifts' },
  tune: { script: 'tune.ts', help: 'search a variant per generated level and record par (slow)' },
  'tune-modes': { script: 'tune-modes.ts', help: 'tune the daily, weekly and endless modes' },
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

interface Failure {
  n: number;
  problems: string[];
}

function checkLevel(n: number): Failure {
  const problems: string[] = [];
  try {
    const def = loadLevel(n);
    const q = validateQuiet(def);
    for (const e of q.errors) problems.push(`validate: ${e}`);
    for (const i of checkIntroOrder(def, n)) problems.push(`order: ${JSON.stringify(i)}`);
    const bot = runBot(def);
    if (bot.status !== 'won') problems.push(`bot: expert ${bot.status} (${bot.reason})`);
  } catch (e) {
    problems.push(`error: ${(e as Error).message}`);
  }
  return { n, problems };
}

async function campaign(): Promise<number> {
  const from = opt('from', 1);
  const to = opt('to', MAIN_LEVELS);
  if (rest.includes('--worker')) {
    for (let n = from; n <= to; n++) process.stdout.write(`${JSON.stringify(checkLevel(n))}\n`);
    return 0;
  }
  const jobs = Math.max(1, opt('jobs', 4));
  const todo: number[] = [];
  for (let n = from; n <= to; n++) todo.push(n);
  // interleave so every job gets a mix of small and large levels
  const chunks: number[][] = Array.from({ length: jobs }, () => []);
  todo.forEach((n, k) => chunks[k % jobs]!.push(n));
  const t0 = performance.now();
  const failures: Failure[] = [];
  await Promise.all(
    chunks.filter((c) => c.length).map(async (list) => {
      for (const n of list) {
        const proc = Bun.spawn(['bun', import.meta.path, 'campaign', '--worker', '--from', String(n), '--to', String(n)], { stdout: 'pipe', stderr: 'inherit' });
        const out = await new Response(proc.stdout).text();
        await proc.exited;
        for (const line of out.split('\n')) {
          if (!line.trim()) continue;
          const f = JSON.parse(line) as Failure;
          if (f.problems.length) {
            failures.push(f);
            console.log(`FAIL L${f.n}: ${f.problems.join(' | ')}`);
          }
        }
      }
    }),
  );
  failures.sort((a, b) => a.n - b.n);
  const secs = Math.round((performance.now() - t0) / 1000);
  console.log(`checked ${todo.length} level(s) (${from}-${to}) in ${secs}s: ${todo.length - failures.length} ok, ${failures.length} failed`);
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
