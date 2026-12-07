/**
 * Rasterise the SVG app icon to the PNG sizes the web manifest, iOS and
 * Android need. Uses the pre-installed Chromium through Playwright.
 *   bun run packages/tools/src/icons.ts
 */
import { chromium } from 'playwright';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';

const root = join(import.meta.dir, '..', '..', '..');
const svg = await Bun.file(join(root, 'packages/client/public/icons/icon.svg')).text();
const outDir = join(root, 'packages/client/public/icons');

const targets: { file: string; size: number; pad: number }[] = [
  { file: join(outDir, 'icon-192.png'), size: 192, pad: 0 },
  { file: join(outDir, 'icon-512.png'), size: 512, pad: 0 },
  // maskable: keep the artwork inside the 80% safe zone
  { file: join(outDir, 'icon-maskable-512.png'), size: 512, pad: 0.1 },
];
const extra = process.argv[2];
if (extra) {
  // optional Android launcher icons: bun run icons.ts <android res dir>
  for (const [d, s] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]] as const) {
    await mkdir(join(extra, `mipmap-${d}`), { recursive: true });
    targets.push({ file: join(extra, `mipmap-${d}`, 'ic_launcher.png'), size: s, pad: 0 });
    targets.push({ file: join(extra, `mipmap-${d}`, 'ic_launcher_round.png'), size: s, pad: 0 });
    targets.push({ file: join(extra, `mipmap-${d}`, 'ic_launcher_foreground.png'), size: Math.round(s * 2.25), pad: 0.2 });
  }
}

const browser = await chromium.launch();
const page = await browser.newPage();
for (const t of targets) {
  const inner = Math.round(t.size * (1 - t.pad * 2));
  await page.setViewportSize({ width: t.size, height: t.size });
  await page.setContent(`<html><body style="margin:0;background:#05070f;display:grid;place-items:center;width:${t.size}px;height:${t.size}px">${svg.replace('<svg ', `<svg width="${inner}" height="${inner}" `)}</body></html>`);
  await page.screenshot({ path: t.file, omitBackground: false });
  console.log(`wrote ${t.file}`);
}
await browser.close();
