/**
 * Cosmetics and Recovery Capsules.
 *
 * Everything here is visual only: nothing changes how the simulation runs or
 * what a level scores. Capsules are earned by playing (one token per new star,
 * plus daily and weekly completions). There is no way to buy them, and items
 * cannot be traded.
 *
 * Rules shown to the player, and enforced here:
 *  - the odds per rarity are fixed and published (ODDS);
 *  - a capsule never gives an item you already own while that rarity still
 *    has items you lack; once you own a whole rarity, a roll in it pays
 *    shards instead;
 *  - an epic or better is guaranteed within PITY_LIMIT opens;
 *  - shards buy any specific item outright (CRAFT_COST).
 */
import { Rng } from '@entropy/engine';

export type Rarity = 'common' | 'rare' | 'epic' | 'legendary';
export type Slot = 'crew' | 'backdrop' | 'particle' | 'badge' | 'chassis' | 'repair' | 'sound';

export interface Cosmetic {
  id: string;
  name: string;
  slot: Slot;
  rarity: Rarity;
  /** what the renderer or UI reads; meaning depends on the slot */
  look: Record<string, string>;
  /** default items every player owns */
  starter?: boolean;
}

export const RARITIES: Rarity[] = ['common', 'rare', 'epic', 'legendary'];

/** Chance per open, in percent. Shown as-is in the capsule screen. */
export const ODDS: Record<Rarity, number> = { common: 62, rare: 27, epic: 9, legendary: 2 };

/** Opens without an epic or better before the next one is guaranteed. */
export const PITY_LIMIT = 10;

/** Shards paid when a roll lands in a rarity you already own completely. */
export const DUPLICATE_SHARDS: Record<Rarity, number> = { common: 5, rare: 15, epic: 40, legendary: 100 };

/** Earned with each new star, independently of capsule contents. */
export const SHARDS_PER_STAR = 10;

/** Shards to make a specific item. */
export const CRAFT_COST: Record<Rarity, number> = { common: 25, rare: 70, epic: 180, legendary: 450 };

export const SLOT_NAMES: Record<Slot, string> = { crew: 'Crew marker', backdrop: 'Backdrop', particle: 'Flow particles', badge: 'Callsign badge', chassis: 'Infrastructure finish', repair: 'Repair animation', sound: 'Sound pack' };

// Crew colours stay clear of the status colours (green, amber, red) so a
// crew never reads as a health signal.
export const COSMETICS: Cosmetic[] = [
  // crew markers
  { id: 'crew-standard', name: 'Standard issue', slot: 'crew', rarity: 'common', starter: true, look: { color: '#ffffff', shape: 'diamond' } },
  { id: 'crew-ice', name: 'Ice', slot: 'crew', rarity: 'common', look: { color: '#9fe8ff', shape: 'diamond' } },
  { id: 'crew-lilac', name: 'Lilac', slot: 'crew', rarity: 'common', look: { color: '#c9a7ff', shape: 'diamond' } },
  { id: 'crew-dot', name: 'Field dot', slot: 'crew', rarity: 'common', look: { color: '#e8f1ff', shape: 'circle' } },
  { id: 'crew-orchid', name: 'Orchid', slot: 'crew', rarity: 'rare', look: { color: '#ff8ad8', shape: 'circle' } },
  { id: 'crew-delta', name: 'Delta team', slot: 'crew', rarity: 'rare', look: { color: '#7fd6ff', shape: 'triangle' } },
  { id: 'crew-hex', name: 'Hex nut', slot: 'crew', rarity: 'epic', look: { color: '#d8e2ff', shape: 'hex' } },
  { id: 'crew-star', name: 'Lineworker star', slot: 'crew', rarity: 'legendary', look: { color: '#f5e6ff', shape: 'star' } },
  // backdrops
  { id: 'bg-dots', name: 'Dot grid', slot: 'backdrop', rarity: 'common', starter: true, look: { pattern: 'dots', tint: '#05070f' } },
  { id: 'bg-blueprint', name: 'Blueprint', slot: 'backdrop', rarity: 'common', look: { pattern: 'lines', tint: '#061226' } },
  { id: 'bg-plum', name: 'Plum night', slot: 'backdrop', rarity: 'common', look: { pattern: 'dots', tint: '#0e0718' } },
  { id: 'bg-cross', name: 'Survey marks', slot: 'backdrop', rarity: 'rare', look: { pattern: 'cross', tint: '#070b14' } },
  { id: 'bg-deep', name: 'Deep water', slot: 'backdrop', rarity: 'rare', look: { pattern: 'lines', tint: '#03101a' } },
  { id: 'bg-void', name: 'Void', slot: 'backdrop', rarity: 'epic', look: { pattern: 'none', tint: '#020205' } },
  { id: 'bg-contour', name: 'Contour map', slot: 'backdrop', rarity: 'legendary', look: { pattern: 'rings', tint: '#06090f' } },
  // flow particles
  { id: 'fx-square', name: 'Packets', slot: 'particle', rarity: 'common', starter: true, look: { style: 'square' } },
  { id: 'fx-round', name: 'Beads', slot: 'particle', rarity: 'common', look: { style: 'round' } },
  { id: 'fx-streak', name: 'Streaks', slot: 'particle', rarity: 'rare', look: { style: 'streak' } },
  { id: 'fx-spark', name: 'Sparks', slot: 'particle', rarity: 'epic', look: { style: 'spark' } },
  { id: 'fx-comet', name: 'Comets', slot: 'particle', rarity: 'legendary', look: { style: 'comet' } },
  // badges: shown beside your name in rooms and on results
  { id: 'badge-none', name: 'No badge', slot: 'badge', rarity: 'common', starter: true, look: { text: '' } },
  { id: 'badge-oncall', name: 'On Call', slot: 'badge', rarity: 'common', look: { text: 'ON CALL' } },
  { id: 'badge-lineman', name: 'Line Crew', slot: 'badge', rarity: 'common', look: { text: 'LINE CREW' } },
  { id: 'badge-root', name: 'Root Cause', slot: 'badge', rarity: 'rare', look: { text: 'ROOT CAUSE' } },
  { id: 'badge-blackstart', name: 'Black Start', slot: 'badge', rarity: 'rare', look: { text: 'BLACK START' } },
  { id: 'badge-fivenines', name: 'Five Nines', slot: 'badge', rarity: 'epic', look: { text: '99.999' } },
  { id: 'badge-entropy', name: 'Entropy Survivor', slot: 'badge', rarity: 'legendary', look: { text: 'ENTROPY SURVIVOR' } },
  { id: 'chassis-standard', name: 'Field enamel', slot: 'chassis', rarity: 'common', starter: true, look: { finish: 'plain' } },
  { id: 'chassis-brushed', name: 'Brushed metal', slot: 'chassis', rarity: 'common', look: { finish: 'brushed' } },
  { id: 'chassis-trace', name: 'Circuit etch', slot: 'chassis', rarity: 'rare', look: { finish: 'etch' } },
  { id: 'repair-pulse', name: 'Pulse', slot: 'repair', rarity: 'common', starter: true, look: { effect: 'ring' } },
  { id: 'repair-echo', name: 'Echo', slot: 'repair', rarity: 'common', look: { effect: 'echo' } },
  { id: 'repair-burst', name: 'Starburst', slot: 'repair', rarity: 'epic', look: { effect: 'burst' } },
  { id: 'sound-standard', name: 'Operator radio', slot: 'sound', rarity: 'common', starter: true, look: { voice: 'radio' } },
  { id: 'sound-glass', name: 'Glass keys', slot: 'sound', rarity: 'rare', look: { voice: 'glass' } },

];

const BY_ID = new Map(COSMETICS.map((c) => [c.id, c]));

export function cosmetic(id: string): Cosmetic | undefined {
  return BY_ID.get(id);
}

/** Minimal capsule state; matches the save format's CapsuleState. */
export interface CapsuleWallet {
  tokens: number;
  opened: number;
  owned: Record<string, number>;
  shards: number;
  pity: number;
  equipped: Record<string, string>;
}

export function owns(w: CapsuleWallet, id: string): boolean {
  return (w.owned[id] ?? 0) > 0 || !!BY_ID.get(id)?.starter;
}

/** The equipped item per slot, falling back to the starter item. */
export function equipped(w: CapsuleWallet, slot: Slot): Cosmetic {
  const id = w.equipped[slot];
  const c = id ? BY_ID.get(id) : undefined;
  if (c && c.slot === slot && owns(w, c.id)) return c;
  return COSMETICS.find((x) => x.slot === slot && x.starter)!;
}

export interface OpenResult {
  rarity: Rarity;
  /** the item, or null when the roll paid shards */
  item: Cosmetic | null;
  shards: number;
  /** true when the pity rule decided the rarity */
  pity: boolean;
}

/**
 * Open one capsule. Deterministic for a given player and open count, so
 * reloading the game cannot re-roll a result. Mutates the wallet.
 */
export function openCapsule(w: CapsuleWallet, playerId: string): OpenResult {
  if (w.tokens < 1) throw new Error('no capsule tokens');
  const rng = new Rng(`${playerId}:capsule:${w.opened}`);
  let rarity: Rarity;
  let pity = false;
  if (w.pity >= PITY_LIMIT - 1) {
    rarity = rng.float() * (ODDS.epic + ODDS.legendary) < ODDS.legendary ? 'legendary' : 'epic';
    pity = true;
  } else {
    let roll = rng.float() * 100;
    rarity = 'legendary';
    for (const r of RARITIES) {
      if (roll < ODDS[r]) {
        rarity = r;
        break;
      }
      roll -= ODDS[r];
    }
  }
  w.tokens--;
  w.opened++;
  w.pity = rarity === 'epic' || rarity === 'legendary' ? 0 : w.pity + 1;
  const missing = COSMETICS.filter((c) => c.rarity === rarity && !owns(w, c.id));
  if (!missing.length) {
    const shards = DUPLICATE_SHARDS[rarity];
    w.shards += shards;
    return { rarity, item: null, shards, pity };
  }
  const item = missing[rng.int(missing.length)]!;
  w.owned[item.id] = (w.owned[item.id] ?? 0) + 1;
  return { rarity, item, shards: 0, pity };
}

export function craft(w: CapsuleWallet, id: string): string | null {
  const c = BY_ID.get(id);
  if (!c) return 'unknown item';
  if (owns(w, id)) return 'already owned';
  const cost = CRAFT_COST[c.rarity];
  if (w.shards < cost) return `needs ${cost} shards`;
  w.shards -= cost;
  w.owned[id] = 1;
  return null;
}

export function equip(w: CapsuleWallet, id: string): string | null {
  const c = BY_ID.get(id);
  if (!c) return 'unknown item';
  if (!owns(w, id)) return 'not owned';
  w.equipped[c.slot] = id;
  return null;
}

/** Collection progress for the capsule screen. */
export function collection(w: CapsuleWallet): { owned: number; total: number } {
  return { owned: COSMETICS.filter((c) => owns(w, c.id)).length, total: COSMETICS.length };
}

/** What the renderer needs from the equipped cosmetics. */
export interface LookChoice {
  crewColor: string;
  crewShape: string;
  backdrop: string;
  backdropTint: string;
  particle: string;
  chassis: string;
  repair: string;
  sound: string;
  badge: string;
}

export function lookOf(w: CapsuleWallet): LookChoice {
  const crew = equipped(w, 'crew').look;
  const bg = equipped(w, 'backdrop').look;
  return {
    crewColor: crew.color!,
    crewShape: crew.shape!,
    backdrop: bg.pattern!,
    backdropTint: bg.tint!,
    particle: equipped(w, 'particle').look.style!,
    chassis: equipped(w, 'chassis').look.finish!,
    repair: equipped(w, 'repair').look.effect!,
    sound: equipped(w, 'sound').look.voice!,
    badge: equipped(w, 'badge').look.text ?? '',
  };
}
