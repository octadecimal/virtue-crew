import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('the notification worker displays and opens only the signed-in account’s app links', async () => {
  const worker = readFileSync(new URL('../public/notification-worker.js', import.meta.url), 'utf8');
  const listeners = new Map();
  const displayed = [];
  const opened = [];
  const origin = 'https://crew.example';
  let session = 3;
  let status = 200;
  let offline = false;
  runInNewContext(worker, {
    AbortSignal,
    URL,
    fetch: async path => {
      assert.equal(path, '/api/notifications/session');
      if (offline) throw new TypeError('Network error');
      return { ok: status === 200, status, json: async () => ({ memberId: session }) };
    },
    self: {
      location: { origin },
      registration: { showNotification: async (title, { body, data, tag }) => displayed.push({ title, body, data, tag }) },
      clients: { matchAll: async () => [], openWindow: async url => opened.push(url) },
      addEventListener: (name, listener) => listeners.set(name, listener),
    },
  });
  async function deliver(name, details) {
    let work;
    listeners.get(name)({ ...details, waitUntil: promise => { work = promise; } });
    await work;
  }

  const payload = { title: 'Virtue Crew', body: 'You have a new direct message.', url: '/chat/dm/4', memberId: 3 };
  await deliver('push', { data: { json: () => payload } });
  await deliver('push', { data: { json: () => ({ ...payload, body: 'A meetup was canceled.', url: '/meetups' }) } });
  await deliver('push', { data: { json: () => ({ ...payload, url: '//other.example/chat/dm/4' }) } });
  await deliver('push', { data: { json: () => ({ ...payload, memberId: 10 }) } });
  assert.equal(displayed.length, 2);
  assert.deepEqual([displayed[0].title, displayed[0].body], [payload.title, payload.body]);

  let closed = 0;
  const click = (data) => deliver('notificationclick', { notification: { data, close: () => { closed++; } } });
  await click(displayed[0].data);
  await click(displayed[1].data);
  await click({ ...displayed[0].data, url: 'https://other.example/chat/dm/4' });
  session = 10;
  await click(displayed[0].data);
  assert.equal(closed, 4);
  assert.deepEqual(opened, [`${origin}/chat/dm/4`, `${origin}/meetups`]);

  const privateUpdate = { title: 'Coffee Meetup', body: 'New details at 3 PM.', url: '/meetups/4', tag: 'meetup-4', memberId: 3 };
  status = 401;
  await deliver('push', { data: { json: () => privateUpdate } });
  assert.equal(displayed.length, 2);

  status = 500;
  await deliver('push', { data: { json: () => privateUpdate } });
  offline = true;
  await deliver('push', { data: { json: () => privateUpdate } });
  assert.equal(displayed.length, 4);
  for (const notification of displayed.slice(2)) {
    assert.equal(notification.title, 'Virtue Crew');
    assert.equal(notification.body, 'Open Virtue Crew to check for updates.');
    assert.equal(notification.tag, undefined);
    assert.equal(notification.data.url, '/');
    assert.equal(notification.data.memberId, undefined);
    await click(notification.data);
  }
  assert.deepEqual(opened.slice(2), [`${origin}/`, `${origin}/`]);
});
