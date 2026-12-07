import type { Page } from 'playwright';
import type {} from '../../client/src/spectator.ts';

/** Exercise the rendered developer controls and check that a completed shift preserves the real player save. */
export async function checkSpectator(page: Page, url: string): Promise<void> {
  if (await page.evaluate(() => Boolean(window.__spectator))) throw new Error('Spectator API leaked into ordinary play.');
  await page.goto(url + '?dev=1');
  await page.waitForFunction(() => !!window.__spectator);
  const before = await page.evaluate(() => localStorage.getItem('entropy.save'));
  await page.getByLabel('Campaign level').fill('1');
  await page.getByLabel('Controller', { exact: true }).selectOption('expert');
  await page.getByLabel('Playback speed').selectOption('0.5');
  await page.getByLabel('Diagnostics', { exact: true }).check();
  await page.getByRole('button', { name: 'Watch shift' }).click();
  await page.waitForFunction(() => window.__spectator!.state().tick > 0);
  await page.locator('.spectator-controls summary').click();
  await page.getByRole('button', { name: 'Pause or resume spectator' }).click();
  const paused = await page.evaluate(() => window.__spectator!.state());
  await page.waitForTimeout(200);
  if (paused.speed !== 0 || await page.evaluate(() => window.__spectator!.state().tick) !== paused.tick) throw new Error('Pause advanced the simulation.');
  await page.getByRole('button', { name: 'Pause or resume spectator' }).click();
  await page.getByLabel('Spectator speed').selectOption('8');
  await page.locator('.spectator-diagnostics').waitFor({ state: 'visible' });
  await page.waitForFunction(() => window.__spectator!.state().phase === 'finished', null, { timeout: 60000 });
  const { state, unchanged } = await page.evaluate(previous => ({
    state: window.__spectator!.state(), unchanged: previous === localStorage.getItem('entropy.save'),
  }), before);
  if (!state.result?.matchesReference || state.result.status !== 'won' || !state.actions || !state.menus) throw new Error('Reference shift did not reproduce its inputs and result.');
  if (!unchanged) throw new Error('Spectating modified player progression.');
}
