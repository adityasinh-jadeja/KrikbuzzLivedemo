// Runs in the background: it opens the page without a signal, and shows wicket alerts when the site is closed.
// It keeps the page itself, never the scores: those are kept by the page (src/saved.ts), with their time.
const PAGE = 'krikbuzz-page';
const SLOW_MS = 4000;

const listed = (text) => [...new Set(text.match(/\/assets\/[\w.-]+/g) ?? [])];

/** Keeps a page only once every file it needs is kept too, then drops the files of the version before. */
async function keepPage(response) {
  const cache = await caches.open(PAGE);
  const files = listed(await response.clone().text());
  const get = async (file) => {
    const kept = await cache.match(file, { ignoreVary: true });
    if (kept) return kept;
    const fresh = await fetch(file);
    if (!fresh.ok) throw new Error(`${file}: ${fresh.status}`);
    await cache.put(file, fresh.clone());
    return fresh;
  };
  for (const file of [...files]) {
    const body = await get(file);
    if (file.endsWith('.css')) files.push(...listed(await body.clone().text()).filter((f) => f.includes('-latin-standard-')));
  }
  await Promise.all(files.map(get));
  await cache.put('/', response);
  for (const old of await cache.keys()) {
    const { pathname } = new URL(old.url);
    if (pathname.startsWith('/assets/') && !files.includes(pathname)) await cache.delete(old);
  }
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(fetch('/', { cache: 'no-cache' }).then((page) => (page.ok ? keepPage(page) : undefined)).catch(() => {}));
});
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && url.pathname === '/') {
    // The newest page if the server answers in time, else the kept one.
    const fresh = fetch(request);
    event.waitUntil(fresh.then((page) => (page.ok ? keepPage(page.clone()) : undefined)).catch(() => {}));
    event.respondWith((async () => {
      const kept = await caches.match('/', { cacheName: PAGE, ignoreVary: true });
      if (!kept) return fresh;
      const slow = new Promise((done) => setTimeout(done, SLOW_MS));
      const page = await Promise.race([fresh.catch(() => undefined), slow]);
      return page?.ok ? page : kept;
    })());
  } else if (url.pathname.startsWith('/assets/')) {
    // These names change with their contents, so a kept copy is always right.
    event.respondWith(caches.match(request, { cacheName: PAGE, ignoreVary: true }).then((kept) => kept ?? fetch(request)));
  }
});

const ICON = '/icon-192.png';

self.addEventListener('push', (event) => {
  let message;
  try { message = event.data.json(); } catch { message = {}; }
  event.waitUntil(self.registration.showNotification(message.title || 'Krikbuzz Live', {
    body: message.body || 'Open the match for the latest score.',
    icon: ICON,
    tag: 'match', // a new wicket replaces the last one instead of piling up
    renotify: true,
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (pages.length) await pages[0].focus();
    else await self.clients.openWindow('/');
  })());
});
