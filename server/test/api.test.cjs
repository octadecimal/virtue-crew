const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { DataSource } = require('typeorm');
const { bootstrapAdmin } = require('../dist/admin.js');
const { Database, openDatabase } = require('../dist/database.js');
const { createApp } = require('../dist/main.js');
const { InitialSchema1760000000000 } = require('../dist/migration.js');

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
  assert.equal((await call('/me/availability')).status, 401);
  assert.equal((await call('/me/availability', { method: 'PUT', body: { windows: [], weekly: [] } })).status, 401);
  assert.equal((await call('/me/availability', { method: 'PATCH', body: { add: [], remove: [] } })).status, 401);
});

test('admin users include last successful sign-in and deactivated accounts', async t => {
  const now = Date.parse('2026-11-01T12:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, admin } = await fixture(t);
  const body = { username: 'manual-user', password: 'manual-test-password' };
  assert.equal((await call('/admin/members', { method: 'POST', cookie: admin, body })).status, 201);
  const users = async () => (await call('/admin/members', { cookie: admin })).data;
  assert.equal((await users()).find(user => user.username === 'crew-admin').lastLoginAt, new Date(now).toISOString());
  assert.equal((await users()).find(user => user.username === body.username).lastLoginAt, null);
  t.mock.timers.tick(1000);
  assert.equal((await call('/auth/login', { method: 'POST', body: { ...body, password: 'incorrect-password' } })).status, 401);
  assert.equal((await users()).find(user => user.username === body.username).lastLoginAt, null);
  const login = await call('/auth/login', { method: 'POST', body });
  assert.equal(login.status, 204);
  const user = (await users()).find(user => user.username === body.username);
  assert.equal(user.lastLoginAt, new Date(now + 1000).toISOString());
  t.mock.timers.tick(1000);
  await call('/me', { cookie: login.cookie });
  assert.equal((await users()).find(item => item.id === user.id).lastLoginAt, user.lastLoginAt);
  assert.equal((await call(`/admin/members/${user.id}`, { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await users()).find(item => item.id === user.id).active, false);
  const peer = await register(call, await invite(call, admin), 'invited-user');
  assert.equal(peer.status, 204);
  assert.equal((await users()).find(item => item.username === 'invited-user').lastLoginAt, new Date(now + 2000).toISOString());
  const peerId = (await users()).find(item => item.username === 'invited-user').id;
  const link = await call('/admin/links', { method: 'POST', cookie: admin, body: { kind: 'reset', memberId: peerId } });
  t.mock.timers.tick(1000);
  assert.equal((await call('/auth/reset', { method: 'POST', body: { token: link.data.token, password: 'replacement-password' } })).status, 204);
  assert.equal((await users()).find(item => item.id === peerId).lastLoginAt, new Date(now + 3000).toISOString());
});

test('admins can create ordinary members without an invitation or session', async t => {
  const { call, admin } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'crew-peer')).cookie;
  const beforeLinks = (await call('/admin/links', { cookie: admin })).data;
  const body = { username: 'manual-user', password: 'manual-test-password' };
  const create = (cookie, payload = body) => call('/admin/members', { method: 'POST', cookie, body: payload });
  assert.equal((await create()).status, 401);
  assert.equal((await create(peer)).status, 403);
  assert.equal((await create(admin, { ...body, username: 'bad name' })).status, 400);
  assert.equal((await create(admin, { ...body, password: 'short' })).status, 400);
  assert.equal((await create(admin, { ...body, isAdmin: true })).status, 400);
  const result = await create(admin);
  assert.equal(result.status, 201);
  assert.equal(result.cookie, undefined);
  assert.equal(result.data.username, 'manual-user');
  assert.equal((await create(admin, { ...body, username: 'MANUAL-USER' })).status, 409);
  assert.deepEqual((await call('/admin/links', { cookie: admin })).data, beforeLinks);
  assert.equal((await call('/me', { cookie: admin })).status, 200);
  const login = await call('/auth/login', { method: 'POST', body });
  assert.equal(login.status, 204);
  const member = (await call('/me', { cookie: login.cookie })).data;
  assert.equal(member.username, body.username);
  assert.equal(member.displayName, body.username);
  assert.equal(member.isAdmin, false);
  assert.equal((await call('/admin/members', { cookie: login.cookie })).status, 403);
});

test('an admin can reset the database after reauthentication', async t => {
  const { call, admin, path } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'crew-peer')).cookie;
  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query("INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id) VALUES ('Test', '2026-01-01', '2026-01-02', 60, 1)"));
    await db.run(sql => sql.query('INSERT INTO member_availability(member_id, start, end) VALUES (2, 1, 2)'));
  } finally { await db.onApplicationShutdown(); }
  const body = { currentPassword: adminCredentials.password, newPassword: 'replacement-password' };
  const reset = (cookie, payload = body, headers = {}) => call('/admin/database/reset', { method: 'POST', cookie, body: payload, headers });
  assert.equal((await reset(undefined)).status, 401);
  assert.equal((await reset(peer)).status, 403);
  assert.equal((await reset(admin, body, { Origin: 'https://foreign.example' })).status, 403);
  assert.equal((await reset(admin, { ...body, newPassword: 'short' })).status, 400);
  assert.equal((await reset(admin, { ...body, currentPassword: 'wrong-password' })).status, 403);
  assert.equal((await call('/me', { cookie: admin })).status, 200);
  const result = await reset(admin);
  assert.equal(result.status, 204);
  assert.match(result.headers.get('set-cookie'), /virtue_session=;/);
  assert.equal((await call('/me', { cookie: admin })).status, 401);
  assert.equal((await call('/me', { cookie: peer })).status, 401);
  assert.equal((await call('/auth/login', { method: 'POST', body: adminCredentials })).status, 401);
  const login = await call('/auth/login', { method: 'POST', body: { username: 'dylanh', password: body.newPassword } });
  assert.equal(login.status, 204);
  assert.deepEqual((await call('/admin/members', { cookie: login.cookie })).data.map(m => [m.username, m.isAdmin, m.active]), [['dylanh', true, true]]);
  assert.deepEqual((await call('/admin/links', { cookie: login.cookie })).data, []);
  assert.deepEqual((await call('/meetups', { cookie: login.cookie })).data, []);
  const check = await openDatabase(path);
  try {
    assert.equal((await check.run(sql => sql.query('SELECT COUNT(*) AS count FROM member_availability')))[0].count, 0);
  } finally { await check.onApplicationShutdown(); }
});

test('a database reset rolls back if the replacement account cannot be created', async t => {
  const { call, admin, path } = await fixture(t);
  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query("CREATE TRIGGER reject_root BEFORE INSERT ON members BEGIN SELECT RAISE(ABORT, 'test failure'); END"));
    assert.equal((await call('/admin/database/reset', { method: 'POST', cookie: admin, body: { currentPassword: adminCredentials.password, newPassword: 'replacement-password' } })).status, 500);
    assert.equal((await call('/me', { cookie: admin })).status, 200);
  } finally { await db.onApplicationShutdown(); }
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
  const save = (cookie, windows) => call('/me/availability', {
    method: 'PUT', cookie, body: { windows, weekly: [] },
  });
  const organizerWindows = [
    { start: '2026-11-01T07:37:00.000Z', end: '2026-11-01T08:14:00.000Z' },
    { start: '2026-11-01T08:14:00.000Z', end: '2026-11-01T08:49:00.000Z' },
  ];
  const guestWindows = [
    { start: '2026-11-01T07:49:00.000Z', end: '2026-11-01T09:06:00.000Z' },
    { start: '2026-11-02T06:00:00.000Z', end: '2026-11-02T10:00:00.000Z' },
    { start: '2026-11-03T06:00:00.000Z', end: '2026-11-03T10:00:00.000Z' },
  ];
  assert.equal((await save(admin, organizerWindows)).status, 204);
  assert.equal((await save(peer, guestWindows)).status, 204);
  assert.equal((await save(admin, [
    { start: '2026-11-01T08:14:00.000Z', end: '2026-11-01T08:14:00.000Z' },
  ])).status, 400);

  const { data: organizer } = await call(path, { cookie: admin });
  const { data: emptyGuest } = await call(path, { cookie: guest });
  assert.deepEqual((await call('/me/availability', { cookie: admin })).data, { windows: organizerWindows, weekly: [] });
  assert.deepEqual((await call('/me/availability', { cookie: guest })).data, { windows: [], weekly: [] });
  assert.equal('windows' in organizer, false);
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
  assert.equal((await save(peer, [])).status, 204);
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
  const save = windows => call('/me/availability', { method: 'PUT', cookie: admin, body: { windows, weekly: [] } });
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

test('chat availability follows weekly overnight exceptions and only appears while the member opts in', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-03-09T07:30:00.000Z') });
  const { call, admin } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'chat-peer')).cookie;
  const save = exceptions => call('/me/availability', {
    method: 'PUT', cookie: peer, body: {
      windows: [], weekly: [{ days: [0], start: '23:00', end: '01:00', exceptions }],
    },
  });
  assert.equal((await save([])).status, 204);
  const available = async () => (await call('/crew', { cookie: admin })).data.find(member => member.id === 2).availableToChat;
  assert.equal(await available(), true);
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { shareChat: false } })).status, 200);
  assert.equal(await available(), false);
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { shareChat: true } })).status, 200);
  assert.equal((await save([{ date: '2026-03-08', start: null, end: null }])).status, 204);
  assert.equal(await available(), false);
});

test('weekly rules stay on Pacific wall time and a dated exception replaces one occurrence', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-02-28T10:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const availability = {
    windows: [],
    weekly: [{ days: [0], start: '09:00', end: '10:00', exceptions: [
      { date: '2026-03-15', start: '16:00', end: '17:00' },
    ] }],
  };
  const save = body => call('/me/availability', { method: 'PUT', cookie: admin, body });
  assert.equal((await save(availability)).status, 204);
  for (const exception of [
    { date: '2026-02-29', start: null, end: null },
    { date: '2026-03-08', start: null, end: '10:30' },
    { date: '2026-03-08', start: '09:00', end: '09:00' },
    { date: '2026-03-09', start: null, end: null },
  ]) {
    assert.equal((await save({ ...availability, weekly: [{ ...availability.weekly[0], exceptions: [exception] }] })).status, 400);
  }
  assert.deepEqual((await call('/me/availability', { cookie: admin })).data, availability);
  const { data: event } = await call('/meetups', {
    method: 'POST',
    cookie: admin,
    body: { title: 'Spring forward', startDate: '2026-03-01', endDate: '2026-03-15', durationMinutes: 60 },
  });
  const { data: meetup } = await call('/meetups/' + event.id, { cookie: admin });
  assert.deepEqual(meetup.suggestions.map(suggestion => suggestion.start), [
    '2026-03-01T17:00:00.000Z',
    '2026-03-08T16:00:00.000Z',
    '2026-03-15T23:00:00.000Z',
  ]);
});

test('a weekly entry covers several weekdays and exceptions affect only their dates', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-03T17:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const rule = {
    days: [1, 2, 3, 4, 5], start: '09:00', end: '10:00', exceptions: [
      { date: '2026-04-06', start: null, end: null },
      { date: '2026-04-08', start: '16:00', end: '17:00' },
    ],
  };
  const save = rule => call('/me/availability', { method: 'PUT', cookie: admin, body: { windows: [], weekly: [rule] } });
  assert.equal((await save(rule)).status, 204);
  for (const days of [[], [1, 3, 3], [1, 3, 7], [2, 3]]) {
    assert.equal((await save({ ...rule, days })).status, 400);
  }
  assert.deepEqual((await call('/me/availability', { cookie: admin })).data, { windows: [], weekly: [rule] });
  const starts = async (startDate, endDate) => {
    const { status, data: { id } } = await call('/meetups', {
      method: 'POST', cookie: admin, body: { title: 'Work week', startDate, endDate, durationMinutes: 60 },
    });
    assert.equal(status, 201);
    return (await call('/meetups/' + id, { cookie: admin })).data.suggestions.map(window => window.start);
  };
  assert.deepEqual(await starts('2026-04-06', '2026-04-10'), [
    '2026-04-07T16:00:00.000Z',
    '2026-04-08T23:00:00.000Z',
    '2026-04-09T16:00:00.000Z',
  ]);
  assert.deepEqual(await starts('2026-04-15', '2026-04-15'), ['2026-04-15T16:00:00.000Z']);
});

test('suggestions compare late overlap with candidates that cross an expansion boundary', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2025-12-31T10:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'late-peer')).cookie;
  const guest = (await register(call, await invite(call, admin), 'late-guest')).cookie;
  const { data: event } = await call('/meetups', {
    method: 'POST',
    cookie: admin,
    body: { title: 'Long range', startDate: '2026-01-04', endDate: '2026-04-01', durationMinutes: 60 },
  });
  const save = (cookie, windows, weekly = []) => call('/me/availability', {
    method: 'PUT', cookie, body: { windows, weekly },
  });
  const crossing = { start: '2026-02-01T07:30:00.000Z', end: '2026-02-01T08:30:00.000Z' };
  const late = { start: '2026-03-29T06:30:00.000Z', end: '2026-03-29T07:30:00.000Z' };
  assert.equal((await save(admin, [], [{ days: [6], start: '23:30', end: '01:30', exceptions: [] }])).status, 204);
  assert.equal((await save(peer, [crossing, late])).status, 204);
  assert.equal((await save(guest, [late])).status, 204);
  const { data: meetup } = await call('/meetups/' + event.id, { cookie: admin });
  assert.deepEqual(meetup.suggestions, [
    { ...late, count: 3, includesMe: true },
    { ...crossing, count: 2, includesMe: true },
    { start: '2026-01-04T08:00:00.000Z', end: '2026-01-04T09:00:00.000Z', count: 1, includesMe: true },
  ]);
});

test('upgrading preserves confirmed meetups and deduplicates a member’s legacy windows', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-migration-'));
  const path = join(directory, 'test.sqlite');
  const legacy = new DataSource({
    type: 'better-sqlite3', database: path, migrations: [InitialSchema1760000000000], migrationsRun: true,
  });
  const startTime = '2027-01-05T19:00:00.000Z';
  const endTime = '2027-01-05T20:00:00.000Z';
  await legacy.initialize();
  try {
    await bootstrapAdmin(new Database(legacy), adminCredentials.username, adminCredentials.password);
    await legacy.manager.transaction(async db => {
      await db.query(`
        INSERT INTO meetups VALUES
          (1, 'Confirmed', '2027-01-05', '2027-01-05', 30, 1, ?),
          (2, 'Pending', '2027-01-05', '2027-01-05', 30, 1, NULL)
      `, [Date.parse(startTime)]);
      await db.query('INSERT INTO availability VALUES (1, 1, ?, ?), (2, 1, ?, ?)',
        [Date.parse(startTime), Date.parse(endTime), Date.parse(startTime), Date.parse(endTime)]);
      for (let index = 1; index <= 1500; index++) {
        await db.query('INSERT INTO availability VALUES (1, 1, ?, ?)',
          [Date.parse(startTime) + index, Date.parse(endTime)]);
      }
    });
  } finally {
    await legacy.destroy();
  }
  const call = await start(t, path, directory);
  const migrated = await openDatabase(path);
  try {
    assert.equal((await migrated.run(db => db.query('SELECT last_login_at FROM members')))[0].last_login_at, null);
  } finally { await migrated.onApplicationShutdown(); }
  const { cookie } = await call('/auth/login', { method: 'POST', body: adminCredentials });
  const { data } = await call('/me/availability', { cookie });
  assert.equal(data.windows.length, 1501);
  assert.deepEqual(data.windows[0], { start: startTime, end: endTime });
  assert.deepEqual(data.weekly, []);
  assert.equal((await call('/me/availability', { method: 'PUT', cookie, body: data })).status, 413);
  const patch = (body) => call('/me/availability', { method: 'PATCH', cookie, body });
  const edited = { start: '2027-01-05T18:00:00.000Z', end: endTime };
  const unrelated = { start: '2027-01-06T19:00:00.000Z', end: '2027-01-06T20:00:00.000Z' };
  const weekly = [{ days: [1, 2], start: '09:00', end: '10:00', exceptions: [] }];
  const results = await Promise.all([
    patch({ add: [edited], remove: [data.windows[0]] }),
    patch({ add: [unrelated], remove: [] }),
    patch({ add: [], remove: [], weekly }),
  ]);
  assert.deepEqual(results.map(result => result.status), [204, 204, 204]);
  const expected = { windows: [edited, ...data.windows.slice(1), unrelated], weekly };
  assert.deepEqual((await call('/me/availability', { cookie })).data, expected);
  assert.equal((await patch({ add: [], remove: [edited], weekly: null })).status, 400);
  assert.deepEqual((await call('/me/availability', { cookie })).data, expected);
  assert.equal((await call('/meetups/1', { cookie })).data.confirmedStart, startTime);
});
