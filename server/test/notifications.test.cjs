const assert = require('node:assert/strict');
const { createECDH, randomBytes } = require('node:crypto');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { DataSource } = require('typeorm');
const { newToken, tokenHash } = require('../dist/credentials.js');
const { Database, openDatabase } = require('../dist/database.js');
const { createApp } = require('../dist/main.js');
const migrations = require('../dist/migration.js');
const { Notifications, queueNotification } = require('../dist/notifications.js');

function subscription(token, path = 'wp') {
  const ecdh = createECDH('prime256v1');
  return {
    endpoint: `https://fcm.googleapis.com/${path}/${token}`,
    keys: { p256dh: ecdh.generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
}

async function seed(db, ids = [1, 2]) {
  const tokens = ids.map(() => newToken());
  await db.run(async tx => {
    for (const [i, id] of ids.entries()) {
      await tx.query('INSERT INTO members(id, username, password_hash, display_name) VALUES (?, ?, ?, ?)',
        [id, `member-${id}`, '', `Member ${id}`]);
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
  const request = async (route, token, body, memberId = '1', method = body ? 'POST' : 'GET') => {
    const response = await fetch(`${origin}/api/${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json', Origin: origin, Cookie: `virtue_session=${token}`,
        'X-Notification-Member-Id': memberId,
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: response.status === 204 ? undefined : await response.json() };
  };

  const key = await request('notifications/key', first);
  assert.equal(key.status, 200);
  assert.deepEqual(Object.keys(key.data), ['publicKey']);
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
  assert.deepEqual((await request('notifications/preferences', first, options)).data, { categories: ['direct'] });
  assert.deepEqual((await request('notifications/status', first, status)).data, { categories: ['direct'] });
  const setCategory = (category, enabled) => request('notifications/preferences', first, { ...options, category, enabled });
  assert.deepEqual((await setCategory('proposal', true)).data, { categories: ['direct', 'proposal'] });
  assert.deepEqual((await setCategory('direct', false)).data, { categories: ['proposal'] });
  // A tab holding the earlier settings can enable Crew chat without restoring Direct messages.
  assert.deepEqual((await setCategory('crew', true)).data, { categories: ['crew', 'proposal'] });
  assert.deepEqual((await request('notifications/status', first, status)).data, { categories: ['crew', 'proposal'] });
  assert.deepEqual((await request('notifications/status', first, { endpoint: subscription('device-two').endpoint })).data,
    { categories: [] });
  assert.deepEqual((await request('notifications/status', second, status)).data, { categories: [], occupied: true });
  assert.equal((await request('notifications/preferences', second, options, '2')).status, 409);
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

test('upgrading either branch preserves setup progress, sessions and existing push keys', async t => {
  const {
    MemberSetupOnNextOpen1760000000015, MemberSetupCrewCode1760000000016,
    PushNotifications1760000000015, MemberNotificationSetup1760000000016,
  } = migrations;
  for (const setupFirst of [true, false]) {
    await t.test(setupFirst ? 'existing setup improvements' : 'existing notifications', async sub => {
      const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-setup-'));
      sub.after(() => rm(directory, { recursive: true, force: true }));
      const path = join(directory, 'setup.sqlite');
      const pending = setupFirst
        ? [PushNotifications1760000000015, MemberNotificationSetup1760000000016]
        : [MemberSetupOnNextOpen1760000000015, MemberSetupCrewCode1760000000016];
      const legacy = await new DataSource({
        type: 'better-sqlite3', database: path, migrationsRun: true,
        migrations: Object.values(migrations).filter(migration => !pending.includes(migration)),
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
  const direct = { title: 'Direct message', body: 'New message', url: '/chat/dm/2', tag: 'direct-1' };
  const reminder = { title: 'Meetup soon', body: 'Meetup in one hour', url: '/meetups/5', tag: 'meetup-5' };
  await db.run(async tx => {
    await queueNotification(tx, 1, 'reminder', reminder, start + 120_000);
    await tx.query('UPDATE sessions SET member_id = 1 WHERE token_hash = ?', [otherHash]);
    for (const [device, hash, enabled] of [
      [focused, focusedHash, ['crew', 'direct', 'reminder']],
      [unfocused, otherHash, ['direct']],
    ]) {
      await tx.query(`
        INSERT INTO push_subscriptions(endpoint, member_id, session_hash, p256dh, auth, categories)
        VALUES (?, 1, ?, ?, ?, ?)
      `, [device.endpoint, hash, device.keys.p256dh, device.keys.auth, JSON.stringify(enabled)]);
    }
    await queueNotification(tx, 1, 'crew', crew);
  });
  const deliveries = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    deliveries.push({ url, headers: init.headers, encrypted: init.body.length, redirect: init.redirect });
    if (deliveries.length === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '30' } });
    if (deliveries.length === 4) return new Response(null, { status: 410 });
    return new Response(null, { status: 201 });
  });
  t.mock.timers.setTime(start + 7_000);
  await db.run(async tx => {
    await queueNotification(tx, 1, 'crew', { ...crew, title: 'Latest Crew chat' });
    await queueNotification(tx, 1, 'direct', direct);
    const [group] = await tx.query("SELECT payload FROM push_jobs WHERE category = 'crew'");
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
