/** Install an edited pack through the production file picker and play it again offline. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { exportPack, loadLevel } from '@entropy/procgen';

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
try {
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const base = process.env.ENTROPY_URL ?? 'http://127.0.0.1:4173';
  const gallery = async () => {
    await page.getByRole('button', { name: /^Modes/ }).tap();
    await page.getByRole('button', { name: 'Community packs' }).tap();
  };
  await page.goto(base);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await gallery();
  const picker = page.getByLabel('Choose a community level pack');
  const scenario = loadLevel(1);
  scenario.title = 'Night exchange';
  const meta = { id: 'test-shift', version: 1, name: 'Night shift', author: 'Test', description: '' };
  const file = (text: string) => ({ name: 'night.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await picker.setInputFiles(file(exportPack(meta, [scenario])));
  await page.getByRole('button', { name: scenario.title }).waitFor();
  await picker.setInputFiles(file('{"format":1,"id":"bad-pack","levels":[{"nodes":[null]}]}'));
  await page.getByRole('status').filter({ hasText: 'invalid value' }).waitFor();
  await context.setOffline(true);
  await page.reload();
  await gallery();
  await page.getByRole('button', { name: scenario.title }).tap();
  await page.getByRole('button', { name: /Start shift/ }).tap();
  await page.getByRole('button', { name: /^Incidents/ }).tap();
  await page.locator('.feed li.root button').first().tap();
  await page.getByRole('menuitem', { name: 'Repair', exact: true }).tap();
  await page.locator('.feed li.empty').waitFor({ timeout: 60000 });
  assert.deepEqual(errors, []);
  console.log('PASS real file import, invalid pack rejection, saved pack after offline reload and live repair');
} finally {
  await browser.close();
}
