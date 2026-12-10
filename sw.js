const scope = new URL(self.registration.scope);
const cachePrefix = 'chirp-lab:' + scope.pathname + ':';
const cacheName = cachePrefix + '__CHIRP_BUILD__';
const files = [
  'index.html', 'style.css', 'app.mjs', 'signal.mjs',
  'capture.mjs', 'plot.mjs', 'i18n.mjs', 'voices.mjs', 'icon.svg',
  'fonts/audiowide-latin.woff2', 'fonts/jetbrains-mono-latin.woff2',
];
const assetURLs = new Set(files.map(file => new URL(file, scope).href));
const indexURL = new URL('index.html', scope);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([...assetURLs].map(url => new Request(url, { cache: 'reload' })));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const isEntry = event.request.mode === 'navigate' && url.origin === scope.origin &&
    (url.pathname === scope.pathname || url.pathname === indexURL.pathname);
  if (!isEntry && !assetURLs.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(isEntry ? indexURL.href : url.href) ?? fetch(event.request);
  })());
});
