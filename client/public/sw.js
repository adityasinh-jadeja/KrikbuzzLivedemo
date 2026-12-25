// Runs in the background, so wicket alerts arrive even when the site is closed.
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
