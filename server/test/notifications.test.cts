import type { Request } from 'express';
import type { MigrationInterface } from 'typeorm';
import type { Headers as PushHeaders } from 'web-push';
import type { NotificationCategory, NotificationPayload } from '../src/notifications.js';

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { createECDH, randomBytes }: typeof import('node:crypto') = require('node:crypto');
const { mkdtemp, mkdtempDisposable, rm, writeFile }: typeof import('node:fs/promises') = require('node:fs/promises');
const { tmpdir }: typeof import('node:os') = require('node:os');
const { join }: typeof import('node:path') = require('node:path');
const { test }: typeof import('node:test') = require('node:test');
const { GoogleAuth }: typeof import('google-auth-library') = require('google-auth-library');
const { DataSource }: typeof import('typeorm') = require('typeorm');
const { Accounts, AuthController }: typeof import('../src/auth.js') = require('../dist/auth.js');
const { hashPassword, newToken, tokenHash }: typeof import('../src/credentials.js') = require('../dist/credentials.js');
const { Database, openDatabase }: typeof import('../src/database.js') = require('../dist/database.js');
const { createApp }: typeof import('../src/main.js') = require('../dist/main.js');
const migrations: typeof import('../src/migration.js') = require('../dist/migration.js');
const { Notifications, queueGlobalChatNotification, queueNotification }: typeof import('../src/notifications.js') = require('../dist/notifications.js');

type DeliveryRequest = { body: Uint8Array; headers: PushHeaders; redirect: RequestRedirect };

const defaultTiming = { quietHours: null, snoozeUntil: null, checkinTimes: ['08:30', '18:30'] };
const defaultStatus = (categories: NotificationCategory[]) => ({ categories, timing: defaultTiming });

function subscription(token: string, path = 'wp') {
  const ecdh = createECDH('prime256v1');
  return {
    endpoint: `https://fcm.googleapis.com/${path}/${token}`,
    keys: { p256dh: ecdh.generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
}

async function seed(db: InstanceType<typeof Database>, ids = [1, 2]) {
  const tokens = ids.map(() => newToken());
  await db.run(async tx => {
    const columns = await tx.query<{ name: string }[]>('PRAGMA table_info(members)');
    for (const [i, id] of ids.entries()) {
      await tx.query('INSERT INTO members(id, username, password_hash, display_name) VALUES (?, ?, ?, ?)',
        [id, `member-${id}`, '', `Member ${id}`]);
      if (columns.some(column => column.name === 'accepted_terms_version')) {
        await tx.query('UPDATE members SET accepted_terms_version = ?, terms_accepted_at = 1 WHERE id = ?', ['2026-12-04', id]);
      }
      await tx.query('INSERT INTO sessions(token_hash, member_id, expires_at) VALUES (?, ?, ?)',
        [tokenHash(tokens[i]), id, Date.now() + 3_600_000]);
    }
  });
  return tokens;
}

test('push settings are opt-in, account and device scoped, and removed on logout', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-push-'));
  const path = join(directory, 'push.sqlite');
  const db = await openDatabase(path);
  const [first, second] = await seed(db);
  await db.onApplicationShutdown();
  const app = await createApp(path);
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  const request = async (route: string, token: string, body?: unknown, memberId = '1', method = body ? 'POST' : 'GET') => {
    const response = await fetch(`${origin}/api/${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json', Origin: origin, Cookie: `virtue_session=${token}`,
        'X-Notification-Member-Id': memberId,
      },
      body: JSON.stringify(body),
    });
    const data: unknown = response.status === 204 ? undefined : await response.json();
    return { status: response.status, data };
  };

  const key = await request('notifications/key', first);
  assert.equal(key.status, 200);
  assert.ok(key.data && typeof key.data === 'object');
  assert.deepEqual(Object.keys(key.data), ['publicKey']);
  assert.ok('publicKey' in key.data && typeof key.data.publicKey === 'string');
  assert.equal(Buffer.from(key.data.publicKey, 'base64url').length, 65);
  assert.deepEqual((await request('notifications/session', first)).data, { memberId: 1 });
  const device = subscription('device-one');
  const options = { subscription: device, category: 'direct', enabled: true };
  const status = { endpoint: device.endpoint };
  assert.deepEqual((await request('notifications/status', first, status)).data, { categories: [] });
  assert.equal((await request('notifications/preferences', first, { ...options,
    subscription: { ...device, endpoint: 'https://fcm.googleapis.com.example/wp/device-one' },
  })).status, 400);
  assert.equal((await request('notifications/preferences', first, options, '2')).status, 409);
  assert.deepEqual((await request('notifications/preferences', first, options)).data, defaultStatus(['direct']));
  assert.deepEqual((await request('notifications/status', first, status)).data, defaultStatus(['direct']));
  const setCategory = (category: NotificationCategory | 'all', enabled: boolean) =>
    request('notifications/preferences', first, { ...options, category, enabled });
  assert.deepEqual((await setCategory('proposal', true)).data, defaultStatus(['direct', 'proposal']));
  assert.deepEqual((await setCategory('direct', false)).data, defaultStatus(['proposal']));
  // A tab holding the earlier settings can enable Crew chat without restoring Direct messages.
  assert.deepEqual((await setCategory('crew', true)).data, defaultStatus(['crew', 'proposal']));
  assert.deepEqual((await setCategory('announcements', true)).data, defaultStatus(['crew', 'announcements', 'proposal']));
  assert.deepEqual((await setCategory('announcements', false)).data, defaultStatus(['crew', 'proposal']));
  assert.deepEqual((await request('notifications/status', first, status)).data, defaultStatus(['crew', 'proposal']));
  assert.deepEqual(await setCategory('mention', true), { status: 200, data: defaultStatus(['crew', 'mention', 'proposal']) });
  assert.deepEqual((await setCategory('crew', false)).data, defaultStatus(['mention', 'proposal']));
  assert.deepEqual((await request('notifications/status', first, status)).data, defaultStatus(['mention', 'proposal']));
  assert.deepEqual((await setCategory('mention', false)).data, defaultStatus(['proposal']));
  assert.deepEqual((await request('notifications/preferences', first, { subscription: device, category: 'reaction', enabled: true })).data, defaultStatus(['reaction', 'proposal']));
  assert.deepEqual((await request('notifications/preferences', first, { subscription: device, category: 'reaction', enabled: false })).data, defaultStatus(['proposal']));
  assert.deepEqual((await request('notifications/status', first, { endpoint: subscription('device-two').endpoint })).data,
    { categories: [] });
  assert.deepEqual((await request('notifications/status', second, status)).data, { categories: [], occupied: true });
  assert.equal((await request('notifications/preferences', second, options, '2')).status, 409);
  const bulk = { ...options, category: 'all' };
  const allCategories: NotificationCategory[] = ['direct', 'crew', 'announcements', 'mention', 'reaction', 'invitation', 'proposal', 'confirmed', 'rsvp', 'reminder', 'checkin', 'connection-reminder'];
  for (const timeZone of ['+05:45', 'Unknown/Zone', null]) {
    assert.equal((await request('notifications/preferences', first, { ...bulk, timeZone })).status, 400);
  }
  assert.equal((await request('notifications/preferences', first, { ...bulk, enabled: 'true' })).status, 400);
  assert.equal((await request('notifications/preferences', first, bulk, '2')).status, 409);
  assert.equal((await request('notifications/preferences', second, { ...bulk, enabled: false }, '2')).status, 409);
  assert.deepEqual(await request('notifications/preferences', first, { ...bulk, timeZone: 'America/Chicago' }),
    { status: 200, data: defaultStatus(allCategories) });
  assert.deepEqual((await request('notifications/status', first, status)).data, defaultStatus(allCategories));
  const appDb = app.get<InstanceType<typeof Database>>(Database);
  assert.deepEqual(await setCategory('all', true), { status: 200, data: defaultStatus(allCategories) });
  assert.deepEqual(await appDb.run(tx => tx.query('SELECT time_zone FROM push_subscriptions')), [{ time_zone: 'America/Chicago' }]);
  const reportZone = (timeZone: string, token = first, memberId = '1') => fetch(`${origin}/api/auth/activity`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: `virtue_session=${token}`, 'X-Activity-Member-Id': memberId, 'X-Notification-Time-Zone': timeZone },
  });
  assert.equal((await reportZone('+05:45')).status, 400);
  assert.equal((await reportZone('America/Denver', second)).status, 409);
  assert.equal((await reportZone('America/Denver', second, '2')).status, 204);
  assert.deepEqual(await appDb.run(tx => tx.query('SELECT time_zone FROM push_subscriptions')), [{ time_zone: 'America/Chicago' }]);
  const replacement = await request('notifications/preferences', first, { ...bulk, subscription: subscription('device-replacement') });
  assert.equal(replacement.status, 200);
  assert.deepEqual(await appDb.run(tx => tx.query('SELECT time_zone FROM push_subscriptions')), [{ time_zone: 'America/Chicago' }]);
  assert.deepEqual(await setCategory('all', true), { status: 200, data: defaultStatus(allCategories) });
  await appDb.run(tx => queueNotification(tx, 1, 'direct', {
    title: 'New message', body: 'Hello', url: '/chat/dm/2', tag: 'direct-queued',
  }, Date.now() + 60_000, null, { actorId: 2, peerId: 2 }));
  const queued = () => appDb.run(tx => tx.query("SELECT tag FROM push_jobs WHERE tag = 'direct-queued'"));
  assert.deepEqual(await queued(), [{ tag: 'direct-queued' }]);
  assert.deepEqual(await setCategory('all', false), { status: 200, data: { categories: [] } });
  assert.deepEqual(await setCategory('all', false), { status: 200, data: { categories: [] } });
  assert.deepEqual((await request('notifications/status', first, status)).data, { categories: [] });
  assert.deepEqual(await queued(), []);
  assert.deepEqual((await setCategory('proposal', true)).data, defaultStatus(['proposal']));
  assert.equal((await request('auth/logout', first, {}, '1')).status, 204);
  assert.deepEqual((await request('notifications/status', second, status)).data, { categories: [] });
  assert.equal((await request('notifications/preferences', second, options, '2')).status, 200);
  assert.deepEqual((await request('notifications/preferences', second, { ...options, enabled: false }, '2')).data,
    { categories: [] });
  assert.deepEqual((await request('notifications/status', second, status)).data, { categories: [] });
  assert.equal((await request('notifications/status', first, status)).status, 401);
  assert.equal((await request('notifications/session', first)).status, 401);
});

test('the same Web Push key survives a server restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-push-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'push.sqlite');
  const keyAfterStart = async () => {
    const db = await openDatabase(path);
    try {
      return (await new Notifications(db).keys()).publicKey;
    } finally {
      await db.onApplicationShutdown();
    }
  };
  assert.equal(await keyAfterStart(), await keyAfterStart());
});

test('Anyone free delivery rechecks the invitation and boundaries after claim and caps provider TTL', async t => {
  const now = Date.parse('2027-01-01T18:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const db = await openDatabase(':memory:');
  t.after(() => db.onApplicationShutdown());
  const [recipientToken] = await seed(db);
  const device = subscription('spontaneous-test');
  const expiresAt = now + 45_000;
  const source = { actorId: 2, spontaneousId: 1, expiresAt };
  const payload = { title: 'Anyone free?', body: 'Open Meetups.', url: '/meetups/anyone-free/1', tag: 'spontaneous-1' };
  const enqueue = () => db.run(tx => queueNotification(tx, 1, 'invitation', payload, undefined, null, source));
  const jobs = () => db.run(tx => tx.query('SELECT expires_at FROM push_jobs'));
  const query = (sql: string) => db.run(tx => tx.query(sql));
  await db.run(async tx => {
    await tx.query(`INSERT INTO spontaneous_invitations(organizer_id, client_id, title, starts_at, created_at)
      VALUES (2, 'invite', 'Private coffee', ?, ?)`, [expiresAt, now]);
    await tx.query(`INSERT INTO push_subscriptions(endpoint, member_id, session_hash, p256dh, auth, categories, time_zone)
      VALUES (?, 1, ?, ?, ?, '["direct"]', 'UTC')`,
    [device.endpoint, tokenHash(recipientToken), device.keys.p256dh, device.keys.auth]);
  });
  await enqueue();
  assert.deepEqual(await jobs(), []);
  await query(`UPDATE push_subscriptions SET categories = '["invitation"]'`);
  await query('INSERT INTO member_blocks VALUES (2, 1)');
  await enqueue();
  assert.deepEqual(await jobs(), []);
  await query('DELETE FROM member_blocks');
  const worker = new Notifications(db);
  const keys = await worker.keys();
  let beforeDelivery: (() => Promise<unknown>) | undefined;
  t.mock.method(worker, 'keys', async () => {
    await beforeDelivery?.();
    return keys;
  });
  const ttls: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: DeliveryRequest) => {
    ttls.push(init.headers.TTL);
    return new Response(null, { status: 201 });
  });
  const suppressed = [
    ['INSERT INTO member_blocks VALUES (1, 2)', 'DELETE FROM member_blocks'],
    ['UPDATE members SET active = 0 WHERE id = 2', 'UPDATE members SET active = 1 WHERE id = 2'],
    ['UPDATE spontaneous_invitations SET canceled_at = 1', 'UPDATE spontaneous_invitations SET canceled_at = NULL'],
    ["UPDATE push_subscriptions SET categories = '[\"direct\"]'", `UPDATE push_subscriptions SET categories = '["invitation"]'`],
    ["UPDATE push_subscriptions SET quiet_from = '17:00', quiet_until = '19:00'",
      'UPDATE push_subscriptions SET quiet_from = NULL, quiet_until = NULL'],
    [`UPDATE push_subscriptions SET snooze_until = ${expiresAt}`, 'UPDATE push_subscriptions SET snooze_until = NULL'],
  ];
  for (const [change, restore] of suppressed) {
    await enqueue();
    assert.deepEqual(await jobs(), [{ expires_at: expiresAt }]);
    beforeDelivery = () => query(change);
    await worker.deliverPending();
    assert.deepEqual(ttls, [], change);
    assert.deepEqual(await jobs(), [], change);
    await query(restore);
  }
  await enqueue();
  beforeDelivery = async () => { t.mock.timers.setTime(expiresAt); };
  await worker.deliverPending();
  assert.deepEqual(ttls, []);
  assert.deepEqual(await jobs(), []);
  t.mock.timers.setTime(now);
  beforeDelivery = undefined;
  await enqueue();
  await worker.deliverPending();
  assert.deepEqual(ttls, [45]);

  ttls.length = 0;
  await query(`UPDATE push_subscriptions SET categories = '["confirmed"]'`);
  await query('INSERT INTO spontaneous_interests VALUES (1, 1)');
  const updatePayload = { ...payload, title: 'Quick invite updated', tag: 'spontaneous-update-1' };
  const enqueueUpdate = () => db.run(tx => queueNotification(tx, 1, 'confirmed', updatePayload, undefined, null, source));
  for (const [change, restore] of [
    ['DELETE FROM spontaneous_interests', 'INSERT INTO spontaneous_interests VALUES (1, 1)'],
    ['INSERT INTO member_blocks VALUES (1, 2)', 'DELETE FROM member_blocks'],
    [`UPDATE spontaneous_invitations SET starts_at = ${now}`, `UPDATE spontaneous_invitations SET starts_at = ${expiresAt}`],
    ['UPDATE spontaneous_invitations SET canceled_at = 1', 'UPDATE spontaneous_invitations SET canceled_at = NULL'],
  ]) {
    await enqueueUpdate();
    assert.deepEqual(await jobs(), [{ expires_at: expiresAt }]);
    beforeDelivery = () => query(change);
    await worker.deliverPending();
    assert.deepEqual(ttls, [], change);
    assert.deepEqual(await jobs(), [], change);
    await query(restore);
  }
  beforeDelivery = undefined;
  await enqueueUpdate();
  await worker.deliverPending();
  assert.deepEqual(ttls, [45]);
  await query('UPDATE spontaneous_invitations SET canceled_at = 1');
  t.mock.timers.setTime(expiresAt);
  await enqueueUpdate();
  assert.deepEqual(await jobs(), []);
  await db.run(tx => queueNotification(tx, 1, 'confirmed', payload, undefined, null, { actorId: 2, spontaneousId: 1 }));
  await worker.deliverPending();
  assert.deepEqual(ttls, [45, 3600]);
});

test('shortening a quick invite updates a claim’s Web Push TTL without replaying an in-flight send', { timeout: 12_000 }, async t => {
  const now = Date.parse('2027-01-01T18:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const app = await createApp(':memory:');
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  await app.get(Notifications).onModuleDestroy();
  const db = app.get(Database);
  const [owner, recipient] = await seed(db);
  const origin = await app.getUrl();
  const device = subscription('quick-invite-shorten');
  await db.run(tx => tx.query(`INSERT INTO push_subscriptions(endpoint, member_id, session_hash, p256dh, auth, categories, time_zone)
    VALUES (?, 2, ?, ?, ?, '["invitation"]', 'UTC')`,
  [device.endpoint, tokenHash(recipient), device.keys.p256dh, device.keys.auth]));
  const request = (path: string, method: string, body?: unknown) => fetch(`${origin}/api/spontaneous${path}`, {
    method, headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: `virtue_session=${owner}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const worker = new Notifications(db);
  const keys = await worker.keys();
  let holdClaim: (() => Promise<void>) | undefined;
  let holdProvider: (() => Promise<void>) | undefined;
  t.mock.method(worker, 'keys', async () => {
    await holdClaim?.();
    return keys;
  });
  const fetchApi = globalThis.fetch;
  const ttls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url.startsWith(origin + '/api/')) return fetchApi(url, init);
    assert.equal(url, device.endpoint);
    ttls.push(new Headers(init?.headers).get('ttl')!);
    await holdProvider?.();
    return new Response(null, { status: 201 });
  });
  for (const phase of ['claim', 'provider'] as const) {
    await t.test(`shorten during ${phase}`, async () => {
      t.mock.timers.setTime(now);
      ttls.length = 0;
      const original = { title: 'Meet outside', location: null, startsAt: now + 30 * 60_000 };
      const created = await request('', 'POST', { ...original, clientId: phase });
      assert.equal(created.status, 201);
      const { id } = await created.json();
      let signalBlocked!: () => void;
      let resume!: () => void;
      const blocked = new Promise<void>(resolve => { signalBlocked = resolve; });
      const gate = new Promise<void>(resolve => { resume = resolve; });
      const hold = async () => { signalBlocked(); await gate; };
      holdClaim = phase === 'claim' ? hold : undefined;
      holdProvider = phase === 'provider' ? hold : undefined;
      const delivery = worker.deliverPending();
      try {
        await blocked;
        assert.equal((await request(`/${id}`, 'PATCH', {
          ...original, startsAt: now + 10 * 60_000, original,
        })).status, 200);
      } finally {
        resume();
        await delivery;
      }
      t.mock.timers.setTime(now + 5 * 60_000);
      await worker.deliverPending();
      const remaining = await db.run(tx => tx.query('SELECT id FROM push_jobs'));
      assert.equal((await request(`/${id}/cancel`, 'POST')).status, 200);
      assert.deepEqual(ttls, [phase === 'claim' ? '600' : '1800']);
      assert.deepEqual(remaining, []);
    });
  }
});

test('native registration is explicit, session-bound, and revoked with its jobs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-native-push-'));
  const path = join(directory, 'push.sqlite');
  const fixture = await openDatabase(path);
  const [first, second] = await seed(fixture);
  await fixture.onApplicationShutdown();
  const savedProject = process.env.FCM_PROJECT_ID;
  process.env.FCM_PROJECT_ID = 'virtue-crew-test';
  t.after(() => {
    if (savedProject === undefined) delete process.env.FCM_PROJECT_ID;
    else process.env.FCM_PROJECT_ID = savedProject;
  });
  let app = await createApp(path);
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  await app.listen(0, '127.0.0.1');
  let origin = await app.getUrl();
  let db = app.get<InstanceType<typeof Database>>(Database);
  const call = async (route: string, cookie: string, member = '1', body?: unknown) => {
    const response = await fetch(`${origin}/api/${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, Cookie: `virtue_session=${cookie}`, 'Content-Type': 'application/json',
        'X-Notification-Member-Id': member },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: response.status === 204 ? null : await response.json() };
  };
  const native = (route: string, body?: unknown, cookie = first, member = '1') =>
    call(`notifications/native/${route}`, cookie, member, body);
  const choice = { token: 'project:registration-token', category: 'direct', enabled: true, timeZone: 'America/Denver' };
  assert.deepEqual(await native('status'), { status: 200, data: { available: true, categories: [] } });
  assert.equal((await native('status', undefined, first, '2')).status, 409);
  assert.equal((await native('preferences', { ...choice, token: 'https://example.com' })).status, 400);
  assert.equal((await native('preferences', { ...choice, category: 'invalid' })).status, 400);
  assert.equal((await native('refresh', { token: choice.token, bindingId: newToken() })).status, 409);
  const registration = await native('preferences', choice);
  assert.equal(registration.status, 200);
  assert.deepEqual(registration.data.categories, ['direct']);
  assert.match(registration.data.bindingId, /^[0-9a-f-]{36}$/);
  assert.ok(registration.data.expiresAt > Date.now());
  assert.equal('token' in registration.data, false);
  assert.deepEqual(await native('status'), registration);
  assert.equal((await native('preferences', choice, second, '2')).status, 409);
  assert.deepEqual((await native('status', undefined, second, '2')).data, { available: true, categories: [] });
  const bindingId = registration.data.bindingId;
  const rotatedToken = 'project:refreshed-token';
  assert.equal((await native('refresh', { token: rotatedToken, bindingId }, second, '2')).status, 409);
  const web = subscription('same-session-web');
  assert.equal((await call('notifications/preferences', first, '1', { ...choice, subscription: web })).status, 409);
  const timing = { quietHours: { from: '21:00', until: '07:00' }, checkinTimes: ['07:30', '19:30'], snoozeUntil: null };
  assert.equal((await native('timing', { bindingId, ...timing }, second, '2')).status, 409);
  assert.equal((await native('timing', { bindingId: newToken(), ...timing })).status, 409);
  assert.deepEqual((await native('timing', { bindingId, ...timing })).data.timing, timing);
  assert.deepEqual(await native('refresh', { token: rotatedToken, bindingId }), {
    status: 200, data: { ...registration.data, timing },
  });
  await app.close();
  app = await createApp(path);
  await app.listen(0, '127.0.0.1');
  origin = await app.getUrl();
  db = app.get<InstanceType<typeof Database>>(Database);
  assert.deepEqual((await native('status')).data.timing, timing);
  assert.deepEqual(await db.run(tx => tx.query('SELECT endpoint, p256dh, auth, fcm_token, time_zone FROM push_subscriptions')),
    [{ endpoint: null, p256dh: null, auth: null, fcm_token: rotatedToken, time_zone: 'America/Denver' }]);
  const soundId = newToken();
  const notifications = app.get<InstanceType<typeof Notifications>>(Notifications);
  await db.run(async tx => {
    await queueNotification(tx, 1, 'direct', {
      title: 'New direct message', body: 'Open Virtue Crew to see your message.', url: '/chat/dm/2', tag: 'direct-42', soundId,
    }, Date.now() + 60_000, null, { actorId: 2, peerId: 2 });
    assert.deepEqual(await tx.query('SELECT tag FROM push_jobs'), [{ tag: 'direct-42' }]);
    assert.deepEqual(await notifications.nativeChatDestinations(tx, 42, soundId), new Set([tokenHash(first)]));
    assert.deepEqual(await notifications.nativeChatDestinations(tx, 42, newToken()), new Set());
    notifications.isDirectFocused = (session, peer) => session === tokenHash(first) && peer === 2;
    assert.deepEqual(await notifications.nativeChatDestinations(tx, 42, soundId), new Set());
    assert.deepEqual(await tx.query('SELECT id FROM push_jobs'), []);
    notifications.isDirectFocused = () => false;
  });
  assert.deepEqual((await native('preferences', { category: 'all', enabled: false, bindingId })).data,
    { available: true, categories: [] });
  assert.deepEqual(await db.run(tx => tx.query('SELECT id FROM push_jobs')), []);
  assert.equal((await native('refresh', { token: rotatedToken, bindingId })).status, 409);
  const reenabled = await native('preferences', choice);
  assert.notEqual(reenabled.data.bindingId, bindingId);
  assert.deepEqual(reenabled.data.timing, { quietHours: null, checkinTimes: ['08:30', '18:30'], snoozeUntil: null });
  await db.run(tx => queueNotification(tx, 1, 'direct', {
    title: 'New direct message', body: 'Open Virtue Crew to see your message.', url: '/chat/dm/2', tag: 'logout-native',
  }, Date.now() + 60_000, null, { actorId: 2, peerId: 2 }));
  assert.equal((await call('auth/logout', first, '1', {})).status, 204);
  assert.equal((await native('status')).status, 401);
  assert.deepEqual(await db.run(tx => tx.query('SELECT id FROM push_jobs')), []);
  assert.equal((await native('preferences', choice, second, '2')).status, 200);
  const [newSession] = await seed(db, [3]);
  await db.run(tx => tx.query('UPDATE sessions SET expires_at = ? WHERE member_id = 2', [Date.now() - 1]));
  assert.equal((await native('preferences', choice, newSession, '3')).status, 200);
  assert.deepEqual(await db.run(tx => tx.query('SELECT member_id FROM push_subscriptions')), [{ member_id: 3 }]);
});

test('the native push migration preserves queued browser jobs, check-in state and session cascades', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-native-upgrade-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'legacy.sqlite');
  const legacy = await new DataSource({
    type: 'better-sqlite3', database: path, migrationsRun: true,
    migrations: Object.values(migrations).filter(migration =>
      migration !== migrations.NativePush1760000000026 && migration !== migrations.ConnectionReminders1760000000036),
  }).initialize();
  let hash: string;
  try {
    const [session] = await seed(new Database(legacy));
    hash = tokenHash(session);
    const device = subscription('legacy-native-upgrade');
    await legacy.query(`INSERT INTO push_subscriptions(id, endpoint, member_id, session_hash, p256dh, auth, categories, time_zone)
      VALUES (42, ?, 1, ?, ?, ?, '["checkin","direct","announcements"]', 'America/Denver')`, [device.endpoint, hash, device.keys.p256dh, device.keys.auth]);
    await legacy.query(`UPDATE push_subscriptions SET quiet_from = '21:30', quiet_until = '06:30', snooze_until = 10,
      checkin_first = '07:30', checkin_second = '19:30'`);
    await legacy.query("UPDATE sqlite_sequence SET seq = 99 WHERE name = 'push_subscriptions'");
    await legacy.query('INSERT INTO push_checkin_slots VALUES (?, 123)', [hash]);
    await legacy.query(`INSERT INTO push_jobs(id, subscription_id, member_id, category, tag, payload, deliver_at, expires_at, available_at,
      attempts, version, actor_id, chat_peer_id, chat_announcement)
      VALUES (10, 42, 1, 'direct', 'direct-1', '{}', 1, 2, 1, 2, 7, 2, 2, 0),
      (11, 42, 1, 'checkin', 'checkin-1', '{}', 1, 2, 1, 0, 1, NULL, NULL, 0),
      (12, NULL, 1, 'reminder', 'meetup-1', '{}', 1, 2, 1, 0, 0, NULL, NULL, 0),
      (13, 42, 1, 'announcements', 'announcement-1', '{"url":"/chat/announcements"}', 1, 2, 1, 1, 9, 2, NULL, 1)`);
  } finally {
    await legacy.destroy();
  }
  const db = await openDatabase(path);
  try {
    await db.run(async tx => {
      assert.deepEqual(await tx.query('PRAGMA foreign_keys'), [{ foreign_keys: 1 }]);
      assert.deepEqual(await tx.query('PRAGMA foreign_key_check'), []);
      assert.deepEqual(await tx.query('SELECT id, transport, time_zone FROM push_subscriptions'),
        [{ id: 42, transport: 'web', time_zone: 'America/Denver' }]);
      assert.deepEqual(await tx.query('SELECT quiet_from, quiet_until, snooze_until, checkin_first, checkin_second FROM push_subscriptions'),
        [{ quiet_from: '21:30', quiet_until: '06:30', snooze_until: 10, checkin_first: '07:30', checkin_second: '19:30' }]);
      assert.deepEqual(await tx.query("SELECT seq FROM sqlite_sequence WHERE name = 'push_subscriptions'"), [{ seq: 99 }]);
      assert.deepEqual(await tx.query('SELECT id, subscription_id, attempts, version FROM push_jobs ORDER BY id'), [
        { id: 10, subscription_id: 42, attempts: 2, version: 7 }, { id: 11, subscription_id: 42, attempts: 0, version: 1 },
        { id: 12, subscription_id: null, attempts: 0, version: 0 }, { id: 13, subscription_id: 42, attempts: 1, version: 9 },
      ]);
      assert.deepEqual(await tx.query('SELECT actor_id, chat_peer_id FROM push_jobs WHERE id = 10'), [{ actor_id: 2, chat_peer_id: 2 }]);
      await tx.query("UPDATE push_subscriptions SET time_zone = 'America/Chicago' WHERE id = 42");
      assert.deepEqual(await tx.query('SELECT id, chat_announcement FROM push_jobs ORDER BY id'),
        [{ id: 10, chat_announcement: 0 }, { id: 12, chat_announcement: 0 }, { id: 13, chat_announcement: 1 }]);
      assert.deepEqual(await tx.query('SELECT slot FROM push_checkin_slots'), [{ slot: 123 }]);
    });
  } finally {
    await db.onApplicationShutdown();
  }
  const rollback = await new DataSource({ type: 'better-sqlite3', database: path, migrations: Object.values(migrations) }).initialize();
  try {
    await rollback.query('UPDATE push_subscriptions SET categories = ?', [JSON.stringify(['direct', 'connection-reminder'])]);
    await rollback.query("INSERT INTO connection_reminders(owner_id, peer_id, due_at, note) VALUES (1, 2, 1, 'Private')");
    await rollback.query(`INSERT INTO push_jobs(subscription_id, member_id, category, tag, payload, deliver_at, expires_at, available_at, connection_reminder_id)
      VALUES (42, 1, 'connection-reminder', 'private', '{}', 1, 2, 1, 1)`);
    await rollback.undoLastMigration();
    assert.deepEqual(await rollback.query('SELECT categories FROM push_subscriptions'), [{ categories: '["direct"]' }]);
    assert.deepEqual(await rollback.query("SELECT id FROM push_jobs WHERE category = 'connection-reminder'"), []);
    assert.deepEqual(await rollback.query('SELECT category, chat_announcement, actor_id, version FROM push_jobs WHERE id = 13'),
      [{ category: 'announcements', chat_announcement: 1, actor_id: 2, version: 9 }]);
    assert.deepEqual(await rollback.query('PRAGMA foreign_keys'), [{ foreign_keys: 1 }]);
    assert.deepEqual(await rollback.query('PRAGMA foreign_key_check'), []);
    await rollback.query('DELETE FROM sessions WHERE token_hash = ?', [hash]);
    assert.deepEqual(await rollback.query('SELECT id FROM push_jobs'), [{ id: 12 }]);
    assert.deepEqual(await rollback.query('SELECT id FROM push_subscriptions'), []);
    assert.deepEqual(await rollback.query('SELECT slot FROM push_checkin_slots'), []);
  } finally {
    await rollback.destroy();
  }
});

test('an Android preview database keeps FCM registrations when adding boundaries and device timing', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-android-preview-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'preview.sqlite');
  const legacy = await new DataSource({
    type: 'better-sqlite3', database: path, migrationsRun: true,
    migrations: Object.values(migrations).filter(migration => Number(migration.name.slice(-13)) <= 1760000000026 &&
      migration !== migrations.MemberBoundaries1760000000026),
  }).initialize();
  try {
    const [session] = await seed(new Database(legacy), [1]);
    const hash = tokenHash(session);
    await legacy.query(`INSERT INTO push_subscriptions(id, transport, fcm_token, binding_id, member_id, session_hash, categories, time_zone)
      VALUES (42, 'fcm', 'preview-token', 'preview-binding', 1, ?, '["checkin"]', 'America/Denver')`, [hash]);
    await legacy.query(`INSERT INTO push_jobs(subscription_id, member_id, category, tag, payload, deliver_at, expires_at, available_at)
      VALUES (42, 1, 'checkin', 'checkin-1', '{}', 1, 2, 1), (42, 1, 'direct', 'legacy-unverified', '{}', 1, 2, 1)`);
  } finally {
    await legacy.destroy();
  }
  const db = await openDatabase(path);
  try {
    await db.run(async tx => {
      assert.deepEqual(await tx.query('SELECT id, transport, fcm_token, binding_id, time_zone, checkin_first FROM push_subscriptions'),
        [{ id: 42, transport: 'fcm', fcm_token: 'preview-token', binding_id: 'preview-binding', time_zone: 'America/Denver', checkin_first: '08:30' }]);
      assert.deepEqual(await tx.query('SELECT subscription_id, category, actor_id FROM push_jobs'),
        [{ subscription_id: 42, category: 'checkin', actor_id: null }]);
      assert.deepEqual(await tx.query('PRAGMA foreign_key_check'), []);
    });
  } finally {
    await db.onApplicationShutdown();
  }
});

test('FCM drains the shared queue with data-only messages, bounded retries and safe token removal', async t => {
  const start = 1_800_000_000_000;
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const savedProject = process.env.FCM_PROJECT_ID;
  process.env.FCM_PROJECT_ID = 'virtue-crew-test';
  t.after(() => {
    if (savedProject === undefined) delete process.env.FCM_PROJECT_ID;
    else process.env.FCM_PROJECT_ID = savedProject;
  });
  const db = await openDatabase(':memory:');
  t.after(() => db.onApplicationShutdown());
  const [session] = await seed(db);
  const hash = tokenHash(session);
  const bindingId = 'b31b81f1-f0d1-4aba-9231-2956ee6c51dc';
  const expiresAt = start + 300_000;
  const worker = new Notifications(db);
  await db.run(async tx => {
    await tx.query('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', [start + 500_000, hash]);
    await tx.query(`INSERT INTO push_subscriptions(transport, fcm_token, binding_id, member_id, session_hash, categories, expires_at)
      VALUES ('fcm', 'first-token', ?, 1, ?, '["direct","reminder"]', ?)`, [bindingId, hash, expiresAt]);
  });
  const enqueue = (tag: string, soundId?: string) => db.run(tx => queueNotification(tx, 1, 'direct', {
    title: 'Member name', body: 'Private chat text', url: '/chat/dm/2', tag, soundId,
  }, undefined, null, { actorId: 2, peerId: 2 }));
  const registration = () => db.run(tx => tx.query('SELECT fcm_token FROM push_subscriptions'));
  const pending = () => db.run(tx => tx.query('SELECT available_at, attempts FROM push_jobs'));
  const unregistered = () => Response.json({ error: { details: [
    { '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' },
  ] } }, { status: 404 });
  let onCredentials: (() => Promise<unknown>) | undefined;
  t.mock.method(GoogleAuth.prototype, 'getAccessToken', async () => {
    await onCredentials?.();
    return 'fixture-access-token';
  });
  const timeouts = new WeakMap<AbortSignal, number>();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    const signal = timeout(ms);
    timeouts.set(signal, ms);
    return signal;
  });
  const sent: { token: string; data: Record<string, string>; android: { priority: string; ttl: string } }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://fcm.googleapis.com/v1/projects/virtue-crew-test/messages:send');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal);
    assert.equal(timeouts.get(init.signal), 8_000);
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture-access-token');
    const { message } = JSON.parse(String(init.body));
    assert.equal('notification' in message, false);
    sent.push(message);
    if (sent.length === 1) throw new DOMException('Timed out', 'TimeoutError');
    if (sent.length === 2) return new Response(null, { status: 429, headers: { 'Retry-After': '40' } });
    if (sent.length === 4) return Response.json({ error: { status: 'NOT_FOUND' } }, { status: 404 });
    if (sent.length === 5) {
      await db.run(tx => tx.query("UPDATE push_subscriptions SET fcm_token = 'fresh-token'"));
      return unregistered();
    }
    if (sent.length === 6) return unregistered();
    return Response.json({ name: 'fixture-delivery' });
  });

  await enqueue('retry-native', newToken());
  // Focus changed after native sound ownership was assigned; delivery must still happen.
  worker.isDirectFocused = () => true;
  await worker.deliverPending();
  assert.deepEqual(sent[0], { token: 'first-token', data: {
    bindingId, memberId: '1', expiresAt: String(expiresAt), url: '/chat/dm/2', tag: 'retry-native',
    title: 'Virtue Crew', body: 'Open Virtue Crew to check for updates.',
  }, android: { priority: 'HIGH', ttl: '300s' } });
  assert.deepEqual(await pending(), [{ available_at: start + 15_000, attempts: 1 }]);
  t.mock.timers.setTime(start + 15_000);
  await worker.deliverPending();
  assert.deepEqual(await pending(), [{ available_at: start + 55_000, attempts: 2 }]);
  t.mock.timers.setTime(start + 54_999);
  await worker.deliverPending();
  assert.equal(sent.length, 2);
  t.mock.timers.setTime(start + 55_000);
  await worker.deliverPending();
  assert.equal(sent[2].android.ttl, '245s');
  assert.deepEqual(await pending(), []);
  worker.isDirectFocused = () => false;

  await enqueue('generic-404');
  await worker.deliverPending();
  assert.deepEqual(await registration(), [{ fcm_token: 'first-token' }]);

  for (const [change, restore] of [
    ['INSERT INTO member_blocks VALUES (1, 2)', 'DELETE FROM member_blocks'],
    ['INSERT INTO chat_mutes VALUES (1, 2)', 'DELETE FROM chat_mutes'],
    ["UPDATE push_subscriptions SET quiet_from = '00:00', quiet_until = '23:59'",
      'UPDATE push_subscriptions SET quiet_from = NULL, quiet_until = NULL'],
  ]) {
    await enqueue('suppressed-during-credentials');
    onCredentials = () => db.run(tx => tx.query(change));
    await worker.deliverPending();
    onCredentials = undefined;
    assert.equal(sent.length, 4, change);
    assert.deepEqual(await pending(), [], change);
    await db.run(tx => tx.query(restore));
  }

  await enqueue('stale-unregistered');
  await worker.deliverPending();
  assert.deepEqual(await registration(), [{ fcm_token: 'fresh-token' }]);

  await enqueue('rotated-during-credentials');
  onCredentials = async () => {
    onCredentials = undefined;
    await db.run(tx => tx.query("UPDATE push_subscriptions SET fcm_token = 'final-token'"));
  };
  await worker.deliverPending();
  assert.equal(sent.length, 5);
  t.mock.timers.setTime(start + 85_000);
  await worker.deliverPending();
  assert.equal(sent[5].token, 'final-token');
  assert.deepEqual(await registration(), []);
  assert.deepEqual(await pending(), []);

  const priorDeliveries = sent.length;
  await db.run(async tx => {
    await tx.query(`INSERT INTO push_subscriptions(transport, fcm_token, binding_id, member_id, session_hash, categories)
      VALUES ('fcm', 'announcement-token', ?, 1, ?, '["announcements","mention","reaction"]')`, [bindingId, hash]);
    await tx.query('INSERT INTO chat_mutes VALUES (1, 1)');
    await queueGlobalChatNotification(tx, 1, 2, 20, false, 1);
  });
  await worker.deliverPending();
  assert.equal(sent.length, priorDeliveries + 1);
  assert.equal(sent[priorDeliveries].token, 'announcement-token');
  assert.equal(sent[priorDeliveries].data.url, '/chat/announcements');
  assert.equal(sent[priorDeliveries].data.tag, 'announcement-20');
  await db.run(async tx => {
    await queueGlobalChatNotification(tx, 1, 2, 21, true, 1);
    await queueNotification(tx, 1, 'reaction', {
      title: 'A reaction', body: 'Open Announcements to catch up.', url: '/chat/announcements', tag: 'announcement-reaction',
    }, undefined, null, { actorId: 2, peerId: null, announcement: 1 });
  });
  onCredentials = () => db.run(tx => tx.query('INSERT OR IGNORE INTO announcement_mutes VALUES (1)'));
  await worker.deliverPending();
  assert.equal(sent.length, priorDeliveries + 1);
  assert.deepEqual(await pending(), []);
});

test('only one device can claim the notification prompt per member each week', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const start = Date.now();
  const week = 7 * 24 * 60 * 60 * 1000;
  const app = await createApp(':memory:');
  t.after(() => app.close());
  const db = app.get<InstanceType<typeof Database>>(Database);
  const [first, duringSetup] = await seed(db);
  const second = newToken();
  await db.run(async tx => {
    await tx.query('INSERT INTO sessions VALUES (?, 1, ?)', [tokenHash(second), start + 2 * week]);
    await tx.query('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', [start + 2 * week, tokenHash(first)]);
    await tx.query('UPDATE members SET setup_required = 1 WHERE id = 2');
  });
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  const post = (path: string, token: string, memberId: number, body?: unknown) => fetch(`${origin}/api/notifications/${path}`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: `virtue_session=${token}`, 'X-Notification-Member-Id': String(memberId), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const prompt = async (token: string, memberId = 1) => {
    const response = await post('prompt', token, memberId);
    assert.equal(response.status, 200);
    return (await response.json() as { show: boolean }).show;
  };

  assert.deepEqual(await Promise.all([prompt(first), prompt(second)]).then(results => results.sort()), [false, true]);
  assert.equal(await prompt(duringSetup, 2), false);
  assert.equal((await post('prompt', first, 2)).status, 409);
  assert.equal((await post('prompt', 'invalid', 1)).status, 401);

  t.mock.timers.setTime(start + week - 1);
  assert.equal(await prompt(first), false);
  const device = subscription('checkin-prompt');
  const save = await post('preferences', second, 1, { subscription: device, category: 'checkin', enabled: true });
  assert.equal(save.status, 200);
  assert.deepEqual(await save.json(), defaultStatus(['checkin']));
  t.mock.timers.setTime(start + week);
  assert.equal(await prompt(first), false);
  await db.run(tx => tx.query('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', [Date.now(), tokenHash(second)]));
  assert.equal(await prompt(first), true);
  assert.equal(await prompt(first), false);
});

test('check-in reminders follow each device’s wall time and send once per local slot', async t => {
  const at = (time: string) => Date.parse(time);
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-03-07T02:44:59Z') });
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-checkin-'));
  const path = join(directory, 'checkin.sqlite');
  let db = await openDatabase(path);
  t.after(async () => {
    await db.onApplicationShutdown();
    await rm(directory, { recursive: true, force: true });
  });
  await seed(db, [1]);
  const devices = [
    { name: 'pacific', categories: ['checkin'] },
    { name: 'kathmandu', categories: ['checkin'] },
    { name: 'direct', categories: ['direct'] },
    { name: 'expired-session', categories: ['checkin'], sessionExpires: Date.now() },
    { name: 'expired-subscription', categories: ['checkin'], expires: Date.now() },
  ].map(device => ({ ...device, push: subscription(device.name), token: newToken() }));
  await db.run(async tx => {
    await tx.query("UPDATE members SET home_time_zone = 'America/New_York' WHERE id = 1");
    for (const device of devices) {
      const hash = tokenHash(device.token);
      await tx.query('INSERT INTO sessions VALUES (?, 1, ?)', [hash, device.sessionExpires ?? at('2026-03-11T00:00:00Z')]);
      await tx.query('INSERT INTO push_subscriptions(endpoint, member_id, session_hash, p256dh, auth, categories, expires_at) VALUES (?, 1, ?, ?, ?, ?, ?)',
        [device.push.endpoint, hash, device.push.keys.p256dh, device.push.keys.auth, JSON.stringify(device.categories), device.expires ?? null]);
    }
  });
  const [pacific, kathmandu] = devices;
  const reportZone = (token: string, timeZone: string) => {
    const headers = {
      cookie: `virtue_session=${token}`, 'x-activity-member-id': '1', 'x-notification-time-zone': timeZone,
    };
    return new AuthController(new Accounts(db)).markActive({
      headers, get: (name: keyof typeof headers) => headers[name],
    } as unknown as Request);
  };
  await reportZone(kathmandu.token, 'Asia/Kathmandu');
  const deliveries: { url: string; topic: string | null }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: DeliveryRequest) => {
    const [job] = await db.run(tx => tx.query<{ payload: string }[]>("SELECT payload FROM push_jobs WHERE category = 'checkin'"));
    const payload: NotificationPayload & { memberId: number } = JSON.parse(job.payload);
    assert.equal(payload.url, '/chat');
    assert.equal(payload.memberId, 1);
    assert.match(payload.title, /daily check-in/i);
    deliveries.push({ url, topic: init.headers.Topic ?? null });
    return new Response(null, { status: 201 });
  });
  let worker = new Notifications(db);
  const pollAt = async (instant: string, count: number) => {
    t.mock.timers.setTime(at(instant));
    await worker.deliverPending();
    assert.equal(deliveries.length, count, instant);
  };
  await pollAt('2026-03-07T02:44:59Z', 0);
  await pollAt('2026-03-07T02:45:01Z', 1);
  assert.equal(deliveries[0].url, kathmandu.push.endpoint);
  await pollAt('2026-03-07T16:29:59Z', 1);
  await pollAt('2026-03-07T16:30:01Z', 2);
  assert.deepEqual(await db.run(tx => tx.query('SELECT id FROM push_jobs')), []);
  await db.onApplicationShutdown();
  db = await openDatabase(path);
  worker = new Notifications(db);
  await pollAt('2026-03-07T16:30:09Z', 2);
  await pollAt('2026-03-08T02:30:00Z', 3);
  await reportZone(pacific.token, 'Pacific/Honolulu');
  await pollAt('2026-03-08T04:30:00Z', 3);
  await reportZone(pacific.token, 'America/Los_Angeles');
  await pollAt('2026-03-08T12:45:00Z', 4);
  await pollAt('2026-03-08T15:29:59Z', 4);
  await pollAt('2026-03-08T15:30:00Z', 5);
  await pollAt('2026-03-09T01:40:00Z', 5);
  await db.run(tx => tx.query('DELETE FROM sessions WHERE token_hash = ?', [tokenHash(kathmandu.token)]));
  await pollAt('2026-03-09T12:45:00Z', 5);
  await pollAt('2026-03-09T15:30:00Z', 6);
  assert.deepEqual(deliveries.map(delivery => delivery.url), [kathmandu, pacific, pacific, kathmandu, pacific, pacific].map(device => device.push.endpoint));
  assert.equal(new Set(deliveries.map(delivery => delivery.topic)).size, 6);
  await db.run(tx => tx.query('UPDATE push_subscriptions SET categories = ? WHERE endpoint = ?', ['["direct"]', pacific.push.endpoint]));
  await pollAt('2026-03-10T01:30:00Z', 6);

  await db.run(async tx => {
    await tx.query('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', [at('2026-11-04T00:00:00Z'), tokenHash(pacific.token)]);
    await tx.query('UPDATE push_subscriptions SET categories = ? WHERE endpoint = ?', ['["checkin"]', pacific.push.endpoint]);
  });
  await pollAt('2026-10-31T15:30:00Z', 7);
  await pollAt('2026-11-01T15:30:00Z', 7);
  await pollAt('2026-11-01T16:30:00Z', 8);
  await reportZone(pacific.token, 'Asia/Tokyo');
  await pollAt('2026-11-02T09:30:00Z', 9);
  await reportZone(pacific.token, 'America/Los_Angeles');
  await pollAt('2026-11-02T16:30:00Z', 10);
  await pollAt('2026-11-02T16:30:09Z', 10);
  await pollAt('2026-11-03T02:30:00Z', 10);
});

for (const route of ['activity', 'preferences'] as const) {
  test(`time zone changes through ${route} cancel only this device's pending check-ins`, async t => {
    const slot = Date.parse('2026-07-02T15:30:00Z');
    t.mock.timers.enable({ apis: ['Date'], now: slot });
    const app = await createApp(':memory:');
    t.after(() => app.close());
    const db = app.get<InstanceType<typeof Database>>(Database);
    const worker = app.get<InstanceType<typeof Notifications>>(Notifications);
    t.mock.method(worker, 'onApplicationBootstrap', () => {});
    const [first, second] = await seed(db);
    const device = subscription('timezone-change');
    const other = subscription('timezone-unchanged');
    await app.listen(0, '127.0.0.1');
    const origin = await app.getUrl();
    const fetchLocal = globalThis.fetch;
    const post = (path: string, token: string, memberId: string, timeZone: string, body?: unknown) => fetchLocal(`${origin}/api/${path}`, {
      method: 'POST',
      headers: {
        Origin: origin, Cookie: `virtue_session=${token}`, 'Content-Type': 'application/json',
        'X-Activity-Member-Id': memberId, 'X-Notification-Member-Id': memberId, 'X-Notification-Time-Zone': timeZone,
      },
      body: JSON.stringify(body),
    });
    const prefs = (token: string, memberId: string, push: typeof device, timeZone: string) =>
      post('notifications/preferences', token, memberId, timeZone, { subscription: push, category: 'all', enabled: true, timeZone });
    const updateZone = (timeZone: string) => route === 'activity'
      ? post('auth/activity', first, '1', timeZone)
      : prefs(first, '1', device, timeZone);
    assert.equal((await prefs(first, '1', device, 'America/Los_Angeles')).status, 200);
    assert.equal((await prefs(second, '2', other, 'America/Los_Angeles')).status, 200);
    await db.run(tx => queueNotification(tx, 1, 'direct', {
      title: 'New message', body: 'Hello', url: '/chat/dm/2', tag: 'direct-queued',
    }, slot + 60_000, null, { actorId: 2, peerId: 2 }));

    const attempted: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      attempted.push(url);
      return new Response(null, { status: 503 });
    });
    await worker.deliverPending();
    assert.deepEqual(attempted.sort(), [device.endpoint, other.endpoint].sort());
    const pending = () => db.run(tx => tx.query(`
      SELECT p.endpoint, j.category FROM push_jobs j JOIN push_subscriptions p ON p.id = j.subscription_id
      ORDER BY p.endpoint, j.category
    `));
    const direct = { endpoint: device.endpoint, category: 'direct' };
    const otherCheckin = { endpoint: other.endpoint, category: 'checkin' };
    assert.ok((await updateZone('America/Los_Angeles')).ok);
    assert.deepEqual(await pending(), [{ endpoint: device.endpoint, category: 'checkin' }, direct, otherCheckin]);
    assert.ok((await updateZone('America/New_York')).ok);
    assert.deepEqual(await pending(), [direct, otherCheckin]);
    assert.ok((await updateZone('America/Los_Angeles')).ok);
    attempted.length = 0;
    t.mock.timers.setTime(slot + 15_000);
    await worker.deliverPending();
    assert.deepEqual(attempted, [other.endpoint]);
    assert.deepEqual(await pending(), [direct, otherCheckin]);
  });
}

test('upgrading check-in reminders retains the previous slot for opted-in devices', async t => {
  const slot = Date.parse('2026-07-02T01:30:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: slot + 60_000 });
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-checkin-upgrade-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'legacy.sqlite');
  const legacy = await new DataSource({
    type: 'better-sqlite3', database: path, migrationsRun: true,
    migrations: Object.values(migrations).filter(migration => Number(migration.name.slice(-13)) < 1760000000025),
  }).initialize();
  const devices = [subscription('previous-checkin'), subscription('new-checkin')];
  try {
    await seed(new Database(legacy), [1]);
    for (const [index, device] of devices.entries()) {
      const hash = tokenHash(newToken());
      await legacy.query('INSERT INTO sessions VALUES (?, 1, ?)', [hash, slot + 3_600_000]);
      await legacy.query('INSERT INTO push_subscriptions(endpoint, member_id, session_hash, p256dh, auth, categories) VALUES (?, 1, ?, ?, ?, ?)',
        [device.endpoint, hash, device.keys.p256dh, device.keys.auth, JSON.stringify(index === 0 ? ['checkin'] : ['direct'])]);
    }
    await legacy.query('INSERT INTO push_checkin_schedule VALUES (1, ?)', [slot]);
  } finally {
    await legacy.destroy();
  }
  const db = await openDatabase(path);
  try {
    // An existing device turning on check-in after the upgrade can use the current slot.
    await db.run(tx => tx.query("UPDATE push_subscriptions SET categories = '[\"checkin\"]'"));
    const delivered: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      delivered.push(url);
      return new Response(null, { status: 201 });
    });
    await new Notifications(db).deliverPending();
    assert.deepEqual(delivered, [devices[1].endpoint]);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('admins see opted-in categories and can queue a test for just the selected member’s eligible devices', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const now = Date.now();
  const app = await createApp(':memory:');
  t.after(() => app.close());
  const db = app.get<InstanceType<typeof Database>>(Database);
  const worker = app.get<InstanceType<typeof Notifications>>(Notifications);
  t.mock.method(worker, 'onApplicationBootstrap', () => {});
  const [admin, target, other] = await seed(db, [1, 2, 3, 4, 5, 6]);
  const secondSession = newToken();
  const devices = [
    { name: 'multiple-categories', member: 2, session: target, categories: ['crew', 'direct', 'unknown'] },
    { name: 'mixed-reminders', member: 2, session: secondSession, categories: ['direct', 'reminder'] },
    { name: 'other-member', member: 3, session: other, categories: ['direct'] },
    { name: 'expired-session', member: 2, sessionExpires: now, categories: ['proposal'] },
    { name: 'expired-subscription', member: 2, expires: now, categories: ['confirmed'] },
    { name: 'opted-out', member: 4, categories: [] },
    { name: 'invalid-category', member: 4, categories: ['unknown'] },
    { name: 'inactive', member: 5, categories: ['direct'] },
    { name: 'old-root', member: 6, categories: ['direct'] },
  ].map(device => ({ ...device, push: subscription(device.name) }));
  await db.run(async tx => {
    await tx.query('UPDATE members SET is_admin = 1 WHERE id = 1');
    await tx.query('UPDATE members SET active = 0 WHERE id = 5');
    await tx.query("UPDATE members SET username = 'dylanh', root_credential_id = 'old-credential', is_admin = 1 WHERE id = 6");
    for (const device of devices) {
      const hash = tokenHash(device.session ?? newToken());
      await tx.query('INSERT OR IGNORE INTO sessions VALUES (?, ?, ?)', [hash, device.member, device.sessionExpires ?? now + 3_600_000]);
      await tx.query('INSERT INTO push_subscriptions(endpoint, member_id, session_hash, p256dh, auth, categories, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [device.push.endpoint, device.member, hash, device.push.keys.p256dh, device.push.keys.auth,
          JSON.stringify(device.categories), device.expires ?? null]);
    }
  });
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  const fetchLocal = globalThis.fetch;
  const deliveries: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: DeliveryRequest) => {
    assert.ok(init.body.length > 100);
    deliveries.push(url);
    return new Response(null, { status: 201 });
  });
  const request = (route: string, token: string, method = 'GET', body?: unknown) => fetchLocal(`${origin}/api/${route}`, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: `virtue_session=${token}`, 'X-Notification-Member-Id': '2' },
    body: JSON.stringify(body),
  });
  const send = (target: number | string, token = admin) => request(`admin/members/${target}/test-notification`, token, 'POST');
  const memberStatus = async () => {
    const members: { id: number; notificationsEnabled: boolean; notificationCategories: NotificationCategory[]; pushDeviceCount: number }[] =
      await (await request('admin/members', admin)).json();
    return Object.fromEntries(members.map(({ id, notificationsEnabled, notificationCategories, pushDeviceCount }) =>
      [id, [notificationsEnabled, notificationCategories?.sort(), pushDeviceCount]]));
  };

  assert.equal((await send(2, 'invalid')).status, 401);
  assert.equal((await send(2, other)).status, 403);
  assert.equal((await send('invalid')).status, 400);
  assert.equal((await send(99)).status, 404);
  assert.deepEqual(await memberStatus(), {
    1: [false, [], 0], 2: [true, ['crew', 'direct', 'reminder'], 2], 3: [true, ['direct'], 1],
    4: [false, [], 0], 5: [false, [], 0], 6: [false, [], 0],
  });
  for (const member of [1, 4, 5, 6]) {
    assert.deepEqual(await (await send(member)).json(), { queued: 0 });
  }
  const sent = await send(2);
  assert.equal(sent.status, 200);
  assert.deepEqual(await sent.json(), { queued: 2 });
  const jobs = await db.run(tx => tx.query<{ member_id: number; available_at: number; payload: string }[]>(
    'SELECT member_id, available_at, payload FROM push_jobs'));
  assert.deepEqual(jobs.map(job => job.member_id), [2, 2]);
  for (const job of jobs) {
    assert.equal(job.available_at, now);
    const payload: NotificationPayload & { memberId: number } = JSON.parse(job.payload);
    assert.match(payload.title, /test notification/i);
    assert.equal(payload.memberId, 2);
    assert.equal(payload.url, '/chat');
  }

  const disable = (token: string, device: ReturnType<typeof subscription>, category: NotificationCategory) =>
    request('notifications/preferences', token, 'POST', { subscription: device, category, enabled: false });
  assert.equal((await disable(target, devices[0].push, 'crew')).status, 200);
  await worker.deliverPending();
  assert.deepEqual([...deliveries].sort(), devices.slice(0, 2).map(device => device.push.endpoint).sort());
  assert.deepEqual(await db.run(tx => tx.query('SELECT id FROM push_jobs')), []);

  assert.deepEqual(await (await send(2)).json(), { queued: 2 });
  assert.equal((await disable(target, devices[0].push, 'direct')).status, 200);
  assert.equal((await disable(secondSession, devices[1].push, 'direct')).status, 200);
  assert.equal((await disable(secondSession, devices[1].push, 'reminder')).status, 200);
  await worker.deliverPending();
  assert.equal(deliveries.length, 2);
  assert.deepEqual((await memberStatus())[2], [false, [], 0]);
  assert.deepEqual(await (await send(2)).json(), { queued: 0 });
});

test('upgrading either branch preserves setup progress, sessions and existing push keys', async t => {
  const {
    MemberSetupOnNextOpen1760000000015, MemberSetupCrewCode1760000000016,
    PushNotifications1760000000015, MemberNotificationSetup1760000000016, DeviceCheckinTimeZones1760000000025, NativePush1760000000026,
  } = migrations;
  for (const setupFirst of [true, false]) {
    await t.test(setupFirst ? 'existing setup improvements' : 'existing notifications', async sub => {
      const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-setup-'));
      sub.after(() => rm(directory, { recursive: true, force: true }));
      const path = join(directory, 'setup.sqlite');
      const pending: (new () => MigrationInterface)[] = setupFirst
        ? [PushNotifications1760000000015, MemberNotificationSetup1760000000016, DeviceCheckinTimeZones1760000000025, NativePush1760000000026]
        : [MemberSetupOnNextOpen1760000000015, MemberSetupCrewCode1760000000016];
      const legacy = await new DataSource({
        type: 'better-sqlite3', database: path, migrationsRun: true,
        migrations: Object.values(migrations).filter(migration =>
          Number(migration.name.slice(-13)) < 1760000000026 && !pending.includes(migration)),
      }).initialize();
      const step = setupFirst ? 7 : 8;
      let previousKey;
      try {
        await legacy.query(`INSERT INTO members(id, username, display_name, password_hash, setup_required, setup_step)
          VALUES (1, 'partial', 'Member in Setup', '', 1, ?), (2, 'complete', 'Existing Member', '', 0, 0),
                 (3, 'crew-code', 'At The Crew Code', '', 1, 1)`, [step]);
        await legacy.query('INSERT INTO sessions VALUES (?, 1, ?)', ['legacy-session', Date.now() + 3_600_000]);
        if (setupFirst) {
          await legacy.query('UPDATE members SET setup_on_next_open = 1 WHERE id = 2');
          await legacy.query('UPDATE members SET setup_at_crew_code = 1 WHERE id = 3');
        } else {
          const identity = await new Notifications(new Database(legacy)).keys();
          previousKey = identity.publicKey;
        }
      } finally {
        await legacy.destroy();
      }
      const upgraded = await openDatabase(path);
      try {
        const profiles = await upgraded.run(tx => tx.query(`
          SELECT setup_required, setup_step, setup_on_next_open, setup_at_crew_code FROM members ORDER BY id
        `));
        assert.deepEqual(profiles, [
          { setup_required: 1, setup_step: step, setup_on_next_open: 0, setup_at_crew_code: 0 },
          { setup_required: 0, setup_step: 0, setup_on_next_open: Number(setupFirst), setup_at_crew_code: 0 },
          { setup_required: 1, setup_step: 1, setup_on_next_open: 0, setup_at_crew_code: Number(setupFirst) },
        ]);
        assert.deepEqual(await upgraded.run(tx => tx.query('SELECT token_hash FROM sessions')), [{ token_hash: 'legacy-session' }]);
        if (previousKey) assert.equal((await new Notifications(upgraded).keys()).publicKey, previousKey);
      } finally {
        await upgraded.onApplicationShutdown();
      }
    });
  }
});

test('Crew chat routes mentions and grouped activity independently for each eligible device', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const start = Date.now();
  const db = await openDatabase(':memory:');
  t.after(() => db.onApplicationShutdown());
  await seed(db);
  await db.run(async tx => {
    const devices: [id: number, categories: NotificationCategory[], expires?: number][] = [
      [1, ['crew', 'mention']], [2, ['mention']], [3, ['crew']], [4, ['direct']], [5, ['mention'], start],
    ];
    for (const [id, categories, expires] of devices) {
      const hash = tokenHash(newToken());
      const device = subscription(`crew-device-${id}`);
      await tx.query('INSERT INTO sessions VALUES (?, 1, ?)', [hash, expires ?? start + 3_600_000]);
      await tx.query(`INSERT INTO push_subscriptions(id, endpoint, member_id, session_hash, p256dh, auth, categories)
        VALUES (?, ?, 1, ?, ?, ?, ?)`, [id, device.endpoint, hash, device.keys.p256dh, device.keys.auth, JSON.stringify(categories)]);
    }

    await queueGlobalChatNotification(tx, 1, 2, 100, true, 0);
    const jobs = () => tx.query(`SELECT subscription_id, category, tag, available_at FROM push_jobs ORDER BY subscription_id, id`);
    assert.deepEqual(await jobs(), [
      { subscription_id: 1, category: 'mention', tag: 'mention-100', available_at: start },
      { subscription_id: 2, category: 'mention', tag: 'mention-100', available_at: start },
      { subscription_id: 3, category: 'crew', tag: 'crew-chat', available_at: start + 10_000 },
    ]);

    t.mock.timers.setTime(start + 1_000);
    await queueGlobalChatNotification(tx, 1, 2, 101, true, 0);
    await queueGlobalChatNotification(tx, 1, 2, 102, false, 0);
    assert.deepEqual(await jobs(), [
      { subscription_id: 1, category: 'mention', tag: 'mention-100', available_at: start },
      { subscription_id: 1, category: 'mention', tag: 'mention-101', available_at: start + 1_000 },
      { subscription_id: 1, category: 'crew', tag: 'crew-chat', available_at: start + 11_000 },
      { subscription_id: 2, category: 'mention', tag: 'mention-100', available_at: start },
      { subscription_id: 2, category: 'mention', tag: 'mention-101', available_at: start + 1_000 },
      { subscription_id: 3, category: 'crew', tag: 'crew-chat', available_at: start + 10_000 },
    ]);
  });
});

test('deliveries group activity, suppress only the focused device, and retry without replaying successful sends', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const start = Date.now();
  const db = await openDatabase(':memory:');
  t.after(() => db.onApplicationShutdown());
  const [token, otherToken] = await seed(db);
  const focusedHash = tokenHash(token);
  const otherHash = tokenHash(otherToken);
  const focused = subscription('focused');
  const unfocused = subscription('unfocused', 'fcm/send');
  const worker = new Notifications(db);
  worker.isDirectFocused = (hash, peer) => hash === focusedHash && peer === 2;
  const crew = { title: 'Crew chat', body: 'Crew activity', url: '/chat', tag: 'crew-chat' };
  // The navigation URL cannot stand in for the authenticated chat peer.
  const direct = { title: 'Direct message', body: 'New message', url: '/chat/dm/999', tag: 'direct-1' };
  const reminder = { title: 'Meetup soon', body: 'Meetup in one hour', url: '/meetups/5', tag: 'meetup-5' };
  await db.run(async tx => {
    await queueNotification(tx, 1, 'reminder', reminder, start + 120_000);
    await tx.query('UPDATE sessions SET member_id = 1 WHERE token_hash = ?', [otherHash]);
    for (const [device, hash, enabled] of [
      [focused, focusedHash, ['crew', 'direct', 'reminder']],
      [unfocused, otherHash, ['direct']],
    ] as const) {
      await tx.query(`
        INSERT INTO push_subscriptions(endpoint, member_id, session_hash, p256dh, auth, categories)
        VALUES (?, 1, ?, ?, ?, ?)
      `, [device.endpoint, hash, device.keys.p256dh, device.keys.auth, JSON.stringify(enabled)]);
    }
    await queueNotification(tx, 1, 'crew', crew);
  });
  const deliveries: { url: string; headers: PushHeaders; encrypted: number; redirect: RequestRedirect }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: DeliveryRequest) => {
    deliveries.push({ url, headers: init.headers, encrypted: init.body.length, redirect: init.redirect });
    if (deliveries.length === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '30' } });
    if (deliveries.length === 4) return new Response(null, { status: 410 });
    return new Response(null, { status: 201 });
  });
  t.mock.timers.setTime(start + 7_000);
  await db.run(async tx => {
    await queueNotification(tx, 1, 'crew', { ...crew, title: 'Latest Crew chat' });
    await queueNotification(tx, 1, 'direct', direct, undefined, null, { actorId: 2, peerId: 2 });
    const [group] = await tx.query<{ payload: string }[]>("SELECT payload FROM push_jobs WHERE category = 'crew'");
    assert.deepEqual(JSON.parse(group.payload), { ...crew, title: 'Latest Crew chat', memberId: 1 });
  });
  await worker.deliverPending();
  assert.deepEqual(deliveries.map(delivery => delivery.url), [unfocused.endpoint]);
  assert.ok(deliveries[0].encrypted > 100);
  assert.equal(deliveries[0].redirect, 'error');
  t.mock.timers.setTime(start + 10_000);
  await worker.deliverPending();
  assert.deepEqual(deliveries.map(delivery => delivery.url), [unfocused.endpoint, focused.endpoint]);
  t.mock.timers.setTime(start + 36_999);
  await worker.deliverPending();
  assert.equal(deliveries.length, 2);
  t.mock.timers.setTime(start + 37_000);
  await worker.deliverPending();
  assert.equal(deliveries[2].url, unfocused.endpoint);
  assert.equal(deliveries[2].headers.Topic, deliveries[0].headers.Topic);
  t.mock.timers.setTime(start + 120_000);
  await worker.deliverPending();
  assert.equal(deliveries[3].url, focused.endpoint);
  assert.equal(deliveries[3].headers.TTL, 3_600);
  const devices = await db.run(tx => tx.query('SELECT endpoint FROM push_subscriptions'));
  assert.deepEqual(devices, [{ endpoint: unfocused.endpoint }]);
  await db.run(async tx => {
    await queueNotification(tx, 1, 'reminder', reminder, start + 150_000);
    await tx.query('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', [start + 300_000, otherHash]);
  });
  t.mock.timers.setTime(start + 3_750_000);
  await worker.deliverPending();
  assert.equal(deliveries.length, 4);
  assert.deepEqual(await db.run(tx => tx.query('SELECT id FROM push_subscriptions')), []);
  assert.deepEqual(await db.run(tx => tx.query('SELECT id FROM push_jobs')), []);
});

test('personal reminder delivery consumes the due slot once and keeps private details out of jobs', { timeout: 10_000 }, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2030-01-14T20:00:00Z') });
  const directory = await mkdtemp(join(tmpdir(), 'virtue-personal-reminders-'));
  const databasePath = join(directory, 'reminders.sqlite');
  const app = await createApp(databasePath);
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const db = app.get<InstanceType<typeof Database>>(Database);
  const worker = app.get<InstanceType<typeof Notifications>>(Notifications);
  t.mock.method(worker, 'onApplicationBootstrap', () => {});
  const [owner, peer] = await seed(db);
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  const fetchLocal = globalThis.fetch;
  const request = (route: string, method: string, body?: unknown, member = 1) => fetchLocal(`${origin}/api/${route}`, {
    method,
    headers: {
      Origin: origin, Cookie: `virtue_session=${member === 1 ? owner : peer}`, 'Content-Type': 'application/json',
      'X-Reminder-Member-Id': String(member), 'X-Notification-Member-Id': String(member),
    },
    body: JSON.stringify(body),
  });
  const device = subscription('personal-reminder');
  const preference = (category: string, enabled: boolean) => request('notifications/preferences', 'POST', {
    subscription: device, category, enabled, timeZone: 'UTC',
  });
  const timing = (change: Record<string, unknown>) => request('notifications/timing', 'POST', { endpoint: device.endpoint, ...change });
  const path = 'me/connection-reminders';
  const item = `${path}/1`;
  const note = 'Only I can see this.';
  const create = () => request(path, 'POST', { peerId: 2, dueAt: Date.now() + 60_000, note });
  const reschedule = () => request(item, 'PATCH', { dueAt: Date.now() + 60_000 });
  const jobs = () => db.run(tx => tx.query<{ id: number; deliver_at: number; payload: string; member_id: number }[]>(
    "SELECT id, deliver_at, payload, member_id FROM push_jobs WHERE category = 'connection-reminder'",
  ));

  let sends = 0;
  let providerStatus = 503;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, device.endpoint);
    sends++;
    return new Response(null, { status: providerStatus });
  });
  assert.equal((await preference('direct', true)).status, 200);
  assert.equal((await create()).status, 200);
  t.mock.timers.tick(60_000);
  // Enabling after due, before the poll, must consume the slot under the old preference.
  assert.deepEqual((await (await preference('connection-reminder', true)).json()).categories, ['direct', 'connection-reminder']);
  await worker.deliverPending();
  assert.equal(sends, 0);

  for (const [start, stop] of [
    [{ pauseHours: 1 }, { snoozeUntil: null }],
    [{ quietHours: { from: '19:00', until: '21:00' } }, { quietHours: null }],
  ]) {
    assert.equal((await reschedule()).status, 200);
    assert.equal((await timing(start)).status, 200);
    t.mock.timers.tick(60_000);
    assert.equal((await timing(stop)).status, 200);
    await worker.deliverPending();
    assert.equal(sends, 0);
  }
  assert.equal((await request('chat/dm/2/mute', 'PUT', { ownerId: 1, muted: true })).status, 204);
  assert.equal((await reschedule()).status, 200);
  t.mock.timers.tick(60_000);
  await worker.deliverPending();
  assert.equal(sends, 1);
  const [pending] = await jobs();
  assert.equal(pending.member_id, 1);
  assert.equal(pending.deliver_at, Date.now());
  assert.deepEqual(JSON.parse(pending.payload), {
    title: 'Virtue Crew', body: 'Open Virtue Crew to check for updates.', url: '/crew/my-reminders',
    memberId: 1, tag: JSON.parse(pending.payload).tag,
  });
  assert.match(JSON.parse(pending.payload).tag, /^connection-[a-f0-9]{32}$/);
  assert.equal((await request(item, 'PATCH', { note: 'New private note' })).status, 200);
  assert.deepEqual(await jobs(), [pending]);
  assert.equal((await reschedule()).status, 200);
  assert.deepEqual(await jobs(), []);
  t.mock.timers.tick(60_000);
  providerStatus = 201;
  await worker.deliverPending();
  const reopened = await openDatabase(databasePath);
  try {
    await new Notifications(reopened).deliverPending();
  } finally {
    await reopened.onApplicationShutdown();
  }
  assert.equal(sends, 2);
  const list = await request(path, 'GET');
  assert.equal(list.status, 200);
  assert.equal((await list.json())[0].note, 'New private note');

  const keys = await worker.keys();
  for (const cancellation of ['owner block', 'peer block', 'delete', 'dismiss', 'blocked at send', 'inactive peer', 'stale schedule', 'peer deleted']) {
    const created = await create();
    const { reminder: { id } } = await created.json();
    const endpoint = `${path}/${id}`;
    assert.equal((await request(endpoint, 'PATCH', { dueAt: Date.now() + 60_000 })).status, 200);
    t.mock.timers.tick(60_000);
    let entered!: () => void;
    let release!: (value: typeof keys) => void;
    const claimed = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<typeof keys>(resolve => { release = resolve; });
    const mock = t.mock.method(worker, 'keys', () => { entered(); return gate; });
    const work = worker.deliverPending();
    try {
      await Promise.race([claimed, work.then(() => assert.fail('No reminder job was claimed'))]);
      if (cancellation === 'owner block' || cancellation === 'peer block') {
        const member = cancellation === 'owner block' ? 1 : 2;
        assert.equal((await request(`me/blocks/${3 - member}`, 'PUT', { ownerId: member }, member)).status, 204);
        assert.deepEqual(await jobs(), []);
        assert.equal((await request(`me/blocks/${3 - member}`, 'DELETE', { ownerId: member }, member)).status, 204);
      } else if (cancellation === 'delete' || cancellation === 'dismiss') {
        assert.equal((await request(endpoint + (cancellation === 'dismiss' ? '/dismiss' : ''), 'DELETE')).status, 204);
        assert.deepEqual(await jobs(), []);
      } else if (cancellation === 'peer deleted') {
        const hash = await hashPassword('test');
        await db.run(tx => tx.query('UPDATE members SET password_hash = ? WHERE id = 2', [hash]));
        assert.equal((await request('me', 'DELETE', { currentPassword: 'test' }, 2)).status, 204);
        assert.deepEqual(await jobs(), []);
        assert.deepEqual(await (await request(path, 'GET')).json(), []);
      } else {
        // Simulate a claimed row left behind so cancellation alone cannot satisfy the test.
        const change = cancellation === 'blocked at send' ? 'INSERT INTO member_blocks VALUES (2, 1)'
          : cancellation === 'inactive peer' ? 'UPDATE members SET active = 0 WHERE id = 2'
            : 'UPDATE connection_reminders SET due_at = due_at + 60000';
        await db.run(tx => tx.query(change));
        assert.equal((await jobs()).length, 1);
        if (cancellation === 'inactive peer') assert.equal((await (await request(path, 'GET')).json()).length, 1);
      }
    } finally {
      release(keys);
      await work;
      mock.mock.restore();
    }
    assert.equal(sends, 2);
    assert.deepEqual(await jobs(), []);
    await db.run(async tx => {
      await tx.query('DELETE FROM member_blocks');
      await tx.query('UPDATE members SET active = 1 WHERE id = 2');
      await tx.query('DELETE FROM connection_reminders');
    });
  }
});

test('a block, mute, or pause saved after claim cancels delivery, including announcements', { timeout: 5000 }, async t => {
  await using directory = await mkdtempDisposable(join(tmpdir(), 'virtue-crew-announcement-delivery-'));
  const verifierPath = join(directory.path, 'root.verifier');
  await writeFile(verifierPath, await hashPassword('test'));
  const app = await createApp(':memory:', verifierPath);
  t.after(() => app.close());
  const db = app.get<InstanceType<typeof Database>>(Database);
  const worker = app.get<InstanceType<typeof Notifications>>(Notifications);
  t.mock.method(worker, 'onApplicationBootstrap', () => {});
  const [recipient] = await seed(db, [2]);
  const sender = newToken();
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  const fetchLocal = globalThis.fetch;
  const request = (path: string, token: string, method: string, body: unknown) => fetchLocal(`${origin}/api/${path}`, {
    method, headers: {
      Origin: origin, Cookie: `virtue_session=${token}`, 'Content-Type': 'application/json', 'X-Notification-Member-Id': '2',
    },
    body: JSON.stringify(body),
  });
  const device = subscription('claim-race');
  await db.run(async tx => {
    await tx.query('UPDATE members SET accepted_terms_version = ?, terms_accepted_at = 1 WHERE id = 1', ['2026-12-04']);
    await tx.query('INSERT INTO sessions(token_hash, member_id, expires_at) VALUES (?, 1, ?)', [tokenHash(sender), Date.now() + 3_600_000]);
    await tx.query(`
      INSERT INTO push_subscriptions(endpoint, member_id, session_hash, p256dh, auth, categories)
      VALUES (?, 2, ?, ?, ?, '["direct", "announcements"]')
    `, [device.endpoint, tokenHash(recipient), device.keys.p256dh, device.keys.auth]);
    await tx.query('INSERT INTO chat_mutes(member_id, peer_id) VALUES (2, 2)');
  });
  const keys = await worker.keys();
  let sends = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    sends++;
    return new Response(null, { status: 201 });
  });
  for (const kind of ['block', 'mute', 'pause', 'final-check', 'announcement'] as const) {
    const channel = kind === 'announcement' ? 'chat/announcements/messages' : 'chat/dm/2/messages';
    assert.equal((await request(channel, sender, 'POST', { body: 'Message', clientId: kind })).status, 201);
    assert.equal((await db.run(tx => tx.query('SELECT id FROM push_jobs'))).length, 1);
    let signalLoading!: () => void;
    const loading = new Promise<void>(resolve => { signalLoading = resolve; });
    let resume!: (value: typeof keys) => void;
    const waitForKeys = new Promise<typeof keys>(resolve => { resume = resolve; });
    const mock = t.mock.method(worker, 'keys', () => {
      signalLoading();
      return waitForKeys;
    });
    const delivery = worker.deliverPending();
    try {
      await loading;
      if (kind === 'final-check' || kind === 'announcement') {
        // Leave the claimed row in place to exercise the independent final eligibility check.
        await db.run(tx => tx.query(kind === 'announcement'
          ? 'INSERT INTO announcement_mutes(member_id) VALUES (2)'
          : 'INSERT INTO chat_mutes(member_id, peer_id) VALUES (2, 1)'));
        assert.equal((await db.run(tx => tx.query('SELECT id FROM push_jobs'))).length, 1);
      } else if (kind === 'pause') {
        assert.equal((await request('notifications/timing', recipient, 'POST', {
          endpoint: device.endpoint, snoozeUntil: Date.now() + 60_000,
        })).status, 200);
        // A claimed job can survive the write and must still pass the final timing gate.
        assert.equal((await db.run(tx => tx.query('SELECT id FROM push_jobs'))).length, 1);
      } else {
        const path = kind === 'block' ? 'me/blocks/1' : 'chat/dm/1/mute';
        const apply = kind === 'block' ? { ownerId: 2 } : { ownerId: 2, muted: true };
        const undo = kind === 'block' ? { ownerId: 2 } : { ownerId: 2, muted: false };
        assert.equal((await request(path, recipient, 'PUT', apply)).status, 204);
        assert.equal((await request(path, recipient, kind === 'block' ? 'DELETE' : 'PUT', undo)).status, 204);
      }
    } finally {
      resume(keys);
      await delivery;
      mock.mock.restore();
    }
    assert.equal(sends, 0);
    assert.deepEqual(await db.run(tx => tx.query('SELECT id FROM push_jobs')), []);
    if (kind === 'pause') {
      assert.equal((await request('chat/dm/1/mute', recipient, 'PUT', { ownerId: 2, muted: true })).status, 204);
      assert.equal((await request('notifications/timing', recipient, 'POST', {
        endpoint: device.endpoint, snoozeUntil: null,
      })).status, 200);
      assert.equal((await request('chat/dm/2/messages', sender, 'POST', { body: 'Muted', clientId: 'after-resume' })).status, 201);
      await worker.deliverPending();
      assert.equal(sends, 0);
      assert.deepEqual(await db.run(tx => tx.query('SELECT id FROM push_jobs')), []);
      assert.equal((await request('chat/dm/1/mute', recipient, 'PUT', { ownerId: 2, muted: false })).status, 204);
    }
  }
});

test('the populated boundaries migration preserves chat, grants, and unrelated push jobs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-boundaries-upgrade-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'legacy.sqlite');
  const legacy = await new DataSource({
    type: 'better-sqlite3', database: path, migrationsRun: true,
    migrations: Object.values(migrations).filter(migration => Number(migration.name.slice(-13)) < 1760000000026),
  }).initialize();
  try {
    await legacy.query(`INSERT INTO members(id, username, password_hash, display_name)
      VALUES (1, 'first', '', 'First'), (2, 'second', '', 'Second')`);
    await legacy.query("INSERT INTO member_contact_grants VALUES (1, 'email', 2)");
    await legacy.query(`INSERT INTO chat_messages(sender_id, member_low, member_high, client_id, body, created_at)
      VALUES (1, 1, 2, 'saved', 'Existing private message', 100)`);
    await legacy.query('INSERT INTO sessions VALUES (?, 2, ?)', ['legacy', Date.now() + 3_600_000]);
    await legacy.query(`INSERT INTO push_subscriptions(endpoint, member_id, session_hash, p256dh, auth, categories)
      VALUES ('https://fcm.googleapis.com/wp/legacy', 2, 'legacy', 'key', 'auth', '["crew", "direct", "mention", "reaction"]')`);
    for (const category of ['direct', 'crew', 'mention', 'reaction', 'reminder']) {
      await legacy.query(`INSERT INTO push_jobs(subscription_id, member_id, category, tag, payload, deliver_at, expires_at, available_at)
        VALUES (?, 2, ?, ?, '{}', ?, ?, ?)`,
      [category === 'reminder' ? null : 1, category, category, Date.now(), Date.now() + 60_000, Date.now()]);
    }
  } finally { await legacy.destroy(); }

  const db = await openDatabase(path);
  try {
    await db.run(async tx => {
      assert.deepEqual(await tx.query('SELECT body FROM chat_messages'), [{ body: 'Existing private message' }]);
      assert.deepEqual(await tx.query('SELECT * FROM member_contact_grants'), [{ owner_id: 1, field: 'email', member_id: 2 }]);
      const [device] = await tx.query('SELECT * FROM push_subscriptions');
      assert.deepEqual([device.quiet_from, device.quiet_until, device.snooze_until, device.checkin_first, device.checkin_second],
        [null, null, null, '08:30', '18:30']);
      assert.equal(device.categories, '["crew", "direct", "mention", "reaction"]');
      assert.deepEqual(await tx.query('SELECT category, actor_id, chat_peer_id FROM push_jobs ORDER BY id'), [
        { category: 'crew', actor_id: null, chat_peer_id: null }, { category: 'reminder', actor_id: null, chat_peer_id: null },
      ]);
      assert.deepEqual(await tx.query('PRAGMA foreign_key_check'), []);
    });
  } finally { await db.onApplicationShutdown(); }
});

test('device timing validates wall times, survives refresh and resets when the last category is disabled', async t => {
  const now = Date.parse('2026-04-02T13:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const app = await createApp(':memory:');
  t.after(() => app.close());
  const db = app.get<InstanceType<typeof Database>>(Database);
  t.mock.method(app.get(Notifications), 'onApplicationBootstrap', () => {});
  const [first, second] = await seed(db);
  const otherSession = newToken();
  await db.run(tx => tx.query('INSERT INTO sessions VALUES (?, 1, ?)', [tokenHash(otherSession), now + 3_600_000]));
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  const request = async (path: string, body: unknown, token = first, memberId = 1) => {
    const response = await fetch(`${origin}/api/notifications/${path}`, {
      method: 'POST', headers: {
        Origin: origin, Cookie: `virtue_session=${token}`, 'Content-Type': 'application/json',
        'X-Notification-Member-Id': String(memberId),
      }, body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() as unknown };
  };
  const push = subscription('timing-original');
  const preferences = { subscription: push, category: 'checkin', enabled: true, timeZone: 'America/Chicago' };
  const schedule = { quietHours: { from: '22:00', until: '08:00' }, checkinTimes: ['09:15', '19:45'] };
  const settings = { ...schedule, snoozeUntil: now + 86_400_000 };
  assert.equal((await request('preferences', preferences)).status, 200);
  const timing = (change: object, endpoint = push.endpoint, token = first, memberId = 1) =>
    request('timing', { endpoint, ...change }, token, memberId);
  assert.deepEqual(await timing(settings), {
    status: 200, data: { categories: ['checkin'], timing: settings },
  });
  for (const invalid of [
    { checkinTimes: ['8:30', '18:30'] }, { checkinTimes: ['08:30', '08:30'] },
    { checkinTimes: ['08:30', '24:00'] }, { checkinTimes: ['08:30', '18:30', '20:00'] },
    { quietHours: { from: '08:00', until: '08:00' } },
    { quietHours: { from: '22:00', until: '08:00\n' } }, { quietHours: false },
    { pauseHours: 2 }, { pauseHours: '24' }, { pauseHours: 24, snoozeUntil: null },
  ]) assert.equal((await timing(invalid)).status, 400);
  for (const snoozeUntil of [now, now - 1, now + 86_400_001, 'Infinity', '2026-04-02T14:00:00Z']) {
    assert.equal((await timing({ snoozeUntil })).status, 400);
  }
  assert.deepEqual((await timing({ pauseHours: 24 })).data, { categories: ['checkin'], timing: settings });
  assert.equal((await timing({ snoozeUntil: null }, push.endpoint, second, 2)).status, 409);
  assert.equal((await timing({ snoozeUntil: null }, push.endpoint, otherSession)).status, 409);
  assert.deepEqual((await request('preferences', {
    ...preferences, subscription: subscription('timing-other-session'),
  }, otherSession)).data, defaultStatus(['checkin']));
  assert.equal((await timing({ snoozeUntil: null }, push.endpoint, first, 2)).status, 409);
  assert.deepEqual((await request('status', { endpoint: push.endpoint }, second, 2)).data, { categories: [], occupied: true });

  const expected = { categories: ['direct', 'checkin'], timing: settings };
  const refresh = (device: typeof push) => request('preferences', {
    subscription: device, category: 'direct', enabled: true,
  });
  assert.deepEqual((await refresh(subscription('timing-original'))).data, expected);
  const replacement = subscription('timing-replacement');
  assert.deepEqual((await refresh(replacement)).data, expected);
  assert.deepEqual((await request('status', { endpoint: push.endpoint })).data, { categories: [] });
  assert.deepEqual((await request('status', { endpoint: replacement.endpoint })).data, expected);
  assert.equal((await request('preferences', { ...preferences, subscription: replacement }, second, 2)).status, 409);

  assert.deepEqual((await request('preferences', {
    subscription: replacement, category: 'direct', enabled: false,
  })).data, { categories: ['checkin'], timing: settings });
  assert.deepEqual((await request('preferences', {
    subscription: replacement, category: 'checkin', enabled: false,
  })).data, { categories: [] });
  assert.deepEqual((await request('preferences', { ...preferences, subscription: replacement })).data,
    defaultStatus(['checkin']));
  assert.equal((await timing(settings, replacement.endpoint)).status, 200);
  assert.deepEqual((await request('preferences', {
    ...preferences, subscription: replacement, category: 'all', enabled: false,
  })).data, { categories: [] });
  assert.deepEqual((await request('preferences', { ...preferences, subscription: replacement }, second, 2)).data,
    defaultStatus(['checkin']));
});

test('timing suppresses due jobs per device, consumes fall-back slots, and leaves future reminders intact', { timeout: 10_000 }, async t => {
  const start = Date.parse('2026-11-01T07:55:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const app = await createApp(':memory:');
  t.after(() => app.close());
  const db = app.get<InstanceType<typeof Database>>(Database);
  const worker = app.get<InstanceType<typeof Notifications>>(Notifications);
  t.mock.method(worker, 'onApplicationBootstrap', () => {});
  const [first] = await seed(db);
  const second = newToken();
  await db.run(tx => tx.query('UPDATE sessions SET expires_at = ?', [start + 86_400_000]));
  await db.run(tx => tx.query('INSERT INTO sessions VALUES (?, 1, ?)', [tokenHash(second), start + 86_400_000]));
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  const fetchLocal = globalThis.fetch;
  const post = async (path: string, token: string, body: unknown) => {
    const result = await fetchLocal(`${origin}/api/notifications/${path}`, {
      method: 'POST', headers: {
        Origin: origin, Cookie: `virtue_session=${token}`, 'Content-Type': 'application/json', 'X-Notification-Member-Id': '1',
      }, body: JSON.stringify(body),
    });
    assert.equal(result.status, 200, await result.text());
  };
  const devices = [subscription('timing-first'), subscription('timing-second')];
  for (const [i, token] of [first, second].entries()) {
    await post('preferences', token, {
      subscription: devices[i], category: 'all', enabled: true, timeZone: 'America/Los_Angeles',
    });
  }
  const timing = (i: number, change: object) => post('timing', [first, second][i], { endpoint: devices[i].endpoint, ...change });
  await timing(0, { quietHours: { from: '22:00', until: '01:10' }, checkinTimes: ['01:05', '02:30'] });
  await timing(1, { checkinTimes: ['01:02', '02:40'], snoozeUntil: Date.parse('2026-11-01T08:15:00Z') });

  const attempts: string[] = [];
  let status = 201;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    attempts.push(url);
    return new Response(null, { status });
  });
  const poll = async (time: string, expected: number[]) => {
    t.mock.timers.setTime(Date.parse(`2026-11-01T${time}Z`));
    await worker.deliverPending();
    assert.deepEqual(attempts.splice(0).sort(), expected.map(i => devices[i].endpoint).sort(), time);
  };
  const queue = (tag: string, category: 'invitation' | 'reminder' = 'invitation', due?: number) =>
    db.run(tx => queueNotification(tx, 1, category, { tag, title: 'Plan', body: 'Meet the crew', url: '/meetups' }, due));

  await queue('future', 'reminder', Date.parse('2026-11-01T10:50:00Z'));
  await queue('during-pause');
  await poll('08:05:00', []); // First check-in is consumed during overnight quiet hours.
  await queue('near-boundary');
  await poll('08:09:59', []);
  const boundary = Date.parse('2026-11-01T08:10:00Z');
  await queue('at-boundary', 'invitation', boundary);
  await poll('08:10:00', [0]);
  await queue('after-snooze-without-poll', 'invitation', Date.parse('2026-11-01T08:14:59Z'));
  await queue('at-snooze-expiry', 'invitation', Date.parse('2026-11-01T08:15:00Z'));
  await poll('08:15:00', [0, 0, 1]); // The paused device receives only the alert due at exact expiry.
  await poll('09:02:00', []); // Repeated 01:02 does not replay the snoozed slot.
  await poll('09:05:00', []); // Repeated 01:05 does not replay the quiet-hours slot.

  status = 503;
  await poll('10:30:00', [0]);
  await timing(0, { checkinTimes: ['01:05', '03:30'] });
  status = 201;
  await poll('10:31:00', []);
  status = 503;
  await poll('10:40:00', [1]);
  await timing(1, { checkinTimes: ['03:00', '02:40'] });
  status = 201;
  await poll('10:40:15', [1]); // Editing one slot leaves the other slot's pending delivery intact.
  assert.deepEqual(await db.run(tx => tx.query('SELECT tag FROM push_jobs')), [{ tag: 'future' }]);
  await poll('10:50:00', [0, 1]);
  await poll('11:00:00', [1]);
  await poll('11:30:00', [0]);

  await timing(0, { pauseHours: 1 });
  await queue('rapid-resume', 'reminder', Date.parse('2026-11-01T11:31:00Z'));
  await queue('still-future', 'reminder', Date.parse('2026-11-01T11:45:00Z'));
  t.mock.timers.setTime(Date.parse('2026-11-01T11:31:01Z'));
  await timing(0, { snoozeUntil: null });
  await poll('11:31:02', [1]);

  await timing(0, { quietHours: { from: '03:00', until: '04:00' } });
  await queue('remove-quiet', 'reminder', Date.parse('2026-11-01T11:32:00Z'));
  t.mock.timers.setTime(Date.parse('2026-11-01T11:32:01Z'));
  await timing(0, { quietHours: null });
  await poll('11:32:02', [1]);

  await timing(0, { checkinTimes: ['03:35', '18:30'], pauseHours: 1 });
  t.mock.timers.setTime(Date.parse('2026-11-01T11:35:01Z'));
  await timing(0, { snoozeUntil: null });
  t.mock.timers.setTime(Date.parse('2026-11-01T11:38:00Z'));
  for (const time of ['03:36', '03:37']) {
    await timing(0, { checkinTimes: [time, '18:30'] });
    await poll('11:38:00', []);
  }
  await poll('11:45:00', [0, 1]);
});

test('essentials preset turns on only essential categories on web and Android without disturbing other choices', async t => {
  const savedProject = process.env.FCM_PROJECT_ID;
  process.env.FCM_PROJECT_ID = 'virtue-crew-test';
  t.after(() => {
    if (savedProject === undefined) delete process.env.FCM_PROJECT_ID;
    else process.env.FCM_PROJECT_ID = savedProject;
  });

  const app = await createApp(':memory:');
  t.after(() => app.close());
  const db = app.get<InstanceType<typeof Database>>(Database);
  const [webToken, androidToken] = await seed(db);
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();

  const call = async (path: string, token: string, memberId: string, body?: unknown) => {
    const response = await fetch(`${origin}/api/${path}`, {
      method: 'POST',
      headers: {
        Origin: origin, Cookie: `virtue_session=${token}`, 'X-Notification-Member-Id': memberId,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: (response.status === 204 ? {} : await response.json()) as Record<string, unknown> };
  };

  const essentialCategories: NotificationCategory[] = ['direct', 'mention', 'invitation', 'proposal', 'confirmed', 'reminder'];
  const webDevice = subscription('essentials-web');
  assert.deepEqual(
    await call('notifications/preferences', webToken, '1', { subscription: webDevice, category: 'essentials', enabled: true }),
    { status: 200, data: defaultStatus(essentialCategories) },
  );
  // Existing non-essential choices stay enabled when essentials are turned on again.
  assert.deepEqual(
    await call('notifications/preferences', webToken, '1', { subscription: webDevice, category: 'checkin', enabled: true }),
    { status: 200, data: defaultStatus([...essentialCategories, 'checkin']) },
  );
  assert.deepEqual(
    await call('notifications/preferences', webToken, '1', { subscription: webDevice, category: 'direct', enabled: false }),
    { status: 200, data: defaultStatus(['mention', 'invitation', 'proposal', 'confirmed', 'reminder', 'checkin']) },
  );
  assert.deepEqual(
    await call('notifications/preferences', webToken, '1', { subscription: webDevice, category: 'essentials', enabled: true }),
    { status: 200, data: defaultStatus([...essentialCategories, 'checkin']) },
  );

  // Android transport supports essentials and preserves existing choices.
  const firstNative = await call('notifications/native/preferences', androidToken, '2', {
    token: 'project:essentials-android', category: 'crew', enabled: true,
  });
  assert.equal(firstNative.status, 200);
  const bindingId = firstNative.data.bindingId;
  const secondNative = await call('notifications/native/preferences', androidToken, '2', {
    token: 'project:essentials-android', category: 'essentials', enabled: true, bindingId,
  });
  assert.equal(secondNative.status, 200);
  assert.deepEqual(secondNative.data.categories, ['direct', 'crew', 'mention', 'invitation', 'proposal', 'confirmed', 'reminder']);
});

test('finishing or rerunning setup starts a seven-day wait for the notification prompt', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const start = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const week = 7 * day;
  const app = await createApp(':memory:');
  t.after(() => app.close());
  const db = app.get<InstanceType<typeof Database>>(Database);
  const [adminToken, memberToken] = await seed(db);
  await db.run(async tx => {
    await tx.query('UPDATE sessions SET expires_at = ? WHERE member_id IN (1, 2)', [start + 30 * day]);
    await tx.query('UPDATE members SET is_admin = 1 WHERE id = 1');
    await tx.query('UPDATE members SET setup_required = 1, setup_step = 8 WHERE id = 2');
  });
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();

  const api = async (method: string, path: string, token: string, memberId: number, body?: unknown) => {
    const response = await fetch(`${origin}/api/${path}`, {
      method,
      headers: {
        Origin: origin, Cookie: `virtue_session=${token}`, 'X-Notification-Member-Id': String(memberId),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: (response.status === 204 ? {} : await response.json()) as Record<string, unknown> };
  };
  const prompt = async () => {
    const response = await api('POST', 'notifications/prompt', memberToken, 2);
    assert.equal(response.status, 200);
    return (response.data as { show: boolean }).show;
  };

  // Finish initial setup: no prompt immediately or at 6 days, appears at 7 days.
  assert.equal((await api('PATCH', 'me', memberToken, 2, { setupStep: 0 })).status, 200);
  assert.equal(await prompt(), false);
  t.mock.timers.setTime(start + 6 * day);
  assert.equal(await prompt(), false);
  t.mock.timers.setTime(start + week);
  assert.equal(await prompt(), true);
  assert.equal(await prompt(), false);

  // Rerunning setup resets the seven-day wait.
  t.mock.timers.setTime(start + 2 * week);
  assert.equal((await api('POST', 'admin/members/2/setup', adminToken, 1)).status, 204);
  assert.equal((await api('POST', 'me/setup/start', memberToken, 2)).status, 200);
  const rerunAt = Date.now();
  assert.equal((await api('PATCH', 'me', memberToken, 2, { setupStep: 0 })).status, 200);
  assert.equal(await prompt(), false);
  t.mock.timers.setTime(rerunAt + 6 * day);
  assert.equal(await prompt(), false);
  t.mock.timers.setTime(rerunAt + week);
  assert.equal(await prompt(), true);

  // Never prompts when a device already has notifications enabled.
  t.mock.timers.setTime(rerunAt + 2 * week);
  const device = subscription('prompt-already-on');
  assert.equal((await api('POST', 'notifications/preferences', memberToken, 2, {
    subscription: device, category: 'essentials', enabled: true,
  })).status, 200);
  assert.equal(await prompt(), false);
});
