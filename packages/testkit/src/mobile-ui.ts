/** Touch UI, rewards and replay regression. Serve a production build via bun run preview first. */
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { defaultSave } from '@entropy/protocol';
import { SHARDS_PER_STAR } from '@entropy/content';
import { createGame, recordReplay } from '@entropy/engine';
import { loadLevel } from '@entropy/procgen';

const base = process.env.ENTROPY_URL ?? 'http://127.0.0.1:4173';
const out = process.env.ENTROPY_SCREENSHOTS ?? join(tmpdir(), 'entropy-mobile-ui');
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
const page = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
const errors: string[] = [];
page.on('pageerror', (e: Error) => errors.push(e.message));
const screenshot = (name: string) => page.screenshot({ path: join(out, name + '.png') });
const button = (name: string | RegExp) => page.getByRole('button', { name }).first();

async function begin() {
  await button(/^Campaign/).tap();
  await button(/^Level 1,/).tap();
  await page.locator('.level-card .play').tap();
  await page.locator('.game-root .hud-title').waitFor();
  assert.equal(await page.locator('.banner').count(), 0, 'a campaign shift must start with one tap');
  // Wait for the clock to advance unaided. Pause both runs during the healthy
  // opening, before the scripted first fault or any camera interaction.
  await page.waitForFunction(() => /^0:5[1-4] left$/.test(document.querySelector('.clock')?.textContent ?? ''));
  await button('Pause').tap();
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const pixels = await page.locator('#board').evaluate((element: Element) => {
    const board = element as HTMLCanvasElement;
    // Interior of Central Exchange in First Call at the fixed 844 × 390 test
    // viewport. This crop excludes clocks, flowing signals and text labels.
    const bytes = board.getContext('2d')!.getImageData(395, 203, 16, 15).data;
    return Array.from(bytes);
  });
  await button('Normal speed').tap();
  return pixels;
}

async function saved() {
  return page.evaluate(() => {
    const {progress, stats, capsules, replays} = JSON.parse(localStorage.getItem('entropy.save')!);
    return { progress, stats, capsules, replayCount: replays.length };
  });
}

async function repair() {
  const fault = page.locator('.feed li.root button').first();
  await fault.waitFor({timeout: 60000});
  await fault.tap();
  const fix = page.getByRole('menuitem', { name: 'Repair', exact: true });
  await fix.tap();
  await page.locator('.feed li.empty').waitFor({timeout: 60000});
}

try {
  // An existing wallet nearing its next unlock exercises migration and spending. The
  // campaign itself starts empty; both repairs and the score come from playing the shift.
  const profile = defaultSave();
  profile.capsules.shards = 25;
  profile.settings.reducedMotion = true;
  const shift = loadLevel(1);
  const sim = createGame(shift, [], {}, 2);
  sim.run(160);
  const clip = recordReplay(sim, []);
  profile.replays.push({ id: 'partial-demo', scenarioId: shift.id, title: 'Shared grid excerpt',
    date: Date.now(), score: 0, status: clip.status, data: clip });
  await page.addInitScript((data: ReturnType<typeof defaultSave>) => {
    if (!localStorage.getItem('entropy.save')) localStorage.setItem('entropy.save', JSON.stringify(data));
  }, profile);
  await page.goto(base);
  await page.locator('.title-screen').waitFor();
  assert.ok((await button(/^Settings/).boundingBox())!.y < 390, 'Settings below the screen');
  await screenshot('title-landscape');
  const plain = await begin();
  await button('Goals').tap();
  await button(/About objective/).tap();
  await page.locator('.help-pop').waitFor();
  assert.match(await page.locator('.help-pop').innerText(), /shift/i);
  await button('Goals').tap();
  await button(/^Incidents/).tap();
  await repair();
  const about = page.locator('.inspector .help-toggle');
  await about.tap();
  await page.locator('.hp-section').first().waitFor();
  await screenshot('component-help');
  await about.tap();
  await page.getByRole('button', { name: 'Close inspector' }).tap();
  await button('Double speed').tap();
  await repair();
  await page.getByRole('dialog', { name: 'SHIFT SURVIVED' }).waitFor({timeout: 65000});
  await screenshot('shift-result');
  const progress = await saved();
  assert.equal(progress.stats.played, 1);
  const earnedStars = progress.progress['main:0001'].stars;
  assert.ok(earnedStars > 0);
  assert.equal(progress.capsules.shards, profile.capsules.shards + earnedStars * SHARDS_PER_STAR);
  await button('Watch replay').tap();
  await button('Menu').tap();
  await button('Leave level').tap();
  await page.getByRole('dialog', { name: 'SHIFT SURVIVED' }).waitFor();
  assert.deepEqual(await saved(), progress, 'watching a replay must preserve progression');
  await page.reload();
  await button(/^Locker/).tap();
  await page.locator('.achievements summary').tap();
  assert.match(await page.locator('.achievements .earned').first().innerText(), /First responder/);
  const chassis = page.locator('.locker-row .item').filter({hasText:'Brushed metal'});
  await chassis.getByRole('button', { name: /Make/ }).tap();
  await chassis.getByRole('button', { name: 'Equip' }).tap();
  await page.reload();
  const equipped = await saved();
  assert.equal(equipped.capsules.equipped.chassis, 'chassis-brushed');
  assert.equal(equipped.capsules.shards, progress.capsules.shards - 25);
  const brushed = await begin();
  assert.notDeepEqual(brushed, plain, 'a new finish must change the board pixels');
  await button('Pause').tap();
  await screenshot('equipped-board');
  await page.reload();
  await button(/^Replays/).tap();
  await page.locator('.replay').filter({hasText: 'Shared grid excerpt'}).getByRole('button', {name:'Watch',exact:true}).tap();
  await page.waitForFunction(() => document.querySelector('.clock')?.textContent?.includes('Replay'));
  await button('Pause').tap();
  const clock = await page.locator('.clock').innerText();
  await page.waitForTimeout(1150);
  assert.equal(await page.locator('.clock').innerText(), clock);
  await button('Double speed').tap();
  await page.getByRole('dialog', {name:'End of replay'}).waitFor({timeout:20000});
  assert.match(await page.getByRole('dialog', {name:'End of replay'}).innerText(), /Replay verified/);
  assert.deepEqual(await saved(), equipped);
  assert.deepEqual(errors, []);
  console.log('PASS touch repairs, goals, help, earned rewards, unchanged replay progress, equipped board pixels and hash-verified two-player replay playback');
  console.log('Screenshots:', out);
} catch (error) {
  await screenshot('failed');
  throw error;
} finally {
  await browser.close();
}
