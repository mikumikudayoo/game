/**
 * Level developer CLI.
 *
 *   bun packages/tools/src/levels.ts generate 42            print level 42 as JSON
 *   bun packages/tools/src/levels.ts generate 1-50 --out dir   write main-0001.json … into dir
 *   bun packages/tools/src/levels.ts edit 42 --set /events/0/t 20 --out shift.json
 *   bun packages/tools/src/levels.ts preview 42 [--out f.svg]  draw the map as an SVG
 *   bun packages/tools/src/levels.ts validate file.json        structure + quiet run (level or pack)
 *   bun packages/tools/src/levels.ts bot 42 | file.json        run the reference controller
 *   bun packages/tools/src/levels.ts export 1-20 --id my-pack --name "My pack" [--out pack.json]
 *   bun packages/tools/src/levels.ts import pack.json          validate a community pack
 *   bun packages/tools/src/levels.ts modes [--days 30] [--weeks 8] [--start 2026-12-07]
 *   bun packages/tools/src/levels.ts modes --keys 2026-12-07,2026-W50 --report modes.jsonl
 *
 * Everything here works on plain data; nothing in a level or pack is executed.
 */
import { applyModifierTransforms, checkModifiers, registry, type ScenarioDef } from '@entropy/engine';
import { CASUAL, checkIntroOrder, dailyLevel, dailyPlan, dayKey, exportPack, loadLevel, loadPack, runBot, validateQuiet, weekKey, weeklyLevel, weeklyPlan } from '@entropy/procgen';
import { appendFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [cmd, target, ...rest] = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const argv = [target, ...rest];
  const k = argv.indexOf(`--${name}`);
  return k >= 0 ? argv[k + 1] : undefined;
};

function range(spec: string | undefined): number[] {
  if (!spec) throw new Error('give a level number or range, e.g. 42 or 1-50');
  const m = /^(\d+)(?:-(\d+))?$/.exec(spec);
  if (!m) throw new Error(`not a level range: ${spec}`);
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  return Array.from({ length: b - a + 1 }, (_, k) => a + k);
}

async function levelFrom(spec: string | undefined): Promise<ScenarioDef> {
  if (spec && /^\d+$/.test(spec)) return loadLevel(Number(spec));
  if (!spec) throw new Error('give a level number or a JSON file');
  return (await Bun.file(spec).json()) as ScenarioDef;
}

const DOMAIN_COLOR: Record<string, string> = {
  telecom: '#3cffa0', network: '#2de2e6', power: '#ffb000', compute: '#ff4fd8', trust: '#b388ff', water: '#4fa3ff', distributed: '#ff9f43', city: '#e8f1ff',
};
const MEDIUM_COLOR: Record<string, string> = { data: '#2de2e6', power: '#ffb000', coolant: '#7fd1ff', water: '#4fa3ff' };

function svg(def: ScenarioDef): string {
  const reg = registry();
  const pos = new Map(def.nodes.map((n) => [n.id, n]));
  const out: string[] = [];
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${def.world.w} ${def.world.h}" width="${Math.min(1600, def.world.w)}" style="background:#05070f;font-family:system-ui,sans-serif">`);
  for (const r of def.regions) out.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="none" stroke="#1b2442" stroke-dasharray="8 8"/><text x="${r.x + 16}" y="${r.y + 30}" fill="#5b6890" font-size="22">${esc(r.name)}</text>`);
  for (const l of def.links) {
    const a = pos.get(l.a);
    const b = pos.get(l.b);
    if (!a || !b) continue;
    const k = reg.links.get(l.kind);
    const col = MEDIUM_COLOR[k?.medium ?? 'data'] ?? '#888';
    out.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${col}" stroke-opacity="0.55" stroke-width="${l.srlg ? 3 : 1.6}"${l.srlg ? ' stroke-dasharray="6 4"' : ''}/>`);
  }
  for (const n of def.nodes) {
    const t = reg.type(n.type);
    const col = DOMAIN_COLOR[t.domain] ?? '#e8f1ff';
    const r = t.r * Math.sqrt(n.scale ?? 1);
    out.push(`<circle cx="${n.x}" cy="${n.y}" r="${r}" fill="#0b1024" stroke="${col}" stroke-width="2"/>`);
    out.push(`<text x="${n.x}" y="${n.y + r + 14}" fill="#93a3c8" font-size="11" text-anchor="middle">${esc(n.name ?? n.id)}</text>`);
  }
  out.push(`<text x="16" y="${def.world.h - 16}" fill="#e8f1ff" font-size="20">${esc(def.title)} · ${def.nodes.length} nodes · ${def.links.length} links · ${def.events.length} events · ${def.duration}s</text>`);
  out.push('</svg>');
  return out.join('\n');
}

async function main(): Promise<void> {
  switch (cmd) {
    case 'generate': {
      const out = opt('out');
      const list = range(target);
      if (!out && list.length === 1) {
        console.log(JSON.stringify(loadLevel(list[0]!), null, 1));
        return;
      }
      const dir = out ?? 'levels';
      mkdirSync(dir, { recursive: true });
      for (const n of list) {
        const def = loadLevel(n);
        await Bun.write(join(dir, `${def.id.replace(':', '-')}.json`), JSON.stringify(def, null, 1));
      }
      console.log(`wrote ${list.length} level(s) to ${dir}`);
      return;
    }
    case 'edit': {
      const def = await levelFrom(target);
      const file = opt('out');
      if (!file) throw new Error('Specify an output file with --out.');
      let changed = 0;
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === '--out') { i++; continue; }
        if (rest[i] !== '--set') throw new Error('Use --set /path JSON-value for each edit.');
        const path = rest[++i];
        const encoded = rest[++i];
        if (!path?.startsWith('/') || encoded === undefined) throw new Error('Expected /path and JSON value.');
        const parts = path.slice(1).split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
        let parent: unknown = def;
        for (const [index, part] of parts.entries()) {
          if (!parent || typeof parent !== 'object' || !Object.hasOwn(parent, part) || (Array.isArray(parent) && !/^\d+$/.test(part))) {
            throw new Error(`Unknown level field ${path}`);
          }
          if (index === parts.length - 1) Reflect.set(parent, part, JSON.parse(encoded));
          else parent = Reflect.get(parent, part);
        }
        changed++;
      }
      if (!changed) throw new Error('Provide at least one --set edit.');
      const pack = exportPack({ id: 'editor-check', name: 'Draft', author: '', description: '', version: 1 }, [def]);
      const report = loadPack(pack, { quiet: true });
      if (!report.ok) throw new Error([...report.errors, ...report.levels.flatMap((l) => l.result.errors)].join('; '));
      const temporary = `${file}.${process.pid}.tmp`;
      try {
        await Bun.write(temporary, JSON.stringify(def, null, 1) + '\n');
        renameSync(temporary, file);
      } finally { rmSync(temporary, { force: true }); }
      console.log(`Saved ${changed} checked edit(s) to ${file}`);
      return;
    }
    case 'preview': {
      const def = await levelFrom(target);
      const file = opt('out') ?? `${def.id.replace(/[^A-Za-z0-9_-]/g, '-')}.svg`;
      await Bun.write(file, svg(def));
      console.log(`wrote ${file}`);
      return;
    }
    case 'validate': {
      if (!target) throw new Error('give a JSON file');
      const text = await Bun.file(target).text();
      const raw = JSON.parse(text) as { levels?: unknown };
      if (Array.isArray(raw.levels)) {
        const rep = loadPack(text, { quiet: true });
        for (const l of rep.levels) console.log(`${l.result.ok ? 'ok  ' : 'FAIL'} ${l.id} ${[...l.result.errors, ...l.result.warnings].join('; ')}`);
        console.log(rep.ok ? 'pack ok' : `pack rejected: ${rep.errors.join('; ')}`);
        process.exitCode = rep.ok ? 0 : 1;
      } else {
        const r = validateQuiet(raw as ScenarioDef);
        console.log(r.ok ? 'ok' : 'FAIL', [...r.errors, ...r.warnings].join('; '));
        process.exitCode = r.ok ? 0 : 1;
      }
      return;
    }
    case 'bot': {
      const def = await levelFrom(target);
      const expert = runBot(def);
      const casual = runBot(def, CASUAL);
      const idle = runBot(def, { apm: 0 });
      console.log(JSON.stringify({ expert, casual, idle }, null, 1));
      return;
    }
    case 'export': {
      const id = opt('id') ?? 'my-pack';
      const name = opt('name') ?? id;
      const defs = target?.endsWith('.json') ? [await levelFrom(target)] : range(target).map((n) => loadLevel(n));
      const json = exportPack({ id, name, author: opt('author') ?? 'unknown', version: Number(opt('version') ?? 1), description: opt('description') ?? '' }, defs);
      const checked = loadPack(json, { quiet: true });
      if (!checked.ok) throw new Error([...checked.errors, ...checked.levels.flatMap((l) => l.result.errors)].join('; '));
      const file = opt('out') ?? `${id}.json`;
      await Bun.write(file, json);
      console.log(`wrote ${defs.length} level(s) to ${file}`);
      return;
    }
    case 'import': {
      if (!target) throw new Error('give a pack file');
      const rep = loadPack(await Bun.file(target).text(), { quiet: true });
      console.log(`${rep.pack?.name ?? '?'} by ${rep.pack?.author ?? '?'}: ${rep.levels.length} level(s)`);
      for (const l of rep.levels) if (!l.result.ok) console.log(`  FAIL ${l.id}: ${l.result.errors.join('; ')}`);
      console.log(rep.ok ? 'accepted' : `rejected: ${rep.errors.join('; ')}`);
      process.exitCode = rep.ok ? 0 : 1;
      return;
    }
    case 'modes': {
      const selected = opt('keys');
      let keys: string[];
      if (selected !== undefined) {
        keys = selected.split(',');
      } else {
        const start = new Date(`${opt('start') ?? dayKey()}T12:00:00Z`).getTime();
        const days = Number(opt('days') ?? 30);
        const weeks = Number(opt('weeks') ?? 8);
        if (![days, weeks].every((n) => Number.isSafeInteger(n) && n >= 0)) throw new Error('Invalid date counts');
        keys = [
          ...Array.from({ length: days }, (_, i) => dayKey(new Date(start + i * 86400000))),
          ...Array.from({ length: weeks }, (_, i) => weekKey(new Date(start + i * 7 * 86400000))),
        ];
      }
      if (!keys.length || new Set(keys).size !== keys.length) throw new Error('Provide a nonempty list of unique date keys');
      const report = opt('report');
      if (report) writeFileSync(report, '');
      let bad = 0;
      for (const key of keys) {
        const weekly = key.includes('W');
        const plan = weekly ? weeklyPlan(key) : dailyPlan(key);
        const { def, mods } = weekly ? weeklyLevel(key) : dailyLevel(key);
        // The baseline excludes each twist's designed faults and penalties.
        // Play and intro-order checks include the exact published twists.
        const quiet = validateQuiet(def);
        const compatibility = checkModifiers(mods, def);
        const order = checkIntroOrder(applyModifierTransforms(def, mods), plan.n);
        const expert = runBot(def, { mods });
        const casual = runBot(def, { ...CASUAL, mods });
        const idle = runBot(def, { mods, apm: 0 });
        const problems = [...quiet.errors, ...compatibility.errors, ...order.map((o) => `${o.what} needs ${o.needs}`)];
        if (expert.status !== 'won') problems.push(`expert ${expert.status}`);
        if (idle.status !== 'lost') problems.push(`idle ${idle.status}`);
        if (problems.length) bad++;
        const row = { key, level: plan.n, mods, attempt: plan.attempt, intensity: plan.intensity, checked: plan.checked,
          quiet, compatibility, order, expert, casual, idle, problems };
        if (report) appendFileSync(report, JSON.stringify(row) + '\n');
        console.log(`${problems.length ? 'FAIL' : 'ok  '} ${def.id} n=${plan.n} [${mods.join(',')}] expert=${expert.status} casual=${casual.status} idle=${idle.status} ${problems.join('; ')}`);
      }
      console.log(`${keys.length - bad}/${keys.length} healthy shifts with an expert win and idle loss`);
      process.exitCode = bad ? 1 : 0;
      return;
    }
    default:
      console.log('usage: levels.ts <generate|edit|preview|validate|bot|export|import|modes> <level|range|file> [--out path]');
      process.exitCode = cmd ? 1 : 0;
  }
}

await main();
