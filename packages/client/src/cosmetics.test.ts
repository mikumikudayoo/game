import { expect, test } from 'bun:test';
import { defaultSave, loadSave } from '@entropy/protocol';
import { COSMETICS, ODDS, PITY_LIMIT, RARITIES, craft, equip, equipped, lookOf, openCapsule, type CapsuleWallet } from '@entropy/content';

test('capsules publish normalized rarity odds and protect incomplete tiers from duplicates', () => {
  expect(Object.values(ODDS).reduce((a, b) => a + b, 0)).toBe(100);
  const w = defaultSave().capsules;
  const copy = structuredClone(w);
  w.tokens = copy.tokens = 500;
  for (let i = 0; i < 500; i++) {
    const prev = structuredClone(w);
    const outcome = openCapsule(w, 'same-player');
    expect(outcome).toEqual(openCapsule(copy, 'same-player'));
    if (outcome.item) expect(prev.owned[outcome.item.id]).toBeUndefined();
    else expect(COSMETICS.filter(c => c.rarity === outcome.rarity).every(c => c.starter || prev.owned[c.id])).toBe(true);
    expect(w.pity).toBeLessThan(PITY_LIMIT);
  }
  expect(RARITIES.every(r => COSMETICS.some(c => c.rarity === r))).toBe(true);
  expect(() => openCapsule(w, 'same-player')).toThrow();
});

test('each equipped item reaches its presentation slot and survives a save round trip', () => {
  const s = defaultSave();
  const w: CapsuleWallet = s.capsules;
  const defaults = lookOf(w);
  for (const c of COSMETICS.filter(c => !c.starter)) {
    expect(equip(w, c.id)).toBe('not owned');
    w.shards = 500;
    expect(craft(w, c.id)).toBeNull();
    expect(craft(w, c.id)).toBe('already owned');
    expect(equip(w, c.id)).toBeNull();
    expect(equipped(loadSave(s).capsules, c.slot).id).toBe(c.id);
    const choices = Object.values(lookOf(w));
    for (const value of Object.values(c.look)) expect(choices).toContain(value);
  }
  const broken = structuredClone(w);
  broken.equipped.chassis = 'crew-ice';
  broken.equipped.repair = 'missing-repair';
  expect(lookOf(broken).chassis).toBe(defaults.chassis);
  expect(lookOf(broken).repair).toBe(defaults.repair);
});
