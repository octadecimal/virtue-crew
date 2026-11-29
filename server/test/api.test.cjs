const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { bootstrapAdmin } = require('../dist/admin.js');
const { openDatabase } = require('../dist/database.js');
const { createApp } = require('../dist/main.js');

const adminCredentials = { username: 'crew-admin', password: 'admin-test-password' };
const peerPassword = 'peer-test-password';

async function start(t, database, directory) {
  const app = await createApp(database);
  t.after(async () => {
    await app.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  return async (path, { method = 'GET', cookie, body, headers = {} } = {}) => {
    const response = await fetch(origin + '/api' + path, {
      method,
      headers: {
        ...(method !== 'GET' && { Origin: origin }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(cookie && { Cookie: cookie }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: response.status,
      data: response.status === 204 ? undefined : await response.json(),
      cookie: response.headers.get('set-cookie')?.split(';')[0],
      headers: response.headers,
    };
  };
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-api-'));
  const path = join(directory, 'test.sqlite');
  const db = await openDatabase(path);
  try {
    assert.equal(await bootstrapAdmin(db, adminCredentials.username, adminCredentials.password), 1);
  } finally {
    await db.onApplicationShutdown();
  }
  const call = await start(t, path, directory);
  const login = await call('/auth/login', { method: 'POST', body: adminCredentials });
  assert.equal(login.status, 204);
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/i);
  return { call, admin: login.cookie, path };
}

async function invite(call, admin) {
  const response = await call('/admin/links', { method: 'POST', cookie: admin, body: { kind: 'invite' } });
  assert.equal(response.status, 201);
  return response.data.token;
}

async function register(call, token, username) {
  return call('/auth/register', { method: 'POST', body: { token, username, password: peerPassword } });
}

test('health is public and private routes reject unauthenticated requests', async (t) => {
  const call = await start(t, ':memory:');
  assert.equal((await call('/health')).status, 200);
  const me = await call('/me');
  assert.equal(me.status, 401);
  assert.equal(me.headers.get('cache-control'), 'no-store');
});

test('invite claims are atomic and directory responses respect profile sharing', async t => {
  const { call, admin } = await fixture(t);
  const token = await invite(call, admin);
  assert.deepEqual((await call('/links/' + token)).data, { kind: 'invite' });
  assert.deepEqual((await call('/links/' + token)).data, { kind: 'invite' });

  const claims = await Promise.all([register(call, token, 'first-peer'), register(call, token, 'second-peer')]);
  assert.deepEqual(claims.map(claim => claim.status).sort(), [204, 404]);
  const peer = claims.find(claim => claim.status === 204).cookie;
  const { data: me } = await call('/me', { cookie: peer });
  assert.deepEqual(me, {
    id: 2,
    displayName: me.username,
    username: me.username,
    phone: '',
    sharePhone: true,
    shareChat: true,
    areas: [],
    isAdmin: false,
  });
  assert.equal((await call('/admin/members', { cookie: peer })).status, 403);
  assert.equal((await call('/links/' + token)).status, 404);
  const { data: history } = await call('/admin/links', { cookie: admin });
  assert.equal(history[0].status, 'used');
  assert.equal(history[0].createdBy, adminCredentials.username);
  assert.equal(history[0].usedBy, me.username);
  assert.equal(Date.parse(history[0].expiresAt) - Date.parse(history[0].createdAt), 24 * 60 * 60 * 1000);
  assert.equal('token' in history[0], false);

  const profileUpdate = await call('/me', {
    method: 'PATCH',
    cookie: peer,
    body: { displayName: 'Crew Peer', phone: '+1 (415) 555-0106', sharePhone: false, areas: ['Eastside'] },
  });
  assert.equal(profileUpdate.status, 200);
  assert.equal(profileUpdate.data.phone, '+14155550106');
  assert.deepEqual(profileUpdate.data.areas, ['Eastside']);
  const { data: privateCrew } = await call('/crew', { cookie: admin });
  assert.deepEqual(privateCrew.find(member => member.id === 2), {
    id: 2, displayName: 'Crew Peer', phone: null, availableToChat: false,
  });
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { sharePhone: true } })).status, 200);
  const { data: sharedCrew } = await call('/crew', { cookie: admin });
  assert.equal(sharedCrew.find(member => member.id === 2).phone, '+14155550106');

  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { isAdmin: true } })).status, 400);
});

test('reset supersession, access changes, and same-origin checks protect sessions', async t => {
  const { call, admin } = await fixture(t);
  const inviteToken = await invite(call, admin);
  const registration = await register(call, inviteToken, 'crew-peer');
  assert.equal(registration.status, 204);
  const peer = registration.cookie;
  const login = await call('/auth/login', { method: 'POST', body: { username: 'CREW-PEER', password: peerPassword } });
  assert.equal(login.status, 204);
  assert.equal((await call('/auth/logout', {
    method: 'POST', cookie: peer, headers: { Origin: 'https://foreign.example' },
  })).status, 403);
  assert.equal((await call('/me', { cookie: peer })).status, 200);
  assert.equal((await call('/admin/members/1', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 403);
  assert.equal((await call('/admin/members/1', { method: 'PATCH', cookie: admin, body: { isAdmin: false } })).status, 403);

  const reset = () => call('/admin/links', { method: 'POST', cookie: admin, body: { kind: 'reset', memberId: 2 } });
  const oldToken = (await reset()).data.token;
  const newToken = (await reset()).data.token;
  assert.equal((await call('/links/' + oldToken)).status, 404);
  assert.deepEqual((await call('/links/' + newToken)).data, { kind: 'reset' });
  const replacementPassword = 'updated-test-password';
  const body = { token: newToken, password: replacementPassword };
  const replacement = await call('/auth/reset', { method: 'POST', body });
  assert.equal(replacement.status, 204);
  assert.equal((await call('/auth/reset', { method: 'POST', body })).status, 404);
  assert.equal((await call('/auth/login', { method: 'POST', body: { username: 'crew-peer', password: peerPassword } })).status, 401);
  assert.equal((await call('/me', { cookie: peer })).status, 401);
  assert.equal((await call('/me', { cookie: login.cookie })).status, 401);
  assert.equal((await call('/me', { cookie: replacement.cookie })).status, 200);

  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { isAdmin: true } })).status, 200);
  assert.equal((await call('/admin/members', { cookie: replacement.cookie })).status, 200);
  const peerInvite = await invite(call, replacement.cookie);
  const { data: links } = await call('/admin/links', { cookie: admin });
  assert.equal(links[0].createdBy, 'crew-peer');
  assert.equal((await call('/admin/links/' + links[0].id, { method: 'DELETE', cookie: admin })).status, 204);
  assert.equal((await call('/links/' + peerInvite)).status, 404);
  assert.equal((await call('/admin/links', { cookie: admin })).data[0].status, 'revoked');
  const toRevoke = (await reset()).data.token;
  assert.equal((await call('/links/' + toRevoke)).status, 200);
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await call('/links/' + toRevoke)).status, 404);
  assert.equal((await call('/me', { cookie: replacement.cookie })).status, 401);
  assert.equal((await call('/auth/login', { method: 'POST', body: { username: 'crew-peer', password: replacementPassword } })).status, 401);
  assert.equal((await call('/crew', { cookie: admin })).data.length, 1);

  assert.equal((await call('/auth/logout', { method: 'POST', cookie: admin })).status, 204);
  assert.equal((await call('/me', { cookie: admin })).status, 401);
});

test('expired links and sessions reject access, and admin bootstrap does not overwrite members', async t => {
  const { call, admin, path } = await fixture(t);
  const token = await invite(call, admin);
  const db = await openDatabase(path);
  try {
    assert.equal(await bootstrapAdmin(db, adminCredentials.username, 'different-test-password'), undefined);
    await db.run(sql => sql.query('UPDATE access_links SET expires_at = 0'));
    assert.equal((await call('/links/' + token)).status, 404);
    assert.equal((await call('/admin/links', { cookie: admin })).data[0].status, 'expired');
    await db.run(sql => sql.query('UPDATE sessions SET expires_at = 0'));
    assert.equal((await call('/me', { cookie: admin })).status, 401);
  } finally {
    await db.onApplicationShutdown();
  }
  assert.equal((await call('/auth/login', { method: 'POST', body: adminCredentials })).status, 204);
});

test('sign-in attempts are rate limited and become available again after the interval', async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const call = await start(t, ':memory:');
  const login = () => call('/auth/login', { method: 'POST', body: adminCredentials });
  for (let attempt = 0; attempt < 15; attempt++) assert.equal((await login()).status, 401);
  assert.equal((await login()).status, 429);
  t.mock.timers.setTime(now + 15 * 60_000);
  assert.equal((await login()).status, 401);
});

test('Pacific availability finds distinct full-duration suggestions and confirms only for the organizer', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'scheduler')).cookie;
  const guest = (await register(call, await invite(call, admin), 'no-response')).cookie;
  const { status, data: event } = await call('/meetups', {
    method: 'POST',
    cookie: admin,
    body: { title: 'Fall back', startDate: '2026-11-01', endDate: '2026-11-01', durationMinutes: 60 },
  });
  assert.equal(status, 201);
  const path = '/meetups/' + event.id;
  const save = (cookie, windows) => call(path + '/availability', { method: 'PUT', cookie, body: { windows } });
  const organizerWindows = [
    { start: '2026-11-01T07:37:00.000Z', end: '2026-11-01T08:14:00.000Z' },
    { start: '2026-11-01T08:14:00.000Z', end: '2026-11-01T08:49:00.000Z' },
  ];
  const guestWindows = [
    { start: '2026-11-01T07:49:00.000Z', end: '2026-11-01T09:06:00.000Z' },
    { start: '2026-11-02T06:00:00.000Z', end: '2026-11-02T08:00:00.000Z' },
  ];
  assert.equal((await save(admin, organizerWindows)).status, 204);
  assert.equal((await save(peer, guestWindows)).status, 204);
  assert.equal((await save(admin, [
    { start: '2026-11-01T06:59:00.000Z', end: '2026-11-01T08:14:00.000Z' },
  ])).status, 400);

  const { data: organizer } = await call(path, { cookie: admin });
  const { data: emptyGuest } = await call(path, { cookie: guest });
  assert.deepEqual(organizer.windows, organizerWindows);
  assert.deepEqual(emptyGuest.windows, []);
  assert.equal(organizer.responded, 2);
  assert.equal(organizer.total, 3);
  assert.deepEqual(organizer.suggestions, [
    { start: '2026-11-01T07:49:00.000Z', end: '2026-11-01T08:49:00.000Z', count: 2, includesMe: true },
    { start: '2026-11-02T06:00:00.000Z', end: '2026-11-02T07:00:00.000Z', count: 1, includesMe: false },
    { start: '2026-11-02T07:00:00.000Z', end: '2026-11-02T08:00:00.000Z', count: 1, includesMe: false },
  ]);
  assert.deepEqual(emptyGuest.suggestions, organizer.suggestions.map(item => ({ ...item, includesMe: false })));
  assert.equal((await save(peer, [])).status, 204);
  assert.equal((await call(path, { cookie: admin })).data.responded, 1);
  assert.equal((await save(peer, guestWindows)).status, 204);

  const confirm = (cookie, start) => call(path + '/confirm', { method: 'POST', cookie, body: { start } });
  const chosen = '2026-11-01T07:49:00.000Z';
  assert.equal((await confirm(peer, chosen)).status, 403);
  assert.equal((await confirm(admin, '2026-11-02T07:01:00.000Z')).status, 400);
  assert.equal((await confirm(admin, chosen)).status, 204);
  assert.equal((await confirm(admin, chosen)).status, 409);
  assert.equal((await save(peer, [])).status, 409);
  assert.equal((await call(path, { cookie: guest })).data.confirmedStart, chosen);
  assert.equal((await call('/meetups', { cookie: guest })).data[0].confirmedStart, chosen);
});

test('suggestions omit elapsed times and use the remainder of a window in progress', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-01T20:12:34.000Z') });
  const { call, admin } = await fixture(t);
  const { data: event } = await call('/meetups', {
    method: 'POST',
    cookie: admin,
    body: { title: 'Today and yesterday', startDate: '2026-11-30', endDate: '2026-12-01', durationMinutes: 60 },
  });
  const path = '/meetups/' + event.id;
  const expired = { start: '2026-11-30T18:00:00.000Z', end: '2026-11-30T19:30:00.000Z' };
  const ongoing = { start: '2026-12-01T20:00:00.000Z', end: '2026-12-01T21:30:00.000Z' };
  const save = windows => call(path + '/availability', { method: 'PUT', cookie: admin, body: { windows } });
  assert.equal((await save([expired])).status, 204);
  assert.deepEqual((await call(path, { cookie: admin })).data.suggestions, []);
  assert.equal((await save([expired, ongoing])).status, 204);
  const { data: pending } = await call(path, { cookie: admin });
  assert.deepEqual(pending.suggestions, [
    { start: '2026-12-01T20:13:00.000Z', end: '2026-12-01T21:13:00.000Z', count: 1, includesMe: true },
  ]);
  const confirm = start => call(path + '/confirm', { method: 'POST', cookie: admin, body: { start } });
  assert.equal((await confirm(expired.start)).status, 400);
  assert.equal((await confirm(pending.suggestions[0].start)).status, 204);
  t.mock.timers.setTime(Date.parse('2026-12-02T20:00:00.000Z'));
  assert.equal((await call(path, { cookie: admin })).data.confirmedStart, pending.suggestions[0].start);
});

test('chat availability uses saved windows only while the member opts in', async t => {
  const { call, admin } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'chat-peer')).cookie;
  const now = Date.now();
  const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles' });
  const startDate = dateFormat.format(now - 300_000);
  const endDate = dateFormat.format(now + 300_000);
  const { data: event } = await call('/meetups', {
    method: 'POST', cookie: admin, body: { title: 'Today', startDate, endDate, durationMinutes: 30 },
  });
  const save = windows => call('/meetups/' + event.id + '/availability', {
    method: 'PUT', cookie: peer, body: { windows },
  });
  assert.equal((await save([
    { start: new Date(now - 300_000).toISOString(), end: new Date(now + 300_000).toISOString() },
  ])).status, 204);
  const available = async () => (await call('/crew', { cookie: admin })).data.find(member => member.id === 2).availableToChat;
  assert.equal(await available(), true);
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { shareChat: false } })).status, 200);
  assert.equal(await available(), false);
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { shareChat: true } })).status, 200);
  assert.equal((await save([])).status, 204);
  assert.equal(await available(), false);
});
