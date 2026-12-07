/** Settings screen. Every change applies immediately and is saved. */
import { h } from './dom.ts';
import { save, commit, exportSave, importSave } from '../store.ts';
import { audio } from '../audio.ts';
import { cloud } from '../sync.ts';

export function settingsScreen(onBack: () => void, onChange: () => void): HTMLElement {
  const s = save().settings;
  const changed = () => {
    commit();
    audio.setVolumes(s.volumes);
    audio.setMuted(s.muted);
    onChange();
  };
  const slider = (label: string, get: () => number, set: (v: number) => void, min = 0, max = 1, step = 0.05, fmt = (v: number) => `${Math.round(v * 100)}`) => {
    const val = h('span', { class: 'val' }, fmt(get()));
    const id = `s-${label.replace(/\W/g, '')}`;
    const input = h('input', { id, type: 'range', min: String(min), max: String(max), step: String(step), value: String(get()) }) as HTMLInputElement;
    input.addEventListener('input', () => {
      set(Number(input.value));
      val.textContent = fmt(get());
      changed();
    });
    input.addEventListener('change', () => audio.click());
    return h('div', { class: 'field' }, h('label', { for: id }, label), input, val);
  };
  const toggle = (label: string, get: () => boolean, set: (v: boolean) => void, note?: string) => {
    const id = `t-${label.replace(/\W/g, '')}`;
    const input = h('input', { id, type: 'checkbox' }) as HTMLInputElement;
    input.checked = get();
    input.addEventListener('change', () => {
      set(input.checked);
      audio.click();
      changed();
    });
    return h('div', null, h('div', { class: 'field' }, h('label', { for: id }, label), input), note ? h('div', { class: 'note' }, note) : null);
  };
  const select = <T extends string>(label: string, options: [T, string][], get: () => T, set: (v: T) => void) => {
    const id = `sel-${label.replace(/\W/g, '')}`;
    const el = h('select', { id }, ...options.map(([v, t]) => h('option', { value: v }, t))) as HTMLSelectElement;
    el.value = get();
    el.addEventListener('change', () => {
      set(el.value as T);
      changed();
    });
    return h('div', { class: 'field' }, h('label', { for: id }, label), el);
  };
  const nameInput = h('input', { type: 'text', maxlength: '24', value: save().name, 'aria-label': 'Operator name' }) as HTMLInputElement;
  nameInput.addEventListener('change', () => {
    const v = nameInput.value.trim().slice(0, 24);
    if (v) save().name = v;
    commit();
  });
  const serverInput = h('input', { type: 'text', placeholder: 'https://example.com', value: s.server, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', 'aria-label': 'Server address' }) as HTMLInputElement;
  const syncStatus = h('div', { class: 'note', role: 'status', 'aria-live': 'polite' }, cloud.status || (s.server ? 'Not synced yet' : 'No server set'));
  const offStatus = cloud.onStatus((t) => {
    if (!syncStatus.isConnected) return offStatus();
    syncStatus.textContent = t;
  });
  serverInput.addEventListener('change', () => {
    s.server = serverInput.value.trim();
    changed();
    syncStatus.textContent = s.server ? 'Not synced yet' : 'No server set';
    void cloud.start();
  });
  const linkOut = h('input', { type: 'text', readonly: true, class: 'link-out', 'aria-label': 'Link code', style: 'display:none' }) as HTMLInputElement;
  const linkIn = h('input', { type: 'text', placeholder: 'E1L-…', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Link code to use' }) as HTMLInputElement;
  const copyLink = h('button', { class: 'btn', onclick: async () => {
    if (!s.server.trim()) return void (syncStatus.textContent = 'Set a server address first');
    const code = await cloud.linkCode();
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      syncStatus.textContent = 'Link code copied';
    } catch {
      linkOut.value = code;
      linkOut.style.display = '';
      linkOut.select();
      syncStatus.textContent = 'Select and copy the link code';
    }
  } }, 'Copy link code');
  const useLink = h('button', { class: 'btn', onclick: async () => {
    if (!s.server.trim()) return void (syncStatus.textContent = 'Set a server address first');
    if (await cloud.useLinkCode(linkIn.value)) {
      linkIn.value = '';
      onChange();
    }
  } }, 'Use a link code');
  const sysReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const io = h('textarea', { rows: '3', style: 'width:100%;background:#0b1024;color:#e8f1ff;border:1px solid rgba(140,170,255,.36);border-radius:8px;font:12px monospace', 'aria-label': 'Save data' }) as HTMLTextAreaElement;
  return h('div', { class: 'screen opaque' },
    h('div', { class: 'screen-head' }, h('button', { class: 'btn', onclick: onBack }, '← Back'), h('h1', null, 'Settings')),
    h('div', { class: 'settings' },
      h('section', { class: 'panel' }, h('h2', null, 'Sound'),
        toggle('Mute everything', () => s.muted, (v) => (s.muted = v)),
        slider('Master', () => s.volumes.master, (v) => (s.volumes.master = v)),
        slider('Effects', () => s.volumes.sfx, (v) => (s.volumes.sfx = v)),
        slider('Alerts', () => s.volumes.alerts, (v) => (s.volumes.alerts = v)),
        slider('Ambience', () => s.volumes.ambience, (v) => (s.volumes.ambience = v)),
        slider('Interface', () => s.volumes.ui, (v) => (s.volumes.ui = v)),
      ),
      h('section', { class: 'panel' }, h('h2', null, 'Accessibility'),
        toggle('Reduce motion', () => s.reducedMotion ?? sysReduced, (v) => (s.reducedMotion = v), 'Stops pulsing, particles, screen shake and camera flights.'),
        toggle('Colour-blind palette', () => s.colorblind, (v) => (s.colorblind = v), 'Uses a palette that stays distinct with common colour-vision deficiencies. Status shapes (▲ ✕ ◆) are always shown.'),
        slider('Text size', () => s.textScale, (v) => (s.textScale = v), 0.8, 1.6, 0.05, (v) => `${Math.round(v * 100)}%`),
        toggle('Screen shake', () => s.screenShake, (v) => (s.screenShake = v)),
        toggle('Vibration', () => s.haptics, (v) => (s.haptics = v), 'On devices that support it.'),
      ),
      h('section', { class: 'panel' }, h('h2', null, 'Gameplay'),
        select('Diagnosis hints', [['auto', 'Level default'], ['full', 'Show root causes'], ['partial', 'Only for the selection'], ['none', 'Off']], () => s.hints, (v) => (s.hints = v)),
        toggle('Show frame rate', () => s.showFps, (v) => (s.showFps = v)),
      ),
      h('section', { class: 'panel' }, h('h2', null, 'Multiplayer and sync'),
        h('div', { class: 'field' }, h('label', null, 'Server address'), serverInput),
        toggle('Cloud sync', () => s.cloudSync, (v) => { s.cloudSync = v; if (v) void cloud.start(); }, 'Keeps your progress on the server and merges it with other devices that use the same link code. Needs a server address.'),
        syncStatus,
        h('div', { class: 'row-buttons', style: 'justify-content:flex-start;margin-top:8px' }, copyLink),
        linkOut,
        h('div', { class: 'field' }, h('label', null, 'Link code'), linkIn, useLink),
      ),
      h('section', { class: 'panel' }, h('h2', null, 'Profile'),
        h('div', { class: 'field' }, h('label', null, 'Operator name'), nameInput),
        h('div', { class: 'note' }, 'No account needed. Progress is stored on this device. Export it here to move it by hand, or turn on cloud sync under Multiplayer and sync.'),
        h('div', { class: 'row-buttons', style: 'justify-content:flex-start;margin-top:8px' },
          h('button', { class: 'btn', onclick: () => { io.value = exportSave(); io.select(); } }, 'Export'),
          h('button', { class: 'btn', onclick: () => { if (io.value.trim() && importSave(io.value.trim())) { io.value = 'Imported.'; onChange(); } else io.value = 'That does not look like a save.'; } }, 'Import'),
        ),
        h('div', { style: 'margin-top:8px' }, io),
      ),
    ),
  );
}
