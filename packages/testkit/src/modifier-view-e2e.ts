/** Exercise presentation-only modifiers in the real Canvas client at mobile landscape size.
 * bun packages/testkit/src/modifier-view-e2e.ts
 */
import { strict as assert } from 'node:assert';
import { chromium } from 'playwright';
import { loadSave } from '../../protocol/src/save.ts';
import type { GameScreen } from '../../client/src/game.ts';
import { ScenarioBuilder } from '../../content/src/builder.ts';

const build = await Bun.build({entrypoints: ['game', 'app'].map(name => import.meta.dir + '/../../client/src/' + name + '.ts'), target: 'browser', format: 'esm'});
if (!build.success) throw new Error(build.logs.join('\n'));
const modules = new Map(await Promise.all(build.outputs.map(async file => [file.path.split('/').pop()!, await file.text()] as const)));
const server = Bun.serve({port: 0, hostname: '127.0.0.1', fetch(req) {
  const source = modules.get(new URL(req.url).pathname.slice(1));
  if (source) return new Response(source, {headers: {'Content-Type':'text/javascript'}});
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
  const save = loadSave(null);
  for (let i = 1; i <= 150; i++) {
    save.progress['main:' + String(i).padStart(4,'0')] = {wins:1,plays:1,best:100,stars:1,byMods:{}};
  }
  await page.goto(server.url.href);
  await page.evaluate(async progress => {
    localStorage.setItem('entropy.save', JSON.stringify(progress));
    const module = '/app.js';
    const { App } = await import(module);
    const app = new App(document.querySelector('canvas')!, document.querySelector('main')!);
    app.modes();
  }, save);
  const card = page.locator('section').filter({has: page.getByRole('heading',{name:'Sandbox',exact:true})});
  await card.getByRole('button',{name:'Modifiers…'}).click();
  await page.getByRole('button',{name:'Short staffed'}).click();
  for (const name of ['Blind Diagnosis','Entropy Incarnate',"Murphy's Law"]) {
    await page.locator('button.mod').filter({hasText:name}).click();
  }
  await page.getByText('Sandbox practice',{exact:true}).waitFor();
  await page.getByText(/This combination is extreme/).waitFor();
  await page.getByRole('button',{name:'Use these'}).click();
  assert.match(await card.innerText(), /Budget Cuts/);
  await card.getByRole('button',{name:'Open sandbox'}).click();
  await page.locator('.banner .chip.hot').filter({hasText:'Budget Cuts'}).waitFor();
  console.log('PASS sandbox applies a compatible preset and warns about the extreme additions');
  await page.goto(server.url.href);
  await page.evaluate(async () => {
    const module = '/app.js';
    const { App } = await import(module);
    const app = new App(document.querySelector('canvas')!, document.querySelector('main')!);
    app.levels(110);
  });
  await page.locator('.mods-btn').click();
  await page.locator('button.mod').filter({hasText:'No Redundancy'}).click();
  await page.getByText(/No Redundancy removes .+ which this objective needs/).waitFor();
  assert.equal(await page.getByRole('button',{name:'Use these'}).isDisabled(), true);
  console.log('PASS level 110 refuses a modifier that removes the required battery');
  await page.goto(server.url.href);
  await page.evaluate(async () => {
    localStorage.clear();
    const module = '/app.js';
    const { App } = await import(module);
    new App(document.querySelector('canvas')!, document.querySelector('main')!).levels(1);
  });
  await page.getByRole('tab', {name: /Chapter 2:/}).click();
  assert.match(await page.locator('.locked-why').innerText(), /introduction levels in chapter 1 \(1, 18, 34\)/);
  await page.getByRole('tab', {name: /Chapter 1:/}).click();
  await page.locator('.mods-btn').click();
  const keyBurn = page.locator('.mod-cell').filter({has: page.getByRole('button', {name: 'About Key Burn'})});
  assert.equal(await keyBurn.locator('.mult').innerText(), '×1');
  await keyBurn.getByRole('button', {name: 'About Key Burn'}).click();
  assert.match(await page.locator('.help-pop').innerText(), /no score bonus/);
  await keyBurn.locator('button.mod').click();
  await page.getByRole('button',{name:'Use these'}).click();
  await page.waitForFunction(() => document.querySelector('.mods-btn')?.textContent?.includes('Key Burn · ×1'));
  console.log('PASS locked chapter names its lessons and an inactive modifier earns ×1 on the campaign card');
} finally {
  await browser.close();
  server.stop(true);
}
