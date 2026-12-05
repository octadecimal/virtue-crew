import { coordinateChatSound, validChatSoundId } from '../src/chat-sound-receipts';

const icon = '/icons/virtue-crew-starburst-192.png';
const badge = '/icons/virtue-crew-badge-96.png';
const notificationPath = /^\/(?:chat(?:\/(?:announcements|dm\/[1-9][0-9]*))?|meetups(?:\/(?:anyone-free\/)?[1-9][0-9]*)?|crew\/my-reminders)$/;
const worker = self as ServiceWorkerGlobalScope & typeof self;

type NotificationData = { url?: unknown; memberId?: unknown };
type PushData = NotificationData & { title?: unknown; body?: unknown; tag?: unknown; soundId?: unknown };

async function notificationMember() {
  try {
    const response = await fetch('/api/notifications/session', {
      cache: 'no-store', signal: AbortSignal.timeout?.(3000),
    });
    if (response.status === 401 || response.status === 403) return null;
    if (response.ok) {
      const session: NotificationData | null = await response.json();
      if (typeof session?.memberId === 'number') return session.memberId;
    }
  } catch {
    // The browser still expects a visible notification when the network is unavailable.
  }
}

worker.addEventListener('push', event => {
  event.waitUntil((async () => {
    const { title, body, url, tag, memberId, soundId }: PushData = event.data?.json() ?? {};
    if (typeof memberId !== 'number' || !Number.isSafeInteger(memberId) || typeof url !== 'string' || notificationPath.exec(url)?.[0] !== url) return;
    const currentMember = await notificationMember();
    const silent = (currentMember === undefined || currentMember === memberId) && validChatSoundId(soundId)
      ? await coordinateChatSound(memberId, soundId).catch(() => false)
      : false;
    if (currentMember === undefined) {
      await worker.registration.showNotification('Virtue Crew', {
        ...(silent ? { silent: true } : {}),
        body: 'Open Virtue Crew to check for updates.', icon, badge, data: { url: '/' },
      });
    } else if (currentMember === memberId && typeof title === 'string') {
      await worker.registration.showNotification(title, {
        ...(silent ? { silent: true } : {}),
        body: typeof body === 'string' ? body : undefined, tag: typeof tag === 'string' ? tag : undefined,
        icon, badge, data: { url, memberId },
      });
    }
  })());
});

worker.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const { url, memberId }: NotificationData = event.notification.data ?? {};
    if (url !== '/' && (typeof url !== 'string' || notificationPath.exec(url)?.[0] !== url
      || typeof memberId !== 'number' || !Number.isSafeInteger(memberId) || await notificationMember() !== memberId)) return;
    const destination = new URL(url, worker.location.origin).href;
    const windows = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const current = windows.find(client => client.url === destination);
    if (current) return current.focus();
    const app = windows.find(client => new URL(client.url).origin === worker.location.origin);
    const opened = await app?.navigate(destination).catch(() => null);
    return opened ? opened.focus() : worker.clients.openWindow(destination);
  })());
});
