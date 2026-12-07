/** Touch the actual component controls for a recorded single-player finale.
 * bun packages/testkit/src/finale-witness-e2e.ts /tmp/finale
 * The public camera and fixed-step test clock accelerate navigation and idle time.
 * All component selections and all gameplay commands use Playwright touch input.
 */
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { loadLevel } from '@entropy/procgen';
import { ScenarioBuilder } from '@entropy/content';
import type { Action, ReplayData, ScenarioDef, Sim } from '@entropy/engine';
import type { GameScreen } from '../../client/src/game.ts';

interface Fixture {
  screen: GameScreen;
  targetOf(sim: Sim, action: Action): number;
  stateHash(sim: Sim): number;
  linkBase: number;
}
declare global { interface Window { finaleTest: Fixture } }

const dir = process.argv[2];
if (!dir) throw new Error('Supply the directory written by packages/tools/src/finale-witness.ts');
const replay: ReplayData = await Bun.file(join(dir, 'level-1000-paced.replay.json')).json();
const proof = await Bun.file(join(dir, 'level-1000-paced.proof.json')).json();
assert.equal(proof.actionPaths.length, replay.actions.length);
const root = join(import.meta.dir, '../../..');
const bundle = await Bun.build({entrypoints: ['client/src/game.ts', 'engine/src/index.ts'].map(p => join(root, 'packages', p)), target: 'browser', format: 'esm'});
if (!bundle.success) throw new Error(bundle.logs.join('\n'));
const modules = new Map(await Promise.all(bundle.outputs.map(async o => [o.path.split('/').pop()!, await o.text()] as const)));
const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch(req) {
  const path = new URL(req.url).pathname.slice(1);
  const module = modules.get(path);
  if (module) return new Response(module, {headers: {'Content-Type':'text/javascript'}});
  if (path === 'style.css') return new Response(Bun.file(join(root, 'packages/client/src/styles.css')));
  return new Response('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><canvas id="board"></canvas><div id="ui"></div>', {headers:{'Content-Type':'text/html'}});
}});
const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
try {
  const page = await browser.newPage({viewport: {width:844,height:390}, hasTouch: true, reducedMotion: 'reduce'});
  async function openGame(def: ScenarioDef, mode: 'quick' | 'spectator' = 'quick') {
    await page.goto(server.url.href);
    await page.evaluate(async ({def, mode}) => {
      const gameUrl = '/game.js', engineUrl = '/index.js';
      const { GameScreen: Screen }: {GameScreen: typeof GameScreen} = await import(gameUrl);
      const { targetOf, stateHash, LINK_BASE } = await import(engineUrl);
      const screen = new Screen(document.querySelector('canvas')!, document.querySelector('#ui')!, {
        def, mods: [], mode, quickStart: true, onEnd() {}, onQuit() {},
      });
      screen.setSpeed(0);
      window.finaleTest = {screen, targetOf, stateHash, linkBase: LINK_BASE};
    }, {def, mode});
  }

  // Healthy links never appear in the incident feed. One has reversed endpoints,
  // and another link of a different kind follows the same map segment.
  const pair = new ScenarioBuilder('test:parallel', 'Parallel connections')
    .node('west', 'exchange', 180, 240).node('east', 'exchange', 660, 240)
    .node('south', 'exchange', 420, 540);
  pair.link('west','east','copper',{id:'first',cap:40});
  pair.link('east','west','copper',{id:'second',cap:70});
  pair.link('east','west','fiber',{id:'third',cap:95});
  pair.link('west','south','copper',{id:'single'});
  await openGame(pair.build());
  async function tapOnLink(index: number) {
    const position = await page.evaluate(async index => {
      const {screen, linkBase} = window.finaleTest;
      const p = screen.sim.refPos(linkBase + index);
      const cam = screen.renderer.camera;
      cam.flyTo(p.x, p.y, 1);
      cam.update(0, true);
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      return cam.toScreen(p.x,p.y);
    }, index);
    await page.touchscreen.tap(position[0],position[1]);
    await page.locator('.inspector').waitFor({state:'visible'});
  }
  await tapOnLink(0);
  const change = page.getByRole('button', {name: /^Connection .*Inspect connection/});
  const capacity = page.locator('.metrics dt:text-is("Capacity") + dd');
  for (const [i, expected] of [40,70,95,40].entries()) {
    if (i) await change.tap();
    assert.match(await change.innerText(), new RegExp('Connection ' + (i % 3 + 1) + ' of 3'));
    assert.equal(await capacity.innerText(), String(expected));
    assert.match(await page.locator('.inspector .status').innerText(), /Nominal/);
  }
  await change.focus();
  await page.keyboard.press('Enter');
  assert.ok(await change.evaluate(el => el === document.activeElement));
  assert.match(await change.innerText(), /Connection 2 of 3/);
  await page.keyboard.press('Space');
  assert.match(await change.innerText(), /Connection 3 of 3/);
  await page.keyboard.press(']');
  assert.match(await change.innerText(), /Connection 1 of 3/);
  assert.deepEqual(await page.evaluate(() => {
    const {sim} = window.finaleTest.screen;
    return [sim.log.length, sim.pending.length, sim.incidents.size];
  }), [0,0,0]);
  await page.getByRole('button', {name:'Close inspector'}).tap();
  await tapOnLink(3);
  assert.equal(await change.count(), 0, 'single connection does not need a switcher');
  await openGame(pair.build(), 'spectator');
  await tapOnLink(0);
  assert.equal(await change.count(), 0, 'spectator does not expose the ordinary player switcher');
  console.log('PASS touchscreen and keyboard switch healthy parallel links, including reversed endpoints');

  await openGame(loadLevel(1000));
  const counts = {mapTaps: 0, incidentSelections: 0, radialTaps: 0, inspectorTaps: 0};
  for (const [i, entry] of replay.actions.entries()) {
    // Close the previous panel to uncover the field before moving to the next incident.
    const close = page.getByRole('button', {name: 'Close inspector'});
    if (await close.isVisible()) await close.tap();
    const point = await page.evaluate(async ({entry, i}) => {
      const {screen, targetOf, linkBase} = window.finaleTest;
      const {sim, renderer} = screen;
      sim.run(entry.tick - 10 - sim.tick);
      const ref = targetOf(sim, entry.action);
      const p = sim.refPos(ref);
      const camera = renderer.camera;
      // A player can pan/zoom anywhere in this range. Alternate framing so two
      // successive taps cannot accidentally meet the double-tap zoom gesture.
      camera.flyTo(p.x, p.y, 1.8);
      camera.update(0, true);
      camera.pan(i % 2 ? -65 : -125, 10);
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      const points = [p];
      if (ref >= linkBase) {
        const link = sim.links[ref - linkBase];
        const a = sim.nodes[link.a], b = sim.nodes[link.b];
        for (let j = 1; j < 50; j++) points.push({x: a.x + (b.x-a.x)*j/50, y: a.y + (b.y-a.y)*j/50});
      }
      for (const p of points) {
        const [sx,sy] = camera.toScreen(p.x,p.y);
        const x = Math.round(sx), y = Math.round(sy);
        if (document.elementFromPoint(x,y)?.id === 'board' && renderer.pick(sim,x,y,true) === ref && renderer.pickEdgeMarker(x,y) < 0)
          return {x, y, ref, label: sim.refName(ref)};
      }
      return {x: null, y: null, ref, label: sim.refName(ref)};
    }, {entry, i});
    if (point.x !== null && point.y !== null) {
      await page.touchscreen.tap(point.x, point.y);
      counts.mapTaps++;
    } else {
      // Parallel failed lines can share a map segment. Each incident row links
      // to its own root, including the line beneath the top one.
      const toggle = page.locator('.feed-toggle');
      await toggle.tap();
      const rows = page.locator('.feed li button').filter({hasText: point.label});
      await rows.first().waitFor({state: 'visible', timeout: 4000});
      let found = false;
      for (let j = 0; j < await rows.count(); j++) {
        await rows.nth(j).tap({timeout: 4000});
        if (await page.evaluate(ref => window.finaleTest.screen['view'].selected === ref, point.ref)) {
          found = true;
          break;
        }
      }
      assert.ok(found, 'target absent from incident feed at tick ' + entry.tick);
      await toggle.tap();
      counts.incidentSelections++;
    }
    await page.locator('.inspector').waitFor({state:'visible',timeout: 2500});
    assert.equal(await page.evaluate(() => window.finaleTest.screen['view'].selected), point.ref);
    await page.evaluate(tick => {
      const sim = window.finaleTest.screen.sim;
      sim.run(tick - sim.tick);
    }, entry.tick);
    const path = proof.actionPaths[i] as {action: string; menuPosition: number};
    const useRadial = path.menuPosition <= 6;
    const button = useRadial
      ? page.getByRole('menuitem', {name: path.action, exact: true}).nth(0)
      : page.locator('.inspector .actions-list button').nth(path.menuPosition - 1);
    assert.ok((await button.innerText({timeout: 4000})).includes(path.action), 'contextual action changed at tick ' + entry.tick);
    await button.tap({timeout:4000});
    const accepted = await page.evaluate(() => window.finaleTest.screen.sim.pending.map(({tick,action}) => {
      const {p: _player, ...command} = action;
      return {tick, action: command};
    }));
    assert.deepEqual(accepted, [entry], 'unexpected client input at tick ' + entry.tick);
    if (useRadial) counts.radialTaps++;
    else counts.inspectorTaps++;
  }
  const result = await page.evaluate(ticks => {
    const {screen, stateHash} = window.finaleTest;
    screen.sim.run(ticks - screen.sim.tick);
    return {ticks: screen.sim.tick, status: screen.sim.status, hash: stateHash(screen.sim), accepted: screen.sim.log.length};
  }, replay.ticks);
  assert.deepEqual(result, {ticks:replay.ticks, status:'won', hash:replay.finalHash, accepted:replay.actions.length});
  const report = {browser: browser.version(), viewport: page.viewportSize(), ...counts, ...result};
  await Bun.write(join(dir, 'level-1000-paced.browser.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(report);
} finally {
  await browser.close();
  server.stop(true);
}
