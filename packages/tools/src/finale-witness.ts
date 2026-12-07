/** Produce or independently check a serialized, menu-only finale win.
 * bun packages/tools/src/finale-witness.ts --out /tmp/finale
 * bun packages/tools/src/finale-witness.ts --replay /tmp/finale/level-1000-paced.replay.json
 */
import { strict as assert } from 'node:assert';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { computeScore, createGame, recordReplay, targetOf, type Action, type ReplayData, type Sim, verifyReplay } from '@entropy/engine';
import { Bot, EXPERT, loadLevel } from '@entropy/procgen';
import { actionsFor } from '../../client/src/ui/actions.ts';

const def = loadLevel(1000);
const minGapTicks = 25;
function argument(flag: string): string | undefined {
  const ix = process.argv.indexOf(flag);
  if (ix < 0) return undefined;
  const value = process.argv[ix + 1];
  if (!value || value.startsWith('--')) throw new Error(`${flag} needs a path`);
  return value;
}

function menuOption(sim: Sim, action: Action) {
  const ref = targetOf(sim, action);
  const list = actionsFor(sim, ref);
  const index = list.findIndex(c => !c.reason && Object.entries(c.action).every(
    ([key, value]) => key === 'p' || Reflect.get(action, key) === value,
  ));
  return { ref, index, item: list[index] };
}

function plan(): ReplayData {
  const sim = createGame(def);
  const bot = new Bot(sim, EXPERT);
  const waiting: Action[] = [];
  let last = -minGapTicks;
  while (sim.status === 'running') {
    if (sim.tick % 4 === 0) {
      for (const a of bot.think()) {
        if (!waiting.some(b => JSON.stringify(a) === JSON.stringify(b))) waiting.push(a);
      }
    }
    if (sim.tick - last >= minGapTicks) {
      while (waiting.length) {
        const { item } = menuOption(sim, waiting.shift()!);
        if (!item) continue;
        assert.equal(sim.queue(item.action), null);
        last = sim.tick;
        break;
      }
    }
    sim.step();
    sim.drain();
  }
  return recordReplay(sim, []);
}

const input = argument('--replay');
const replay: ReplayData = input ? await Bun.file(input).json() : plan();
assert.equal(replay.players, 1);
assert.deepEqual(replay.mods, []);
assert.ok(replay.actions.length > 1);
const sim = createGame(def);
const transcript = [];
let cursor = 0;
let lastTick = -minGapTicks;
let shortestGap = Infinity;
let worstHospitalBreach = 0;
let gridRestoredAt: number | null = null;
while (sim.status === 'running') {
  const command = replay.actions[cursor];
  if (command && command.tick === sim.tick) {
    const gap = command.tick - lastTick;
    assert.ok(gap >= minGapTicks, 'actions overlap or exceed the minimum pace');
    const { ref, index, item } = menuOption(sim, command.action);
    assert.ok(item, `unavailable menu command at tick ${sim.tick}`);
    // Check the replay itself, then issue exactly what this component offers.
    const { p: _player, ...actual } = command.action;
    assert.deepEqual(item.action, actual);
    assert.equal(sim.queue(item.action), null);
    if (cursor > 0) shortestGap = Math.min(shortestGap, gap);
    transcript.push({ tick: sim.tick, seconds: sim.time, component: sim.refName(ref), action: item.label,
      control: index < 6 ? 'radial or inspector' : 'inspector', menuPosition: index + 1 });
    lastTick = command.tick;
    cursor++;
  }
  sim.step();
  sim.drain();
  for (const goal of sim.objectives) {
    if (goal.def.kind === 'protect') worstHospitalBreach = Math.max(worstHospitalBreach, goal.breach);
    if (goal.def.kind === 'restore' && goal.done && gridRestoredAt === null) gridRestoredAt = sim.time;
  }
}
assert.equal(cursor, replay.actions.length);
assert.equal(sim.log.length, replay.actions.length);
assert.equal(sim.status, 'won');
assert.ok(sim.objectives.every(o => !o.primary || o.done && !o.failed));
assert.equal(recordReplay(sim, []).finalHash, replay.finalHash);
assert.ok(verifyReplay(def, replay).ok, 'canonical replay verifier rejected this run');
const proof = {
  scenario: def.id, seed: def.seed, contentVersion: def.contentVersion, ticks: sim.tick,
  status: sim.status, hash: replay.finalHash, acceptedMenuActions: sim.log.length,
  minGapTicks: shortestGap, minGapSeconds: shortestGap * sim.dt,
  uptime: computeScore(sim).uptime, gridRestoredAt, worstHospitalBreachSeconds: worstHospitalBreach,
  goals: sim.objectives.map(o => ({ label: o.label, done: o.done, failed: o.failed })),
  actionPaths: transcript,
};
const out = argument('--out');
if (out) {
  await mkdir(out, {recursive: true});
  await writeFile(join(out, 'level-1000-paced.replay.json'), JSON.stringify(replay));
  await writeFile(join(out, 'level-1000-paced.proof.json'), JSON.stringify(proof, null, 2) + '\n');
}
const { actionPaths, ...summary } = proof;
console.log(JSON.stringify(summary, null, 2));
