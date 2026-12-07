/**
 * Development server with hot reload, using Bun's HTML bundler.
 *   bun run dev            -> http://localhost:5173
 */
import index from '../index.html';
import { join } from 'node:path';

const pub = join(import.meta.dir, '..', 'public');
const port = Number(process.env.PORT ?? 5173);

const server = Bun.serve({
  port,
  hostname: process.env.HOST ?? '0.0.0.0',
  development: { hmr: true, console: true },
  routes: { '/': index },
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path.includes('..')) return new Response('bad path', { status: 400 });
    const f = Bun.file(join(pub, path));
    if (await f.exists()) return new Response(f);
    return new Response('not found', { status: 404 });
  },
});
console.log(`ENTROPY dev server on http://localhost:${server.port}`);
