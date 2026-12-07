import { PACK_LIMITS, type LevelPack } from '@entropy/procgen';
import { h } from './ui/dom.ts';
import type { ScenarioDef } from '@entropy/engine';

const storeName = 'packs';

async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('entropy.community', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readPacks(): Promise<LevelPack[]> {
  const db = await database();
  try {
    return await new Promise<LevelPack[]>((resolve, reject) => {
      const request = db.transaction(storeName).objectStore(storeName).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function communityScenario(id: string): Promise<ScenarioDef | null> {
  if (!id.startsWith('pack-')) return null;
  const packs = await readPacks();
  return packs.flatMap((p) => p.levels).find((s) => s.id === id) ?? null;
}

async function installPack(pack: LevelPack): Promise<void> {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const request = store.get(pack.id);
      let reason = '';
      request.onsuccess = () => {
        const prior: LevelPack | undefined = request.result;
        if (prior && (prior.version > pack.version || (prior.version === pack.version && JSON.stringify(prior) !== JSON.stringify(pack)))) {
          reason = 'This pack ID already belongs to the same or a newer version. Increase the pack version to update it.';
          tx.abort();
        } else store.put(pack);
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error(reason || 'The device could not store this pack.'));
      tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
}

async function validateFile(file: File): Promise<LevelPack> {
  if (file.size > PACK_LIMITS.bytes) throw new Error('Choose a pack of 4 MB or less.');
  const source = await file.text();
  const worker = new Worker('./pack-worker.js', { type: 'module' });
  try {
    return await new Promise<LevelPack>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<{ pack?: LevelPack; error?: string }>) => {
        if (e.data.pack) resolve(e.data.pack);
        else reject(new Error(e.data.error || 'Invalid pack.'));
      };
      worker.onerror = () => reject(new Error('The pack validator could not load.'));
      worker.postMessage(source);
    });
  } finally { worker.terminate(); }
}

export function communityScreen(back: () => void, play: (def: ScenarioDef) => void): HTMLElement {
  const list = h('div', { class: 'grid' });
  const status = h('p', { class: 'note', role: 'status' });
  const refresh = async () => {
    const packs = await readPacks();
    list.replaceChildren(...packs.map((pack) =>
      h('section', { class: 'panel card' }, h('h3', null, pack.name),
        h('p', { class: 'note' }, `${pack.author} · v${pack.version}`), pack.description ? h('p', null, pack.description) : null,
        ...pack.levels.map((level) => h('button', { class: 'btn', onclick: () => play(level) }, level.title)))));
  };
  const input = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Choose a community level pack' });
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    input.disabled = true;
    status.textContent = 'Checking the levels and running each map without incidents…';
    try {
      const pack = await validateFile(file);
      await installPack(pack);
      await refresh();
      status.textContent = `Installed ${pack.name} · ${pack.levels.length} levels available offline.`;
    } catch (error) { status.textContent = (error as Error).message; }
    finally { input.disabled = false; input.value = ''; }
  };
  void refresh().catch(() => { status.textContent = 'Device storage is unavailable.'; });
  return h('div', { class: 'screen' },
    h('div', { class: 'screen-head' }, h('button', { class: 'btn', onclick: back }, '← Modes'), h('h1', null, 'Community packs')),
    h('div', { class: 'screen-body' }, h('section', { class: 'panel card' }, input, status), list));
}
