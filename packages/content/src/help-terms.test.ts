import { describe, expect, test } from 'bun:test';
import { Reason, registry } from '@entropy/engine';
import { EVENT_HELP, GLOSSARY, MECHANIC_HELP, OBJECTIVE_HELP, REASON_HELP, findTerms } from './help.ts';

const OBJECTIVE_KINDS = ['uptime', 'restore', 'protect', 'renew', 'budget', 'noRootLoss', 'quorum'] as const;
const EVENT_KINDS = ['cut', 'damage', 'trip', 'storm', 'heatwave', 'surge', 'deploy', 'gpsLoss', 'flare', 'quake', 'revoke', 'srlgCut', 'corrupt', 'leak', 'message'] as const;
const mechanicIds = [...registry().mechanics.values()].map((m) => m.id);

describe('help-terms coverage', () => {
  test('every Reason except None has help', () => {
    const values = Object.values(Reason).filter((v): v is number => typeof v === 'number' && v !== Reason.None);
    expect(values.length).toBeGreaterThan(30);
    for (const v of values) expect(REASON_HELP[v], `Reason ${Reason[v]}`).toBeDefined();
    expect(REASON_HELP[Reason.None]).toBeUndefined();
  });
  test('every objective kind has help', () => {
    for (const k of OBJECTIVE_KINDS) expect(OBJECTIVE_HELP[k], k).toBeDefined();
  });
  test('every event kind has help', () => {
    for (const k of EVENT_KINDS) expect(EVENT_HELP[k], k).toBeDefined();
  });
  test('every mechanic has help and no extras', () => {
    for (const id of mechanicIds) expect(MECHANIC_HELP[id], id).toBeDefined();
    for (const id of Object.keys(MECHANIC_HELP)) expect(mechanicIds).toContain(id);
  });
  test('mechanic tags are real mechanics', () => {
    for (const [k, r] of Object.entries(REASON_HELP)) if (r?.mechanic) expect(mechanicIds, `reason ${k}`).toContain(r.mechanic);
    for (const t of GLOSSARY) if (t.mechanic) expect(mechanicIds, t.id).toContain(t.mechanic);
  });
});

describe('glossary', () => {
  test('has at least 35 terms', () => expect(GLOSSARY.length).toBeGreaterThanOrEqual(35));
  test('no duplicate ids, terms or aliases', () => {
    const ids = new Set<string>();
    const keys = new Map<string, string>();
    for (const t of GLOSSARY) {
      expect(ids.has(t.id), `duplicate id ${t.id}`).toBe(false);
      ids.add(t.id);
      const own = new Set([t.id, t.term, ...(t.aliases ?? [])].map((x) => x.toLowerCase()));
      for (const key of own) {
        expect(keys.has(key), `"${key}" used by ${keys.get(key)} and ${t.id}`).toBe(false);
        keys.set(key, t.id);
      }
    }
  });
  test('findTerms finds root cause', () => {
    expect(findTerms('Restore the root cause', []).map((s) => s.term.id)).toContain('root-cause');
  });
});

describe('text rules', () => {
  const texts: [string, string][] = [];
  for (const [k, r] of Object.entries(REASON_HELP)) if (r) texts.push([`reason ${k}`, r.meaning], [`reason ${k}`, r.cause], [`reason ${k}`, r.fix]);
  for (const [k, v] of Object.entries(OBJECTIVE_HELP)) texts.push([`objective ${k}`, v!]);
  for (const [k, v] of Object.entries(EVENT_HELP)) texts.push([`event ${k}`, v!]);
  for (const [k, m] of Object.entries(MECHANIC_HELP)) texts.push([`mechanic ${k}`, m.idea], [`mechanic ${k}`, m.lookFor]);
  for (const t of GLOSSARY) texts.push([`term ${t.id}`, t.short]);
  test('all under 240 characters, no em dashes', () => {
    for (const [k, s] of texts) {
      expect(s.length, k).toBeLessThan(240);
      expect(s.includes('—'), k).toBe(false);
    }
  });
});
