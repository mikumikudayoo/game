/**
 * Production web build: bundles index.html (script + CSS) into
 * packages/client/dist, copies public/ (manifest, icons), and writes a
 * service worker that precaches exactly the files this build produced.
 */
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const root = join(import.meta.dir, '..');
const out = join(root, 'dist');
const version = (await Bun.file(join(root, '..', '..', 'package.json')).json()).version as string;

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const res = await Bun.build({
  entrypoints: [join(root, 'index.html'), join(root, 'src/pack-worker.ts')],
  outdir: out,
  root,
  minify: true,
  sourcemap: 'linked',
  target: 'browser',
  naming: { entry: '[name].[ext]', chunk: 'assets/[name]-[hash].[ext]', asset: 'assets/[name]-[hash].[ext]' },
  define: { 'process.env.NODE_ENV': '"production"', __BUILD_VERSION__: JSON.stringify(version) },
});
if (!res.success) {
  for (const l of res.logs) console.error(l);
  process.exit(1);
}

await cp(join(root, 'public'), out, { recursive: true });

// files in public/ are copied as-is; link them from the built page
const htmlPath = join(out, 'index.html');
const html = (await Bun.file(htmlPath).text()).replace(
  '</head>',
  '<link rel="manifest" href="./manifest.webmanifest"><link rel="icon" href="./icons/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="./icons/icon-192.png"></head>',
);
await writeFile(htmlPath, html);

async function walk(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const e of await readdir(dir)) {
    const p = join(dir, e);
    if ((await stat(p)).isDirectory()) files.push(...(await walk(p)));
    else files.push(p);
  }
  return files;
}
const files = (await walk(out)).map((f) => relative(out, f).split('\\').join('/')).filter((f) => !f.endsWith('.map') && f !== 'sw.js');
files.sort();
const template = await Bun.file(join(root, 'scripts', 'sw.template.js')).text();
const digest = createHash('sha256').update(template);
for (const file of files) digest.update(file).update(await Bun.file(join(out, file)).bytes());
const stamp = `${version}-${digest.digest('hex').slice(0, 16)}`;
const sw = template
  .replace('__CACHE__', `entropy-${stamp}`)
  .replace('__FILES__', JSON.stringify(['./', ...files.map((f) => `./${f}`)]));
await writeFile(join(out, 'sw.js'), sw);

let total = 0;
for (const f of files) total += (await stat(join(out, f))).size;
console.log(`built ${files.length} files, ${(total / 1024).toFixed(0)} KiB, cache entropy-${stamp}`);
for (const f of files) console.log(`  ${f}`);
