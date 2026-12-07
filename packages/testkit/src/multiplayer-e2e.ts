/** Real production clients, separate browser storage, an authoritative room and a dropped transport. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium, devices, webkit, type Browser, type Page } from 'playwright';
import { checkModifiers, computeScore, targetOf } from '@entropy/engine';
import type { ClientMsg, ServerMsg } from '@entropy/protocol';
import { startServer } from '@entropy/server/main.ts';

const dist = process.env.ENTROPY_CLIENT_DIST ?? join(import.meta.dir, '../../client/dist');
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
let safariEngine: Browser | undefined;
const errors: string[] = [];

async function openClient(name: string, mobile = false) {
  const engine = mobile && safariEngine ? safariEngine : browser!;
  const ctx = await engine.newContext({
    ...(mobile && safariEngine ? { ...devices['iPhone 13'], screen: { width: 844, height: 390 } } : {}),
    viewport: mobile ? { width: 844, height: 390 } : { width: 1120, height: 700 },
    hasTouch: mobile,
    deviceScaleFactor: 1,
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
  if (process.argv.includes('--webkit')) {
    safariEngine = await webkit.launch({ headless: process.env.PLAYWRIGHT_WEBKIT_HEADED !== '1', executablePath: process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE });
    console.log(`Testing Chromium ${browser.version()} with WebKit ${safariEngine.version()} in an emulated iPhone landscape viewport`);
  }
  const [host, guest] = await Promise.all([openClient('Ada'), openClient('Bo', true)]);
  await host.page.getByLabel('Players', { exact: true }).selectOption('8');
  await host.page.getByRole('button', { name: 'Create room' }).click();
  let code = await host.page.locator('.big-code').innerText();
  async function joinRoom(p: Page, watch = false) {
    await p.getByRole('textbox', { name: 'Room code' }).fill(code);
    await p.getByRole('button', { name: watch ? 'Watch' : 'Join', exact: true }).click();
  }
  // A lobby notification may arrive midway through typing an invitation. A validation
  // update follows the same render path as connection, queue and error notifications.
  const input = guest.page.getByRole('textbox', { name: 'Room code' });
  await input.fill(code.slice(0, 3));
  const draftInput = await input.elementHandle();
  await guest.page.getByRole('button', { name: 'Join', exact: true }).click();
  await guest.page.getByRole('alert').filter({ hasText: 'Room codes have 5 characters.' }).waitFor();
  assert(await draftInput!.evaluate(el => el.isConnected && (el as HTMLInputElement).value.length === 3));
  await input.press('End');
  await input.pressSequentially(code.slice(3));
  assert.equal(await input.inputValue(), code);
  await guest.page.getByRole('button', { name: 'Join', exact: true }).click();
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
  // Different browser processes can be scheduled several server ticks apart. Hold the two
  // incoming commands at the room entrance, then deliver the actual frames in arrival order
  // in one tick. Later commands use the unmodified real-time transport.
  const deliver = room.handle.bind(room);
  const conflicting: Parameters<typeof room.handle>[] = [];
  room.handle = (peer, msg) => {
    if (msg.t !== 'act' || msg.action.t !== 'dispatch') return deliver(peer, msg);
    conflicting.push([peer, msg]);
    if (conflicting.length === 2) {
      room.handle = deliver;
      for (const [sender, frame] of conflicting) deliver(sender, frame);
    }
  };
  await Promise.all([a, b].map(button => button.evaluate(el => (el as HTMLButtonElement).click())));
  await waitUntil('one dispatch accepted', () => room.sim!.log.some(e => e.action.t === 'dispatch'));
  await waitUntil('both clients issued their repair', () => [host, guest].every(c => c.sent.some(m => m.t === 'act' && m.action.t === 'dispatch')));
  assert.equal(room.sim!.log.filter(e => e.action.t === 'dispatch').length, 1);
  await waitUntil('other repair rejected', () => [host, guest].some(c => c.received.some(m => m.t === 'reject')));
  console.log('PASS simultaneous repairs produce one crew assignment');

  // Keep responding to subsequent incidents through the public feed and component actions.
  const repairs = (async () => {
    while (room.state === 'running') {
      const rows = host.page.locator('.feed li:not(.empty) button');
      for (const row of await rows.all()) {
        if (!(await row.isVisible())) continue;
        await row.evaluate(el => (el as HTMLButtonElement).click()).catch(() => {});
        await host.page.evaluate(() => new Promise(requestAnimationFrame));
        const repair = host.page.locator('.radial button[aria-label="Repair"]:not(.blocked)');
        if (await repair.count()) await repair.evaluate(el => (el as HTMLButtonElement).click()).catch(() => {});
      }
      await Bun.sleep(250);
    }
  })();
  const accepted = room.sim!.log.find(entry => entry.action.t === 'dispatch')!.action;
  const component = room.sim!.refPos(targetOf(room.sim!, accepted));
  await waitUntil('confirmed repair displays teammate position', () => host.received.some(m =>
    m.t === 'presence' && m.cursors.some(c => c.slot === accepted.p && c.x === component.x && c.y === component.y)));
  await guest.page.locator('.inspector summary').filter({ hasText: 'Team ping' }).click();
  await guest.page.getByRole('button', { name: 'Need help', exact: true }).click();
  await waitUntil('mobile contextual ping reaches host', () => host.received.some(m =>
    m.t === 'presence' && m.pings.some(p => p.slot === 1 && p.kind === 'help' && p.x === component.x && p.y === component.y)));
  console.log('PASS repair target cursor and contextual mobile help ping reach teammates');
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
  const score = computeScore(room.sim!, checkModifiers(room.mods).mult).total;
  for (const client of clients) {
    const label = await client.page.locator('.results .big').innerText();
    assert.equal(label, await client.page.evaluate(points => points.toLocaleString(), score));
  }
  await repairs;
  assert.equal(room.state, 'ended');
  assert.equal(room.sim!.status, 'won');
  const wins = await Promise.all(clients.map(c => c.page.evaluate(() =>
    JSON.parse(localStorage.getItem('entropy.save')!).progress['main:0001']?.wins ?? 0)));
  assert.deepEqual(wins, [1, 1, 0]);
  console.log('PASS shared end state, score and participant campaign credit', { status: room.sim!.status, score, tick: room.sim!.tick });
  await Promise.all(clients.map(c => c.page.getByRole('button', { name: 'Back to the room' }).click()));
  await host.page.getByRole('button', { name: 'Level 2', exact: true }).click();
  await waitUntil('party advanced to level 2', () => room.state === 'lobby' && room.scenarioId === 'main:0002');
  assert.equal(room.members.length, 2);
  assert(room.members.every(m => !m.ready));
  console.log('PASS same invite advances to the next shift with a fresh ready check');

  await Promise.all(clients.map(c => c.page.getByRole('button', { name: 'Leave', exact: true }).click()));
  await host.page.getByLabel('Mode', { exact: true }).selectOption('race');
  await host.page.getByLabel('Level', { exact: true }).selectOption('1');
  await host.page.getByLabel('Custom seed (optional)').fill('relay');
  await host.page.getByRole('button', { name: 'Create room' }).click();
  code = await host.page.locator('.big-code').innerText();
  await joinRoom(guest.page);
  await Promise.all([host, guest].map(c => c.page.getByRole('button', { name: 'Ready', exact: true }).click()));
  await host.page.getByRole('button', { name: 'Start', exact: true }).click();
  const race = game.hub.rooms.get(code)!;
  await joinRoom(observer.page, true);
  assert.equal(race.scenarioId, 'custom:0001:relay');
  assert.equal(await observer.page.locator('.game-root').count(), 0);
  await waitUntil('two completed race replays verified', () => race.state === 'ended' && race.standings().every(entry => entry.verified), 135000);
  assert.equal(race.standings().length, 2);
  assert(race.standings().every(entry => entry.status === 'lost'), 'an unattended repair contract must expire');
  await Promise.all([host, guest].map(c => c.page.getByRole('dialog', { name: 'Race standings' }).waitFor()));
  assert.deepEqual(errors, []);
  console.log('PASS two independent seeded race replays verified', race.standings().map(({ status, score }) => ({ status, score })));
  if (safariEngine) {
    const page = guest.page;
    await page.goto(web.url.href);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    const installed = await page.evaluate(async () => {
      const manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!;
      const manifest = await (await fetch(manifestLink.href)).json();
      const icon = new Image();
      icon.src = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')!.href;
      await icon.decode();
      return { name: manifest.short_name, start: new URL(manifest.start_url, manifestLink.href).href,
        standalone: manifest.display === 'standalone' || manifest.display_override?.includes('standalone'),
        appleTitle: document.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute('content'),
        capable: document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.getAttribute('content'),
        size: [icon.naturalWidth, icon.naturalHeight] };
    });
    assert.deepEqual(installed, { name: 'ENTROPY', start: web.url.href, standalone: true,
      appleTitle: 'ENTROPY', capable: 'yes', size: [192, 192] });
    // Shut down the HTTP origin as well, so cached assets must provide the entire playable shift.
    await web.stop(true);
    await page.context().setOffline(true);
    await page.reload();
    await page.getByRole('button', { name: /^Campaign/ }).click();
    await page.getByLabel(/^Level 1,/).click();
    await page.locator('.level-card .btn.primary.play').click();
    await page.locator('.game-root').waitFor();
    const fix = await openRepair(page);
    await fix.click();
    await page.locator('.feed li.empty').waitFor({ timeout: 90000 });
    assert.deepEqual(errors, []);
    console.log('PASS WebKit home-screen manifest, decoded Apple icon and offline campaign repair with origin shut down');
  }
} finally {
  await safariEngine?.close();
  await browser?.close();
  game.stop();
  web.stop(true);
}
