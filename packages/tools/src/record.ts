/**
 * Record the reference bot playing campaign levels in the real browser
 * client, at a phone-landscape viewport and normal speed.
 *
 *   bun run build
 *   bun packages/tools/src/record.ts [--levels 1,100,1000] [--hard] [--jobs 2] [--out recordings]
 *
 * Each level is played through the developer spectator mode (`?dev=1&cursor=1`):
 * the bot's actions are shown as a cursor that taps the component, opens its
 * menu and picks the action. Playwright records the page; ffmpeg turns the
 * recording into an H.264 MP4. Screenshots are taken automatically when
 * incidents first appear, when the number of open incidents peaks, when the
 * bot has a component menu open during that peak, after the board recovers,
 * and on the end screen.
 *
 * `--hard` adds a run of the last level with every compatible ranked
 * modifier that has an effect there (Hyperdrive rather than Overclock).
 *
 * Writes <out>/results.json and <out>/README.md with the outcome of every
 * run as the browser simulation reported it, next to a headless run of the
 * same level by the same bot for comparison.
 */
import { spawn } from 'node:child_process';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { checkModifiers, MODIFIERS } from '@entropy/engine';
import { MAIN, mechanicsAt, resolveScenario, runBot } from '@entropy/procgen';

const arg = (k: string): string | undefined => {
  const i = process.argv.indexOf(k);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const OUT = resolve(arg('--out') ?? 'recordings');
const JOBS = Math.max(1, Number(arg('--jobs') ?? 2));
const PORT = Number(arg('--port') ?? 4231);
const last = MAIN.count;
const levels = (arg('--levels') ?? `1,100,250,500,750,950,${last}`).split(',').map((s) => Number(s.trim())).filter((n) => n >= 1 && n <= last);
const VIEW = { width: 844, height: 390 };

/** Every ranked modifier that is compatible with the rest and does something at level n; the faster tempo wins. */
export function hardestMods(n: number): string[] {
  const mech = mechanicsAt(n);
  const ids = MODIFIERS.filter((m) => m.ranked && m.weight > 0 && (!m.requires || m.requires.some((r) => mech.includes(r)))).map((m) => m.id);
  const picked: string[] = [];
  for (const id of [...ids].sort((a, b) => (MODIFIERS.find((m) => m.id === b)!.weight - MODIFIERS.find((m) => m.id === a)!.weight))) {
    if (checkModifiers([...picked, id], mech).ok) picked.push(id);
  }
  return picked.sort();
}

interface Job {
  name: string;
  level: number;
  mods: string[];
}
interface Status {
  level: number | null; tick: number; time: number; status: string; score: number; reason: string;
  mods: string[]; open: number; actions: number; phase: string | null;
}
interface Result extends Job {
  status: string;
  reason: string;
  time: number;
  score: number;
  actions: number;
  peakOpen: number;
  video: string;
  screenshots: string[];
  headless: { status: string; reason: string; time: number; uptime: number; actions: number };
}

const jobs: Job[] = levels.map((n) => ({ name: `level-${String(n).padStart(4, '0')}`, level: n, mods: [] }));
if (process.argv.includes('--hard')) jobs.push({ name: `level-${String(last).padStart(4, '0')}-hard`, level: last, mods: hardestMods(last) });

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('exit', (c) => (c === 0 ? ok() : fail(new Error(`${cmd} exited ${c}: ${err.slice(-400)}`))));
  });
}

async function record(browser: any, base: string, job: Job): Promise<Result> {
  const dir = join(OUT, job.name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const ctx = await browser.newContext({
    viewport: VIEW, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    recordVideo: { dir, size: { width: VIEW.width * 2, height: VIEW.height * 2 } },
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(String(e)));
  page.on('console', (m: any) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${base}/?dev=1&cursor=1`);
  await page.waitForFunction(() => !!(window as any).__spectator, null, { timeout: 20000 });
  // the developer panel would cover the component panel's action buttons; the HUD shows the same numbers
  await page.addStyleTag({ content: '.spec-panel{display:none!important}' });
  await page.evaluate(([n, mods]: [number, string[]]) => (window as any).__spectator.setLevel(n, mods), [job.level, job.mods]);
  await page.waitForFunction(() => (window as any).__spectator.status().status === 'running', null, { timeout: 60000 });
  await page.evaluate(() => (window as any).__spectator.setSpeed(1));

  const shots: string[] = [];
  const shoot = async (tag: string): Promise<void> => {
    const f = `${job.name}-${tag}.png`;
    await page.screenshot({ path: join(dir, f) });
    if (!shots.includes(f)) shots.push(f);
  };
  // a component menu with buttons on screen, not only the sequence being in its menu phase
  const menuOpen = (): Promise<boolean> => page.evaluate(() => document.querySelectorAll('.radial button').length > 0);
  const st = (): Promise<Status> => page.evaluate(() => (window as any).__spectator.status());
  let s = await st();
  let peak = 0;
  let peakAt = -99;
  let menuShot = false;
  let firstShot = false;
  let recovered = false;
  const startMs = Date.now();
  const limitMs = ((resolveScenario(`main:${String(job.level).padStart(4, '0')}`)!.def.duration || 300) + 120) * 1000;
  while (s.status === 'running' && Date.now() - startMs < limitMs) {
    await page.waitForTimeout(200);
    s = await st();
    if (s.status !== 'running') break;
    if (!firstShot && s.open > 0) {
      firstShot = true;
      await page.waitForTimeout(600);
      await shoot('1-first-incident');
    }
    if (s.open > peak && s.open >= 2) {
      peak = s.open;
      peakAt = s.time;
      menuShot = false;
      recovered = false;
      await shoot('2-peak');
    }
    if (!menuShot && peak >= 2 && s.phase === 'menu' && s.time - peakAt < 20 && (await menuOpen())) {
      menuShot = true;
      await shoot('3-menu-during-peak');
    }
    if (!recovered && peak >= 2 && s.open <= Math.floor(peak / 2) && s.time - peakAt > 3) {
      recovered = true;
      await shoot('4-recovered');
    }
  }
  await page.waitForTimeout(2500);
  s = await st();
  await shoot('5-end');
  await page.waitForTimeout(1500);
  const video = page.video();
  await ctx.close();
  const raw = await video.path();
  const webm = join(dir, `${job.name}.webm`);
  await rename(raw, webm);
  const mp4 = join(dir, `${job.name}.mp4`);
  await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-pix_fmt', 'yuv420p', '-r', '30', '-movflags', '+faststart', mp4]);
  await rm(webm);
  if (errors.length) await writeFile(join(dir, 'console-errors.txt'), errors.join('\n'));

  const h = runBot(resolveScenario(`main:${String(job.level).padStart(4, '0')}`)!.def, { mods: job.mods });
  return {
    ...job, status: s.status, reason: s.reason, time: Math.round(s.time * 10) / 10, score: s.score, actions: s.actions, peakOpen: peak,
    video: `${job.name}/${job.name}.mp4`, screenshots: shots.map((f) => `${job.name}/${f}`),
    headless: { status: h.status, reason: h.reason, time: h.time, uptime: h.uptime, actions: h.actions },
  };
}

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });
  const server = spawn('bun', ['run', 'packages/client/scripts/preview.ts'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  const base = `http://localhost:${PORT}`;
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(base)).ok) break; } catch { /* not up yet */ }
    await Bun.sleep(200);
  }
  const browser = await chromium.launch();
  const results: Result[] = [];
  const queue = [...jobs];
  try {
    await Promise.all(Array.from({ length: Math.min(JOBS, queue.length) }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const t0 = Date.now();
        const r = await record(browser, base, job);
        results.push(r);
        console.log(`${r.name}: ${r.status} (${r.reason}) at ${r.time}s, ${r.actions} actions, peak ${r.peakOpen} open; headless ${r.headless.status}; ${Math.round((Date.now() - t0) / 1000)}s`);
      }
    }));
  } finally {
    await browser.close();
    server.kill();
  }
  results.sort((a, b) => a.name.localeCompare(b.name));
  await writeFile(join(OUT, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  const rows = results.map((r) => `| ${r.level} | ${r.mods.length ? r.mods.join(', ') : 'none'} | ${r.status} | ${r.reason} | ${r.time} | ${r.actions} | ${r.peakOpen} | ${r.headless.status} | [mp4](${r.video}) |`);
  await writeFile(join(OUT, 'README.md'), [
    '# Bot recordings',
    '',
    'Made with `bun packages/tools/src/record.ts`. The reference bot (expert preset) plays each level in the built browser client at 844×390, at normal speed. The cursor shows where it taps and which menu action it picks.',
    '',
    '"Result" is what the browser game reported. "Headless" is the same bot on the same level without the browser; the browser applies each action 0.4 s later so the cursor can be shown, so the two can differ.',
    '',
    '| Level | Modifiers | Result | Reason | Time (s) | Actions | Peak open incidents | Headless | Video |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n'));
}

if (import.meta.main) await main();
