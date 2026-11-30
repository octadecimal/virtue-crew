const icon = '/icons/virtue-crew-192.png';
const notificationPath = /^\/(?:chat(?:\/dm\/[1-9][0-9]*)?|meetups(?:\/[1-9][0-9]*)?)$/;

async function notificationMember() {
  try {
    const response = await fetch('/api/notifications/session', {
      cache: 'no-store', signal: AbortSignal.timeout?.(3000),
    });
    if (response.status === 401 || response.status === 403) return null;
    if (response.ok) return (await response.json()).memberId;
  } catch {
    // The browser still expects a visible notification when the network is unavailable.
  }
}

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    const { title, body, url, tag, memberId } = event.data?.json() ?? {};
    if (!Number.isSafeInteger(memberId) || typeof url !== 'string' || !notificationPath.test(url)) return;
    const currentMember = await notificationMember();
    if (currentMember === undefined) {
      await self.registration.showNotification('Virtue Crew', {
        body: 'Open Virtue Crew to check for updates.', icon, data: { url: '/' },
      });
    } else if (currentMember === memberId) {
      await self.registration.showNotification(title, { body, tag, icon, data: { url, memberId } });
    }
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const { url, memberId } = event.notification.data ?? {};
    if (url !== '/' && (typeof url !== 'string' || !notificationPath.test(url)
      || !Number.isSafeInteger(memberId) || await notificationMember() !== memberId)) return;
    const destination = new URL(url, self.location.origin).href;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const current = windows.find(client => client.url === destination);
    if (current) return current.focus();
    const app = windows.find(client => new URL(client.url).origin === self.location.origin);
    const opened = await app?.navigate(destination).catch(() => null);
    return opened ? opened.focus() : self.clients.openWindow(destination);
  })());
});
