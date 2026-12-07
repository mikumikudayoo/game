/** Record finished campaign shifts from the production web client. See docs/SPECTATOR.md. */
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import type { SpectatorOptions } from '../../client/src/spectator.ts';
import { loadLevel } from '@entropy/procgen';
import { captureVideo } from './capture-video.ts';
import { verifyReplay } from '@entropy/engine';

function arg(key: string, fallback: string): string {
  const index = process.argv.indexOf(key);
  return index < 0 ? fallback : process.argv[index + 1] ?? fallback;
}
const dist = resolve(arg('--dist', 'packages/client/dist'));
const output = resolve(arg('--out', 'recordings'));
const requested = arg('--levels', '1,100,250,500,750,950,1000,1000-extreme').split(',');
const jobs = Number(arg('--jobs', '1'));
if (!Number.isInteger(jobs) || jobs < 1 || jobs > 8) throw new Error('Choose 1–8 recording jobs.');
const extremeMods = ['budget', 'bureaucracy', 'domino', 'entropy', 'obsolete', 'rushhour'];
const cases = requested.map(id => {
  const level = id === '1000-extreme' ? 1000 : Number(id);
  if (!Number.isInteger(level) || level < 1) throw new Error(`Invalid recording name: ${id}`);
  const options: SpectatorOptions = { level, controller: 'expert', speed: 1, mods: id === '1000-extreme' ? extremeMods : [] };
  return { id, options };
});
if (new Set(requested).size !== requested.length) throw new Error('Duplicate recording names.');
if (!(await Bun.file(join(dist, 'index.html')).exists())) throw new Error('Build the client with bun run build first.');
await mkdir(output, { recursive: true });
const types: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.webmanifest': 'application/manifest+json' };
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
  let route = new URL(req.url).pathname;
  if (route === '/') route = '/index.html';
  const path = resolve(dist, '.' + route);
  if (!path.startsWith(dist + sep)) return new Response(null, { status: 404 });
  const file = Bun.file(path);
  return await file.exists() ? new Response(file, { headers: { 'content-type': types[extname(path)] ?? file.type } }) : new Response(null, { status: 404 });
} });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
const viewport = { width: 844, height: 390 };
const errors: string[] = [];

async function record({ id, options }: typeof cases[number]): Promise<void> {
  const prefix = join(output, 'level-' + id);
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: true });
  let video: Awaited<ReturnType<typeof captureVideo>> | undefined;
  try {
    const page = await context.newPage();
    const failures: string[] = [];
    page.on('pageerror', err => failures.push(err.message));
    page.on('websocket', () => failures.push('Spectator opened a multiplayer connection.'));
    await page.goto(`http://127.0.0.1:${server.port}/?dev=1&nosw`);
    await page.waitForFunction(() => !!window.__spectator);
    await page.evaluate(async config => {
      await window.__spectator!.start(config);
      window.__spectator!.pause();
    }, options);
    const path = prefix + '.mp4';
    video = await captureVideo(page, path, viewport);
    await page.evaluate(() => window.__spectator!.resume());
    const initial = await page.evaluate(() => window.__spectator!.state());
    console.log(`Level ${id}: recording ${initial.duration}s shift at 1×`);
    const limit = Date.now() + (initial.duration * 2 + 90) * 1000;
    let scene = false;
    let action = false;
    let previousIncidents = 0;
    let recovery = false;
    let incidentShotAt = 0;
    while (Date.now() < limit) {
      if (failures.length) throw new Error(failures.join('\n'));
      const observation = await page.evaluate(() => ({
        s: window.__spectator!.state(),
        menu: !!document.querySelector('.radial button') && !document.querySelector<HTMLElement>('.spectator-pointer')?.hidden,
      }));
      if (!scene && observation.s.time >= 2 && (!observation.menu || observation.s.time > 10)) {
        await page.screenshot({ path: prefix + '-map.png' });
        scene = true;
      }
      if (!action && observation.menu) {
        await page.screenshot({ path: prefix + '-action.png' });
        action = true;
      }
      if (observation.s.incidents > Math.max(0, incidentShotAt * 1.6)) {
        await page.screenshot({ path: prefix + '-incident.png' });
        incidentShotAt = observation.s.incidents;
      }
      if (!recovery && observation.s.actions && observation.s.incidents < previousIncidents) {
        await page.screenshot({ path: prefix + '-recovery.png' });
        recovery = true;
      }
      previousIncidents = observation.s.incidents;
      if (observation.s.phase === 'finished') break;
      await page.waitForTimeout(120);
    }
    const { state, replay, save } = await page.evaluate(() => ({
      state: window.__spectator!.state(), replay: window.__spectator!.replay(), save: localStorage.length,
    }));
    if (!replay || !state.result?.matchesReference || state.phase !== 'finished') throw new Error('Recording did not finish with the reference hash.');
    if (state.actions && !action) throw new Error('Missing component action screenshot.');
    if (save) throw new Error('Spectator wrote to player storage.');
    const verified = verifyReplay(loadLevel(options.level), replay);
    if (!verified.ok || verified.sim.status !== state.result.status) throw new Error('The command log failed independent replay verification. Rebuild the client with the current source.');
    await page.screenshot({ path: prefix + '-result.png' });
    const timing = await video.finish(state.time);
    const bytes = (await stat(path)).size;
    if (!bytes) throw new Error('Video file is empty.');
    await writeFile(prefix + '.replay.json', JSON.stringify(replay));
    await writeFile(prefix + '.json', JSON.stringify({ ...state, viewport, playbackSpeed: options.speed, timing, bytes }, null, 2));
    console.log(`Level ${id}: ${state.result.status}, ${state.actions} actions, hash ${verified.hash}, ${bytes} bytes`);
  } finally {
    video?.abort();
    await context.close();
  }
}
async function worker(): Promise<void> {
  for (let item = cases.shift(); item; item = cases.shift()) {
    try { await record(item); } catch (e) { errors.push(`Level ${item.id}: ${(e as Error).message}`); }
  }
}
try { await Promise.all(Array.from({ length: jobs }, worker)); }
finally { await browser.close(); server.stop(true); }
if (errors.length) throw new Error(errors.join('\n'));
