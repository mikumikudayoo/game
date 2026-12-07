/**
 * Serve the production build (packages/client/dist) for testing:
 *   bun run build && bun run preview   -> http://localhost:4173
 */
import { join, normalize } from 'node:path';

const dist = join(import.meta.dir, '..', 'dist');
const port = Number(process.env.PORT ?? 4173);
const types: Record<string, string> = { '.webmanifest': 'application/manifest+json', '.js': 'text/javascript', '.svg': 'image/svg+xml' };

const server = Bun.serve({
  port,
  hostname: process.env.HOST ?? '0.0.0.0',
  async fetch(req) {
    let path = normalize(decodeURIComponent(new URL(req.url).pathname));
    if (path.includes('..')) return new Response('bad path', { status: 400 });
    if (path.endsWith('/')) path += 'index.html';
    const f = Bun.file(join(dist, path));
    if (!(await f.exists())) return new Response(Bun.file(join(dist, 'index.html')), { headers: { 'content-type': 'text/html' } });
    const ext = path.slice(path.lastIndexOf('.'));
    const headers: Record<string, string> = {};
    if (types[ext]) headers['content-type'] = types[ext]!;
    if (path.endsWith('sw.js')) headers['cache-control'] = 'no-cache';
    return new Response(f, { headers });
  },
});
console.log(`ENTROPY preview on http://localhost:${server.port}`);
