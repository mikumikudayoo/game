/** SQLite storage: accounts, cloud saves and verified results. */
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** Applied in order; the index + 1 is the schema version. Append only, never edit. */
export const MIGRATIONS: string[] = [
  `CREATE TABLE players (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     token_hash TEXT NOT NULL,
     created INTEGER NOT NULL
   );
   CREATE TABLE saves (
     player_id TEXT PRIMARY KEY REFERENCES players(id),
     data TEXT NOT NULL,
     updated INTEGER NOT NULL
   );
   CREATE TABLE results (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     scenario_id TEXT NOT NULL,
     player_id TEXT NOT NULL,
     name TEXT NOT NULL,
     score INTEGER NOT NULL,
     status TEXT NOT NULL,
     time REAL NOT NULL,
     mods TEXT NOT NULL,
     ticks INTEGER NOT NULL,
     replay TEXT NOT NULL,
     verified INTEGER NOT NULL,
     created INTEGER NOT NULL
   );
   CREATE INDEX results_scenario_score ON results (scenario_id, score);`,
  `CREATE INDEX results_category ON results (scenario_id, mods, verified, player_id, score DESC, id);`,
];

export function openDb(path = process.env.ENTROPY_DB ?? 'data/entropy.sqlite'): Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}

/** Apply pending migrations, each in its own transaction. Returns the schema version. */
export function migrate(db: Database): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.query('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null };
  let version = row.v ?? 0;
  for (; version < MIGRATIONS.length; version++) {
    const sql = MIGRATIONS[version]!;
    const next = version + 1;
    db.transaction(() => {
      db.exec(sql);
      db.query('INSERT INTO schema_version (version) VALUES (?)').run(next);
    })();
  }
  return version;
}

export function hashToken(token: string): string {
  return new Bun.CryptoHasher('sha256').update(token).digest('hex');
}

export function newToken(): string {
  const a = new Uint8Array(32);
  crypto.getRandomValues(a);
  return Buffer.from(a).toString('base64url');
}

/** Constant-time comparison of two strings of equal length. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function checkToken(db: Database, playerId: string, token: string): boolean {
  const row = db.query('SELECT token_hash FROM players WHERE id = ?').get(playerId) as { token_hash: string } | null;
  const h = hashToken(token);
  return row ? safeEqual(row.token_hash, h) : false;
}
