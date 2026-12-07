/* Cache the complete build before switching versions, including the offline entry page. */
const PREFIX = 'entropy-' + self.registration.scope + '-';
const CACHE = PREFIX + '__CACHE__';
const FILES = __FILES__;
const assetURLs = new Set(FILES.map((p) => new URL(p, self.registration.scope).href));

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith(PREFIX) && key !== CACHE).map((key) => caches.delete(key)),
  )).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  url.search = '';
  url.hash = '';
  if (!assetURLs.has(url.href)) return;
  event.respondWith(caches.open(CACHE).then(async (cache) =>
    (await cache.match(url.href)) || fetch(event.request)));
});
