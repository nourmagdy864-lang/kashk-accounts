/* حساباتي — offline shell with self-updating cache */
const CACHE = 'kashk-v6';
const ASSETS = [
  './',
  './index.html',
  './style.css?v=6',
  './app.js?v=6',
  './manifest.webmanifest',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    // drop every older cache so a stale build can never come back
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
    // pages that are still running the previous build get reloaded onto this one
    try {
      const clients = await self.clients.matchAll({ type: 'window' });
      await Promise.all(clients.map(c => c.navigate(c.url).catch(() => {})));
    } catch (err) { }
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  const accept = req.headers.get('accept') || '';
  const isDoc = req.mode === 'navigate' || accept.indexOf('text/html') !== -1;
  const isCode = /\.(js|css)$/.test(url.pathname);

  // HTML, JS and CSS: network first, cache only as the offline fallback
  if (isDoc || isCode) {
    e.respondWith((async () => {
      try {
        const res = await fetch(req, { cache: 'no-store' });
        if (res && res.ok) {
          const copy = res.clone();
          const c = await caches.open(CACHE);
          c.put(req, copy);
        }
        return res;
      } catch (err) {
        const hit = await caches.match(req, { ignoreSearch: true });
        if (hit) return hit;
        const shell = await caches.match('./index.html');
        return shell || Response.error();
      }
    })());
    return;
  }

  // icons, manifest and other static files: cache first, refreshed in the background
  e.respondWith((async () => {
    const hit = await caches.match(req, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(req);
    if (res && res.ok) {
      const copy = res.clone();
      const c = await caches.open(CACHE);
      c.put(req, copy);
    }
    return res;
  })());
});
