/**
 * Browser end-to-end check of the production client.
 *
 *   bun run e2e [-- --no-build]
 *
 * Builds the client, serves packages/client/dist on a free port, then drives
 * Chromium through: title screen, campaign level 1, first incident, repair,
 * Modes (daily locked on a fresh save) and the manual. Prints PASS or FAIL
 * per step, saves a screenshot of each failure to a temp folder and exits
 * non-zero if any step failed. Playwright must already be installed; this
 * script never installs browsers.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import { chromium } from 'playwright';
import { checkSpectator } from './spectator-e2e.ts';

const root = join(import.meta.dir, '..', '..', '..');
const dist = join(root, 'packages', 'client', 'dist');

if (!process.argv.includes('--no-build')) {
  const build = Bun.spawn(['bun', 'run', 'build'], { cwd: root, stdout: 'inherit', stderr: 'inherit' });
  if ((await build.exited) !== 0) {
    console.error('FAIL build');
    process.exit(1);
  }
}

const types: Record<string, string> = { '.webmanifest': 'application/manifest+json', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.css': 'text/css', '.html': 'text/html' };
const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(req) {
    let path = normalize(decodeURIComponent(new URL(req.url).pathname));
    if (path.includes('..')) return new Response('bad path', { status: 400 });
    if (path.endsWith('/')) path += 'index.html';
    const f = Bun.file(join(dist, path));
    if (!(await f.exists())) return new Response(Bun.file(join(dist, 'index.html')), { headers: { 'content-type': 'text/html' } });
    const ext = path.slice(path.lastIndexOf('.'));
    return new Response(f, types[ext] ? { headers: { 'content-type': types[ext]! } } : undefined);
  },
});
const url = `http://127.0.0.1:${server.port}/`;

const shots = mkdtempSync(join(tmpdir(), 'entropy-e2e-'));
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await context.newPage();

const consoleErrors: string[] = [];
page.on('console', (m: { type(): string; text(): string }) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
page.on('pageerror', (e: Error) => consoleErrors.push(`pageerror: ${e.message}`));

let failed = 0;
async function step(name: string, fn: () => Promise<void>): Promise<boolean> {
  try {
    await fn();
    console.log(`PASS ${name}`);
    return true;
  } catch (e) {
    failed++;
    const file = join(shots, `${String(failed).padStart(2, '0')}-${name.replace(/[^A-Za-z0-9]+/g, '-')}.png`);
    await page.screenshot({ path: file }).catch(() => {});
    console.log(`FAIL ${name}: ${(e as Error).message.split('\n')[0]}\n     screenshot: ${file}`);
    return false;
  }
}

try {
  const loaded = await step('title screen loads without console errors', async () => {
    await page.goto(url);
    await page.waitForSelector('.title-screen', { timeout: 15000 });
    await page.waitForTimeout(500);
    if (consoleErrors.length) throw new Error(`console errors: ${consoleErrors.join(' / ')}`);
  });

  let playing = false;
  if (loaded) {
    playing = await step('open campaign and start level 1', async () => {
      await page.getByRole('button', { name: /Campaign/ }).first().click();
      await page.waitForSelector('.level-card', { timeout: 10000 });
      await page.locator('.level-card .btn.primary.play').click();
      await page.locator('.game-root .hud-title').waitFor({ timeout: 20000 });
      if (await page.locator('.banner').count()) throw new Error('Campaign opened a second start screen');
      await page.waitForSelector('canvas', { timeout: 5000 });
    });
  }

  let selected = false;
  if (playing) {
    const incident = await step('first incident appears in the feed', async () => {
      await page.waitForSelector('.feed li:not(.empty) button', { timeout: 120000 });
      const n = await page.locator('.feed .count').innerText();
      if (Number(n) < 1) throw new Error(`feed count is ${n}`);
    });
    if (incident) {
      selected = await step('select the faulty item from the feed and open the radial', async () => {
        await page.locator('.feed li.root button, .feed li:not(.empty) button').first().click();
        await page.waitForSelector('.radial button', { timeout: 10000 });
      });
    }
    if (selected) {
      await step('repair clears the incident', async () => {
        const before = await page.locator('.feed li:not(.empty)').count();
        const repair = page.locator('.radial button[aria-label="Repair"]');
        await repair.click({ timeout: 10000 });
        // a crew travels and works on the item; wait until the feed has fewer entries or is empty
        await page.waitForFunction(
          (b: number) => {
            const items = document.querySelectorAll('.feed li:not(.empty)').length;
            return items < b || document.querySelector('.feed li.empty') !== null;
          },
          before,
          { timeout: 180000 },
        );
      });
    }
  }

  await step('Modes shows the daily card as not open yet on a fresh save', async () => {
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForSelector('.title-screen', { timeout: 15000 });
    await page.getByRole('button', { name: /Modes/ }).first().click();
    await page.waitForSelector('.mode-card', { timeout: 10000 });
    const daily = page.locator('.mode-card', { hasText: 'Today' }).first();
    const label = await daily.locator('.btn.primary').innerText();
    if (!/Not open yet/.test(label)) throw new Error(`daily button reads "${label.trim()}"`);
  });

  await step('installed web assets load and a fresh level runs offline', async () => {
    await page.goto(url);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const manifest = await (await page.request.get(url + 'manifest.webmanifest')).json();
    if (!manifest.icons.some((icon: { sizes: string }) => icon.sizes === '512x512')) throw new Error('missing install icon');
    await context.setOffline(true);
    try {
      await page.reload();
      await page.getByRole('button', { name: /Campaign/ }).first().click();
      await page.locator('.level-card .btn.primary.play').click();
      await page.locator('.game-root .hud-title').waitFor();
      if (await page.locator('.banner').count()) throw new Error('Offline campaign opened a second start screen');
      await page.waitForSelector('.feed li:not(.empty) button', { timeout: 120000 });
      await page.locator('.feed li:not(.empty) button').first().click();
      await page.getByRole('menuitem', { name: 'Repair', exact: true }).click();
      await page.locator('.feed li.empty').waitFor({ timeout: 120000 });
    } finally {
      await context.setOffline(false);
    }
  });

  await step('ordinary campaign links respect progression', async () => {
    await page.goto(url + '#play=main%3A1000');
    await page.reload();
    await page.locator('.campaign .level-card').waitFor();
    if (await page.locator('.game-root').count()) throw new Error('Locked campaign link started a shift');
    await page.goto(url + '#play=main%3A0001');
    await page.reload();
    await page.locator('.game-root').waitFor();
  });

  await step('manual opens', async () => {
    await page.goto(url);
    await page.waitForSelector('.title-screen', { timeout: 15000 });
    await page.getByRole('button', { name: /Reference manual/ }).click();
    await page.waitForTimeout(500);
    const text = await page.locator('body').innerText();
    if (!/manual/i.test(text)) throw new Error('manual text not found');
  });
  await step('spectator controls, validated playback and isolated progression', () => checkSpectator(page, url));
} finally {
  await browser.close();
  server.stop(true);
}

if (failed) {
  console.log(`${failed} step(s) failed; screenshots in ${shots}`);
  process.exit(1);
}
console.log('all steps passed');
