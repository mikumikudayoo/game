/**
 * Update campaign pars from a complete set of successful qualification reports.
 *   bun run tools qualify --reports /path/to/downloaded/run
 * Accepts a directory (including GitHub's per-artifact subdirectories) or
 * one JSONL report. Preserve the tuned layout and intensity of every level.
 */
import { GEN_VERSION, MAIN_LEVELS, type ValidationData } from '@entropy/procgen';
import { readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function filesAt(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    const file = join(path, entry.name);
    return entry.isDirectory() ? filesAt(file) : entry.name.endsWith('.jsonl') ? [file] : [];
  });
}

const ix = process.argv.indexOf('--reports');
if (ix < 0 || !process.argv[ix + 1]) throw new Error('Supply --reports followed by a complete qualification report or its directory');
const pars = new Map<number, number>();
let casualWins = 0;
for (const file of filesAt(process.argv[ix + 1]!)) {
  for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    const row = JSON.parse(line);
    const n = row.n;
    if (!Number.isInteger(n) || n < 1 || n > MAIN_LEVELS || pars.has(n)) throw new Error(`Invalid or repeated level ${n} in ${file}`);
    if (!Array.isArray(row.problems) || row.problems.length || row.expert?.status !== 'won' || row.idle?.status !== 'lost' ||
        row.idle?.actions !== 0 || !['lost', 'won'].includes(row.casual?.status)) throw new Error(`Level ${n} has not passed qualification`);
    const par = row.expert.uptime;
    if (!Number.isFinite(par) || par <= 0 || par > 1) throw new Error(`Invalid measured par for level ${n}`);
    pars.set(n, par);
    if (row.casual.status === 'won') casualWins++;
  }
}
if (pars.size !== MAIN_LEVELS) throw new Error(`Received ${pars.size} of ${MAIN_LEVELS} levels`);
const path = join(import.meta.dir, '../../procgen/data/main.validation.json');
const data: ValidationData = JSON.parse(readFileSync(path, 'utf8'));
if (data.genVersion !== GEN_VERSION) throw new Error('Campaign generator version changed');
for (let n = 1; n <= MAIN_LEVELS; n++) {
  const row = data.levels[String(n)];
  if (!row) throw new Error(`Tuned layout for level ${n} is missing`);
  row.par = pars.get(n)!;
  row.ok = true;
}
data.checkedAt = new Date().toISOString();
writeFileSync(`${path}.${process.pid}.tmp`, `${JSON.stringify(data, null, 1)}\n`);
renameSync(`${path}.${process.pid}.tmp`, path);
console.log(`Recorded ${pars.size} expert wins and idle losses, ${casualWins} casual wins`);
