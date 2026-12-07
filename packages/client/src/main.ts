import { mount } from './app.ts';
import { save } from './store.ts';

const app = mount();
// exposed for browser automation tests and debugging
(window as unknown as { entropy: unknown }).entropy = { app, save };
// developer spectator control (only with ?dev=1)
const spectatorApi = app.spectatorApi();
if (spectatorApi) window.__spectator = spectatorApi;

// Offline support for the installable web app. The dev server has no sw.js,
// so registration fails quietly there; the Android build ships its files in
// the APK and does not need a service worker.
const native = 'Capacitor' in window;
const secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
if ('serviceWorker' in navigator && secure && !native && !location.search.includes('nosw')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
