/** Check the browser's installation verdict in a regular temporary Chromium profile. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';

const profile = await mkdtemp(join(tmpdir(), 'entropy-install-'));
const context = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
});
try {
  const page = await context.newPage();
  const url = process.env.ENTROPY_URL ?? 'http://127.0.0.1:4173/';
  await page.goto(url);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const cdp = await context.newCDPSession(page);
  const manifest = await cdp.send('Page.getAppManifest');
  assert.deepEqual(manifest.errors, []);
  const verdict = await cdp.send('Page.getInstallabilityErrors');
  assert.deepEqual(verdict.installabilityErrors, []);
  const metadata = JSON.parse(manifest.data!);
  assert.equal(metadata.short_name, 'ENTROPY');
  assert.equal(metadata.orientation, 'landscape');
  for (const {src, sizes} of metadata.icons) {
    if (sizes === 'any') continue;
    const actual = await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return `${image.naturalWidth}x${image.naturalHeight}`;
    }, new URL(src, manifest.url).href);
    assert.equal(actual, sizes);
  }
  console.log('PASS Chromium installability, manifest, active worker and exact icon dimensions');
} finally {
  await context.close();
  await rm(profile, {recursive: true, force: true});
}
