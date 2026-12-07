/** Exercise presentation-only modifiers in the real Canvas client at mobile landscape size.
 * bun packages/testkit/src/modifier-view-e2e.ts
 */
import { strict as assert } from 'node:assert';
import { chromium } from 'playwright';
import type { GameScreen } from '../../client/src/game.ts';
import { ScenarioBuilder } from '../../content/src/builder.ts';

const build = await Bun.build({entrypoints: [import.meta.dir + '/../../client/src/game.ts'], target: 'browser', format: 'esm'});
if (!build.success) throw new Error(build.logs.join('\n'));
const source = await build.outputs[0]!.text();
const server = Bun.serve({port: 0, hostname: '127.0.0.1', fetch(req) {
  if (new URL(req.url).pathname === '/game.js') return new Response(source, {headers: {'Content-Type':'text/javascript'}});
  return new Response('<!doctype html><canvas></canvas><main></main>', {headers: {'Content-Type':'text/html'}});
}});
const b = new ScenarioBuilder('test:visibility','Visibility', {duration: 60, hints:'full'})
  .node('exchange','exchange', 240, 140).node('district','district', 600, 240);
b.link('exchange','district','copper',{id:'trunk'});
b.event({t:0,kind:'cut',link:'trunk'});
const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
try {
  const page = await browser.newPage({viewport:{width:844,height:390}});
  for (const mods of [[], ['blind'], ['tunnel'], ['blind','tunnel']]) {
    await page.goto(server.url.href);
    const report = await page.evaluate(async ({def,mods}) => {
      const module = '/game.js';
      const { GameScreen: Screen }: {GameScreen: typeof GameScreen} = await import(module);
      const game = new Screen(document.querySelector('canvas')!,document.querySelector('main')!,{
        def, mods, mode:'quick', quickStart:true, onEnd() {}, onQuit() {},
      });
      game.setSpeed(0);
      game.sim.run(120);
      game.select(game.sim.node('district').i);
      game.renderer.camera.pan(-5000, -5000);
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      const cause = document.querySelector<HTMLElement>('.cause-row button')!;
      const note = document.querySelector<HTMLElement>('.cause .hidden-note')!;
      const state = {markers: game.renderer.edgeMarkers.length, rootVisible: !cause.hidden, clue: note.hidden ? '' : note.textContent};
      game.dispose();
      return state;
    }, {def:b.build(),mods});
    assert.equal(report.markers > 0, !mods.includes('tunnel'));
    assert.equal(report.rootVisible, !mods.includes('blind'));
    assert.equal(report.clue?.includes('Blind diagnosis'), mods.includes('blind'));
    console.log('PASS', mods.join('+') || 'standard', report);
  }
} finally {
  await browser.close();
  server.stop(true);
}
