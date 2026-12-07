/**
 * Local persistence. The save lives in localStorage (works in browsers, the
 * installed PWA and the Capacitor WebView). Writes are debounced.
 */
import { loadSave, type SaveData, type LevelRecord } from '@entropy/protocol';

const KEY = 'entropy.save';
let data: SaveData | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(s: SaveData) => void>();

export function save(): SaveData {
  if (!data) {
    let raw: unknown = null;
    try {
      const txt = localStorage.getItem(KEY);
      raw = txt ? JSON.parse(txt) : null;
    } catch {
      raw = null;
    }
    data = loadSave(raw);
  }
  return data;
}

export function commit(now = false): void {
  const s = save();
  s.updated = Date.now();
  for (const l of listeners) l(s);
  if (timer) clearTimeout(timer);
  const write = () => {
    timer = null;
    try {
      localStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      // storage full or blocked (private mode): keep playing from memory
    }
  };
  if (now) write();
  else timer = setTimeout(write, 300);
}

export function replaceSave(s: SaveData): void {
  data = s;
  commit(true);
}

export function onSave(fn: (s: SaveData) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function record(id: string): LevelRecord {
  const s = save();
  let r = s.progress[id];
  if (!r) {
    r = { best: 0, stars: 0, wins: 0, plays: 0, byMods: {} };
    s.progress[id] = r;
  }
  return r;
}

export function exportSave(): string {
  return JSON.stringify(save());
}

export function importSave(text: string): boolean {
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    if (!parsed.progress || typeof parsed.progress !== 'object' || Array.isArray(parsed.progress)) return false;
    replaceSave(loadSave(parsed));
    return true;
  } catch {
    return false;
  }
}
