import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { notificationWorkerCode } from '../notification-worker.build.ts';

type NotificationData = { url: string; memberId?: number };
type NotificationOptions = { body: string; data: NotificationData; tag?: string; icon?: string; badge?: string };
type EventName = 'push' | 'notificationclick';
type EventDetails = { data: { json: () => unknown } } | { notification: { data: NotificationData; close: () => void } };
type Listener = (event: EventDetails & { waitUntil: (work: Promise<unknown>) => void }) => void;

test('the notification worker displays and opens only the signed-in account’s app links', async () => {
  const worker = await notificationWorkerCode();
  const listeners = new Map<EventName, Listener>();
  const displayed: (NotificationOptions & { title: string })[] = [];
  const opened: string[] = [];
  const origin = 'https://crew.example';
  let session = 3;
  let status = 200;
  let offline = false;
  runInNewContext(worker, {
    AbortSignal,
    URL,
    fetch: async (path: string) => {
      assert.equal(path, '/api/notifications/session');
      if (offline) throw new TypeError('Network error');
      return { ok: status === 200, status, json: async () => ({ memberId: session }) };
    },
    self: {
      location: { origin },
      registration: { showNotification: async (title: string, options: NotificationOptions) => displayed.push({ title, ...options }) },
      clients: { matchAll: async () => [], openWindow: async (url: string) => opened.push(url) },
      addEventListener: (name: EventName, listener: Listener) => listeners.set(name, listener),
    },
  });
  async function deliver(name: EventName, details: EventDetails) {
    let work: Promise<unknown> | undefined;
    const listener = listeners.get(name);
    assert.ok(listener);
    listener({ ...details, waitUntil: promise => { work = promise; } });
    assert.ok(work);
    await work;
  }

  const payload = { title: 'Virtue Crew', body: 'You have a new direct message.', url: '/chat/dm/4', memberId: 3 };
  await deliver('push', { data: { json: () => payload } });
  await deliver('push', { data: { json: () => ({ ...payload, body: 'A meetup was canceled.', url: '/meetups' }) } });
  await deliver('push', { data: { json: () => ({ ...payload, body: 'A new announcement.', url: '/chat/announcements' }) } });
  await deliver('push', { data: { json: () => ({ ...payload, body: 'Open Virtue Crew to check for updates.', url: '/crew/my-reminders' }) } });
  await deliver('push', { data: { json: () => ({ ...payload, url: '/crew/my-reminders/1' }) } });
  await deliver('push', { data: { json: () => ({ ...payload, url: '//other.example/chat/dm/4' }) } });
  await deliver('push', { data: { json: () => ({ ...payload, memberId: 10 }) } });
  assert.equal(displayed.length, 4);
  assert.deepEqual([displayed[0].title, displayed[0].body], [payload.title, payload.body]);

  let closed = 0;
  const click = (data: NotificationData) => deliver('notificationclick', { notification: { data, close: () => { closed++; } } });
  await click(displayed[0].data);
  await click(displayed[1].data);
  await click(displayed[2].data);
  await click(displayed[3].data);
  await click({ ...displayed[0].data, url: 'https://other.example/chat/dm/4' });
  session = 10;
  await click(displayed[3].data);
  assert.equal(closed, 6);
  assert.deepEqual(opened, [`${origin}/chat/dm/4`, `${origin}/meetups`, `${origin}/chat/announcements`, `${origin}/crew/my-reminders`]);

  const privateUpdate = { title: 'Coffee Meetup', body: 'New details at 3 PM.', url: '/meetups/4', tag: 'meetup-4', memberId: 3 };
  status = 401;
  await deliver('push', { data: { json: () => privateUpdate } });
  assert.equal(displayed.length, 4);

  status = 500;
  await deliver('push', { data: { json: () => privateUpdate } });
  offline = true;
  await deliver('push', { data: { json: () => privateUpdate } });
  assert.equal(displayed.length, 6);
  for (const notification of displayed.slice(4)) {
    assert.equal(notification.title, 'Virtue Crew');
    assert.equal(notification.body, 'Open Virtue Crew to check for updates.');
    assert.equal(notification.tag, undefined);
    assert.equal(notification.data.url, '/');
    assert.equal(notification.data.memberId, undefined);
    await click(notification.data);
  }
  assert.deepEqual(opened.slice(4), [`${origin}/`, `${origin}/`]);
  status = 200;
  offline = false;
  session = 3;
  const spontaneous = '/meetups/anyone-free/42';
  await deliver('push', { data: { json: () => ({ ...payload, url: spontaneous }) } });
  await deliver('push', { data: { json: () => ({ ...payload, url: '/meetups/anyone-free/new' }) } });
  assert.equal(displayed.length, 7);
  await click(displayed[6].data);
  assert.equal(opened.at(-1), `${origin}${spontaneous}`);
  for (const notification of displayed) {
    assert.equal(notification.icon, '/icons/virtue-crew-starburst-192.png');
    assert.equal(notification.badge, '/icons/virtue-crew-badge-96.png');
  }
});

test('the notification badge is a transparent monochrome 96px starburst', async () => {
  const { data, info } = await sharp(fileURLToPath(new URL('../public/icons/virtue-crew-badge-96.png', import.meta.url)))
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 96);
  assert.equal(info.height, 96);
  let visible = 0;
  let transparent = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) transparent++;
    else {
      visible++;
      assert.deepEqual([...data.subarray(i, i + 3)], [255, 255, 255]);
    }
  }
  assert.ok(visible > 500 && transparent > 500);
});
