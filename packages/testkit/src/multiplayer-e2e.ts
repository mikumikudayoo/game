/** Real production clients, separate browser storage, an authoritative room and a dropped transport. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import type { ClientMsg, ServerMsg } from '@entropy/protocol';
import { startServer } from '@entropy/server/main.ts';

const dist = join(import.meta.dir, '../../client/dist');
if (!(await Bun.file(join(dist, 'index.html')).exists())) throw new Error('Run bun run build first.');
const web = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    return new Response(Bun.file(join(dist, path === '/' ? 'index.html' : path)));
  },
});
const game = startServer({ port: 0, dbPath: ':memory:', debugHashes: true });
let browser: Browser | undefined;
const errors: string[] = [];

async function openClient(name: string, mobile = false) {
  const ctx = await browser!.newContext({
    viewport: mobile ? { width: 844, height: 390 } : { width: 1120, height: 700 },
    hasTouch: mobile,
    reducedMotion: 'reduce',
  });
  const page = await ctx.newPage();
  const sent: ClientMsg[] = [];
  const received: ServerMsg[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('websocket', ws => {
    ws.on('framesent', frame => sent.push(JSON.parse(String(frame.payload)) as ClientMsg));
    ws.on('framereceived', frame => {
      const msg = JSON.parse(String(frame.payload)) as ServerMsg;
      // A resume token belongs to its connection. The test only needs game traffic.
      if (msg.t !== 'welcome') received.push(msg);
    });
  });
  await page.goto(web.url.href);
  await page.getByRole('button', { name: /^Settings/ }).click();
  await page.getByLabel('Server address').fill(game.url);
  await page.getByLabel('Operator name').fill(name);
  await page.getByRole('button', { name: /Back/ }).click();
  await page.getByRole('button', { name: /^Multiplayer/ }).click();
  return { page, sent, received };
}

async function waitUntil(label: string, check: () => boolean, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out: ' + label);
    await Bun.sleep(50);
  }
}

async function openRepair(page: Page) {
  const first = page.locator('.feed li:not(.empty) button').first();
  await first.waitFor({ state: 'attached' });
  if (!(await first.isVisible())) await page.locator('.feed header').click();
  await first.click();
  return page.locator('.radial button[aria-label="Repair"]');
}

try {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const [host, guest] = await Promise.all([openClient('Ada'), openClient('Bo', true)]);
  await host.page.getByLabel('Players', { exact: true }).selectOption('8');
  await host.page.getByRole('button', { name: 'Create room' }).click();
  const code = await host.page.locator('.big-code').innerText();
  async function joinRoom(p: Page, watch = false) {
    await p.getByRole('textbox', { name: 'Room code' }).fill(code);
    await p.getByRole('button', { name: watch ? 'Watch' : 'Join', exact: true }).click();
  }
  await joinRoom(guest.page);
  const start = host.page.getByRole('button', { name: 'Start', exact: true });
  assert.equal(await start.isEnabled(), false);
  assert.equal(await guest.page.getByRole('button', { name: 'Start', exact: true }).count(), 0);
  await Promise.all([host, guest].map(c => c.page.getByRole('button', { name: 'Ready', exact: true }).click()));
  await start.click();
  const room = game.hub.rooms.get(code)!;
  await waitUntil('both players started', () => [host, guest].every(c => c.received.some(m => m.t === 'start')));
  assert.equal(room.sim!.params.players, 2);
  console.log('PASS private invitation, two ready players and host start');

  const [a, b] = await Promise.all([openRepair(host.page), openRepair(guest.page)]);
  // Queue both real menu clicks without waiting for a second actionability check on the other page.
  await Promise.all([a, b].map(button => button.evaluate(el => (el as HTMLButtonElement).click())));
  await waitUntil('one dispatch accepted', () => room.sim!.log.some(e => e.action.t === 'dispatch'));
  await waitUntil('both clients issued their repair', () => [host, guest].every(c => c.sent.some(m => m.t === 'act' && m.action.t === 'dispatch')));
  assert.equal(room.sim!.log.filter(e => e.action.t === 'dispatch').length, 1);
  await waitUntil('other repair rejected', () => [host, guest].some(c => c.received.some(m => m.t === 'reject')));
  console.log('PASS simultaneous repairs produce one crew assignment');

  const observer = await openClient('Cy');
  await joinRoom(observer.page, true);
  await waitUntil('watcher received current state', () => observer.received.some(m => m.t === 'sync' && m.upTo > 0));
  assert(observer.received.some(m => m.t === 'start' && m.you === -1));
  const droppedAt = room.sim!.tick;
  // Close the server's actual socket so that the browser's normal reconnect timer runs.
  const remote = room.members[1]!.peer as typeof room.members[number]['peer'] & { ws: { close(): void } };
  remote.ws.close();
  await waitUntil('guest resumed with snapshot', () => guest.received.some(m => m.t === 'sync' && m.upTo >= droppedAt));
  assert.equal(guest.received.filter(m => m.t === 'start').length, 2);
  assert.equal(room.members[1]!.peer!.name, 'Bo');

  const clients = [host, guest, observer];
  await waitUntil('all three production clients report matching state after resume', () =>
    clients.every(c => c.sent.some(m => m.t === 'hash' && m.tick > droppedAt && m.h === room.hashes.get(m.tick))), 30000);
  assert.equal(host.received.filter(m => m.t === 'sync').length, 0);
  assert.equal(guest.received.filter(m => m.t === 'sync').length, 1);
  assert.equal(observer.received.filter(m => m.t === 'sync').length, 1);
  console.log('PASS late spectator and resumed mobile player match authoritative state', { droppedAt });

  await Promise.all(clients.map(c => c.page.locator('.results .big').waitFor({ timeout: 110000 })));
  const scores = await Promise.all(clients.map(c => c.page.locator('.results .big').innerText()));
  assert.deepEqual(scores, [scores[0], scores[0], scores[0]]);
  assert.equal(room.state, 'ended');
  assert.deepEqual(errors, []);
  console.log('PASS shared end state and score', { status: room.sim!.status, score: scores[0], tick: room.sim!.tick });
} finally {
  await browser?.close();
  game.stop();
  web.stop(true);
}
