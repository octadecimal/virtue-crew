const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { once }: typeof import('node:events') = require('node:events');
const { io }: typeof import('socket.io-client') = require('socket.io-client');
const { execFileSync }: typeof import('node:child_process') = require('node:child_process');
const { createHash, generateKeyPairSync, sign }: typeof import('node:crypto') = require('node:crypto');
const { mkdtemp, rm, writeFile }: typeof import('node:fs/promises') = require('node:fs/promises');
const { tmpdir }: typeof import('node:os') = require('node:os');
const { dirname, join }: typeof import('node:path') = require('node:path');
const { test }: typeof import('node:test') = require('node:test');
const { DataSource }: typeof import('typeorm') = require('typeorm');
const { OAuth2Client }: typeof import('google-auth-library') = require('google-auth-library');
const sharp: typeof import('sharp') = require('sharp');
const { bootstrapAdmin }: typeof import('../src/admin.js') = require('../dist/admin.js');
const { proposalScheduleFits }: typeof import('../src/availability.js') = require('../dist/availability.js');
const { ChatNotices }: typeof import('../src/chat.js') = require('../dist/chat.js');
const { Accounts }: typeof import('../src/auth.js') = require('../dist/auth.js');
const { hashPassword, newToken, tokenHash, verifyPassword }: typeof import('../src/credentials.js') = require('../dist/credentials.js');
const { chatPosts }: typeof import('../src/daily-content.js') = require('../dist/daily-content.js');
const { Database, openDatabase }: typeof import('../src/database.js') = require('../dist/database.js');
const { databaseScenarios, removeSeededData }: typeof import('../src/database-scenarios.js') = require('../dist/database-scenarios.js');
const { createApp }: typeof import('../src/main.js') = require('../dist/main.js');
const { Notifications }: typeof import('../src/notifications.js') = require('../dist/notifications.js');
const {
  InitialSchema1760000000000, MemberAvailability1760000000001, RootAdmin1760000000002,
  MemberLastLogin1760000000003, MemberProfileEdited1760000000004, MemberEmail1760000000005,
}: typeof import('../src/migration.js') = require('../dist/migration.js');
const { day, legacyTimeZone, minute, zonedTime }: typeof import('../src/schedule.js') = require('../dist/schedule.js');

const migrationTypes: typeof import('../src/migration.js') = require('../dist/migration.js');

test('meetup photos use the confirmed start of each occurrence on the server', async t => {
  const now = Date.parse('2027-03-01T18:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const create = (body: object) => call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Photo timing', startDate: '2027-03-07', endDate: '2027-03-07', durationMinutes: 60, ...body,
  } });
  const unscheduled = await create({});
  assert.equal(unscheduled.status, 201);
  const weekly = await create({
    start: '2027-03-07T17:00:00Z', acknowledgeAvailability: true,
    recurrence: { key: 'photo-timing-weekly', endDate: null, acknowledgeDst: true },
  });
  assert.equal(weekly.status, 201);
  const [first, second] = await materializedDates(call, admin, recurrenceId(weekly.data), [0, 1]);
  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query('UPDATE meetups SET confirmed_start = proposed_start WHERE id IN (?, ?)', [first.id, second.id]));
    const setting = (id: number) => call(`/meetups/${id}`, { method: 'PATCH', cookie: admin, body: { photosOpen: true } });
    const photos = (id: number) => call(`/meetups/${id}/photos`, { cookie: admin });
    const photo = (await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toBuffer()).toString('base64');
    const upload = (id: number, clientId: string) => call(`/meetups/${id}/photos`, {
      method: 'POST', cookie: admin, body: { photo, clientId, consent: true },
    });
    assert.equal((await setting(unscheduled.data.id)).status, 409);
    assert.equal((await upload(unscheduled.data.id, 'unscheduled')).status, 409);
    assert.deepEqual((await photos(unscheduled.data.id)).data, { photosOpen: false, ownCount: 0, items: [] });

    const firstStart = Date.parse(required(first.proposedStart));
    const secondStart = Date.parse(required(second.proposedStart));
    t.mock.timers.setTime(firstStart - 1);
    assert.equal((await setting(first.id)).status, 409);
    assert.equal((await upload(first.id, 'first')).status, 409);
    assert.deepEqual((await photos(first.id)).data, { photosOpen: false, ownCount: 0, items: [] });
    t.mock.timers.setTime(firstStart);
    assert.deepEqual((await photos(first.id)).data, { photosOpen: true, ownCount: 0, items: [] });
    const saved = await upload(first.id, 'first');
    assert.equal(saved.status, 201);
    const { id: photoId } = saved.data as { id: number };
    assert.equal((await setting(second.id)).status, 409);
    assert.equal((await upload(second.id, 'second')).status, 409);
    assert.deepEqual((await photos(second.id)).data, { photosOpen: false, ownCount: 0, items: [] });
    t.mock.timers.setTime(secondStart + 1);
    await db.run(sql => sql.query('UPDATE meetups SET confirmed_start = NULL WHERE id = ?', [second.id]));
    assert.equal((await setting(second.id)).status, 409);
    assert.equal((await upload(second.id, 'second')).status, 409);
    await db.run(sql => sql.query('UPDATE meetups SET confirmed_start = proposed_start WHERE id = ?', [second.id]));
    assert.equal((await upload(second.id, 'second')).status, 201);

    const crew = '/chat/crew/messages';
    const share = (clientId: string) => call(crew, { method: 'POST', cookie: admin, body: { clientId, meetupPhotoId: photoId } });
    const sent = await share('before-reschedule');
    assert.equal(sent.status, 201);
    const image = `/meetups/${first.id}/photos/${photoId}/image`;
    const rescheduled = secondStart + day;
    await db.run(sql => sql.query('UPDATE meetups SET confirmed_start = NULL, proposed_start = ? WHERE id = ?', [rescheduled, first.id]));
    assert.equal((await setting(first.id)).status, 409);
    assert.equal((await upload(first.id, 'first')).status, 409);
    assert.deepEqual((await photos(first.id)).data, { photosOpen: false, ownCount: 0, items: [] });
    assert.equal((await call(image, { cookie: admin })).status, 404);
    assert.equal((await share('during-reschedule')).status, 400);
    const card = (await call(crew, { cookie: admin })).data.find(row => row.id === sent.data.id);
    assert.ok(card && 'meetupPhoto' in card);
    assert.equal(card.meetupPhoto?.photoUrl, null);
    await db.run(sql => sql.query('UPDATE meetups SET confirmed_start = proposed_start WHERE id = ?', [first.id]));
    t.mock.timers.setTime(rescheduled - 1);
    assert.equal((await call(image, { cookie: admin })).status, 404);
    assert.deepEqual((await share('before-reschedule')).data.meetupPhoto, {
      photoId, meetupId: first.id, title: 'Photo timing', photoUrl: null, availableAt: rescheduled,
    });
    t.mock.timers.setTime(rescheduled);
    assert.equal((await call(image, { cookie: admin })).status, 200);
    assert.deepEqual((await upload(first.id, 'first')).data, saved.data);
    assert.equal((await share('before-reschedule')).data.meetupPhoto?.photoUrl, '/api' + image);
  } finally {
    await db.onApplicationShutdown();
  }
});

async function setPhotoFixtureStart(path: string, id: number, start: number | null = Date.now()) {
  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query('UPDATE meetups SET confirmed_start = ? WHERE id = ?', [start, id]));
  } finally {
    await db.onApplicationShutdown();
  }
}

test('shared meetup photos enforce crew access, consent, correct image encoding and removal', async t => {
  const { call, admin, path } = await fixture(t);
  const { cookie: host } = await register(call, await invite(call, admin), 'photo-host');
  const { cookie: peer } = await register(call, await invite(call, admin), 'photo-peer');
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { displayName: 'Photo Peer', showMeetupAttendance: false } })).status, 200);
  const meetup = await call('/meetups', { method: 'POST', cookie: host, body: {
    title: 'Photo walk', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60,
  } });
  assert.equal(meetup.status, 201);
  await setPhotoFixtureStart(path, meetup.data.id);
  const route = `/meetups/${meetup.data.id}` as const;
  const photos = `${route}/photos`;
  const photo = (await sharp({ create: { width: 4, height: 2, channels: 3, background: 'red' } })
    .withMetadata({ orientation: 6 }).withExifMerge({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '1/1 2/1 3/1' } })
    .jpeg().toBuffer()).toString('base64');
  const original = await sharp(Buffer.from(photo, 'base64')).metadata();
  assert.equal(original.orientation, 6);
  assert.ok(original.exif?.includes(Buffer.from([0x25, 0x88, 0x04, 0x00])), 'Fixture has an EXIF GPS IFD pointer');
  const upload = (body: object, cookie = peer) => call(photos, { method: 'POST', cookie, body });
  const input = { photo, clientId: 'one', consent: true };
  assert.equal((await call(photos)).status, 401);
  assert.deepEqual((await call(photos, { cookie: peer })).data, { photosOpen: true, ownCount: 0, items: [] });
  const setting = (cookie: Session, photosOpen: unknown) => call(route, { method: 'PATCH', cookie, body: { photosOpen } });
  assert.equal((await setting(host, false)).status, 204);
  assert.deepEqual((await call(photos, { cookie: peer })).data, { photosOpen: false, ownCount: 0, items: [] });
  assert.equal((await upload(input)).status, 409);
  assert.equal((await setting(peer, true)).status, 403);
  assert.equal((await setting(host, 'true')).status, 400);
  assert.equal((await setting(host, true)).status, 204);
  assert.equal((await upload({ ...input, consent: 'true' })).status, 400);
  assert.equal((await upload({ photo, clientId: 'missing' })).status, 400);
  assert.equal((await upload({ ...input, photo: 'aW52YWxpZA==' })).status, 400);
  const noisy = Buffer.concat(Array.from({ length: 23438 }, (_, index) => createHash('sha256').update(String(index)).digest()));
  const smallJpeg = await sharp(noisy.subarray(0, 500 * 500 * 3), {
    raw: { width: 500, height: 500, channels: 3 },
  }).jpeg({ quality: 18 }).toBuffer();
  assert.ok(smallJpeg.toString('base64').length < 65536);
  assert.match(errorMessage((await upload({ ...input, photo: smallJpeg.toString('base64') })).data), /too large after processing/);
  const submitted = await upload(input);
  assert.equal(submitted.status, 201);
  const { id: photoId } = submitted.data as { id: number };
  const url = `${photos}/${photoId}/image`;
  assert.equal((await call(url)).status, 401);
  assert.equal((await call(`/meetups/${meetup.data.id + 1}/photos/${photoId}/image`, { cookie: peer })).status, 404);
  const image = await call(url, { cookie: host });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('cache-control'), 'no-store');
  assert.equal(image.headers.get('content-type'), 'image/jpeg');
  const { width, height, orientation, exif } = await sharp(imageBytes(image.data)).metadata();
  assert.deepEqual({ width, height, orientation, exif }, { width: 2, height: 4, orientation: undefined, exif: undefined });
  assert.deepEqual((await upload(input)).data, submitted.data);
  assert.equal((await upload({ ...input, photo: photo.replace(/^./, 'A') })).status, 409);
  const collection = await call(photos, { cookie: peer });
  assert.deepEqual(collection.data, {
    photosOpen: true, ownCount: 1, items: [{
      id: photoId, uploaderId: 3, displayName: 'Photo Peer', createdAt: (submitted.data as { createdAt: number }).createdAt,
      photoUrl: '/api' + url, canRemove: true,
    }],
  });
  assert.equal((await setting(admin, false)).status, 204);
  assert.equal((await upload({ ...input, clientId: 'closed' })).status, 409);
  assert.deepEqual((await upload(input)).data, submitted.data);
  const remove = (cookie: Session, body?: object) => call(`${photos}/${photoId}`, { method: 'DELETE', cookie, body });
  assert.equal((await remove(host)).status, 403);
  const blocked = await call('/me/blocks/2', { method: 'PUT', cookie: peer, body: { ownerId: 3 } });
  assert.equal(blocked.status, 204);
  assert.equal((await call(url, { cookie: host })).status, 200);
  assert.equal((await remove(peer)).status, 204);
  assert.equal((await call(url, { cookie: peer })).status, 404);
  assert.equal((await upload(input)).status, 409);
  const db = await openDatabase(path);
  try {
    assert.deepEqual(await db.run(sql => sql.query('SELECT bytes, removed_at IS NOT NULL AS removed FROM meetup_photos WHERE id = ?', [photoId])),
      [{ bytes: null, removed: 1 }]);
    assert.equal((await setting(admin, true)).status, 204);
    const retained = await upload({ ...input, clientId: 'retained' });
    assert.equal(retained.status, 201);
    const retainedImage = `${photos}/${(retained.data as { id: number }).id}/image`;
    assert.equal((await call('/admin/members/3', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
    for (const endpoint of [photos, retainedImage]) assert.equal((await call(endpoint, { cookie: peer })).status, 401);
    assert.equal((await call(retainedImage, { cookie: host })).status, 200);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('shared meetup photos serialize retries and quota races, and cascade with accounts and meetups', async t => {
  const { call, admin, path } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'quota-peer');
  const created = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Photo limits', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60,
  } });
  await setPhotoFixtureStart(path, created.data.id);
  const route = `/meetups/${created.data.id}` as const;
  const photos = `${route}/photos`;
  assert.equal((await call(route, { method: 'PATCH', cookie: admin, body: { photosOpen: true } })).status, 204);
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toBuffer();
  const upload = (clientId: string, cookie = peer) => call(photos, { method: 'POST', cookie, body: {
    clientId, photo: bytes.toString('base64'), consent: true,
  } });
  const retry = await Promise.all([upload('same'), upload('same')]);
  assert.deepEqual(retry.map(result => result.status), [201, 201]);
  assert.deepEqual(retry[0].data, retry[1].data);
  const race = await Promise.all(Array.from({ length: 10 }, (_, index) => upload(`photo-${index}`)));
  assert.equal(race.filter(result => result.status === 201).length, 9);
  assert.equal(race.filter(result => result.status === 409).length, 1);
  const photoId = (retry[0].data as { id: number }).id;
  assert.equal((await call(`${photos}/${photoId}`, { method: 'DELETE', cookie: admin, body: { reason: 'abuse' } })).status, 204);
  assert.equal((await upload('freed')).status, 201);

  const db = await openDatabase(path);
  try {
    await db.run(async sql => {
      await sql.query(`INSERT INTO members(username, display_name, password_hash)
        SELECT 'fixture-' || value, 'Fixture', '' FROM json_each('[1,2,3,4,5,6,7,8,9]')`);
      await sql.query(`INSERT INTO meetup_photos(meetup_id, uploader_id, bytes, created_at, client_id, request_hash)
        SELECT ?, members.id, ?, 1, 'fixture-' || photos.value, 'fixture'
        FROM members CROSS JOIN json_each('[1,2,3,4,5,6,7,8,9,10]') photos
        WHERE members.username LIKE 'fixture-%' AND (members.username <> 'fixture-9' OR photos.value <> 10)`, [created.data.id, bytes]);
    });
    const full = await Promise.all([upload('last', admin), upload('overflow', admin)]);
    assert.deepEqual(full.map(result => result.status).sort(), [201, 409]);
    assert.equal((await call('/me', { method: 'DELETE', cookie: peer, body: { currentPassword: peerPassword } })).status, 204);
    assert.deepEqual(await db.run(sql => sql.query('SELECT COUNT(*) AS count FROM meetup_photos WHERE uploader_id = 2')), [{ count: 0 }]);
    assert.equal((await call(route, { method: 'DELETE', cookie: admin })).status, 204);
    assert.deepEqual(await db.run(sql => sql.query('SELECT COUNT(*) AS count FROM meetup_photos')), [{ count: 0 }]);
  } finally {
    await db.onApplicationShutdown();
  }
});

type TestContext = import('node:test').TestContext;
type EntityManager = import('typeorm').EntityManager;
type AuthController = import('../src/auth.js').AuthController;
type AdminController = import('../src/members.js').AdminController;
type MemberController = import('../src/members.js').MemberController;
type MeetupController = import('../src/meetups.js').MeetupController;
type SpontaneousController = import('../src/spontaneous.js').SpontaneousController;
type ChatController = import('../src/chat.js').ChatController;
type ActivityIdea = import('../src/activity-idea-types.js').ActivityIdea;
type HomeDashboard = import('../src/home-types.js').HomeDashboard;
type NotificationPayload = import('../src/notifications.js').NotificationPayload;

type ResponseOf<T extends (...args: never[]) => unknown> = Awaited<ReturnType<T>>;
type Session = string | null | undefined;
type UtcWindow = ResponseOf<MemberController['availability']>['windows'][number];
type WeeklyAvailability = ResponseOf<MemberController['availability']>['weekly'];
type Socket = import('socket.io-client').Socket;
type ChatTransport = NonNullable<Parameters<typeof io>[1]>['transports'];
type PushRow = { member_id: number; category: string; payload: string; deliver_at: number; expires_at: number };
type ChatPath = '/chat/crew/messages' | '/chat/announcements/messages' | `/chat/dm/${number}/messages`;
type MeetupPath = `/meetups/${number}`;
type ResponseData<P, M> =
  P extends '/home' ? HomeDashboard :
  P extends '/admin/activity/search' ? ResponseOf<AdminController['activity']> :
  P extends '/admin/links' ? M extends 'POST' ? ResponseOf<AdminController['createLink']> : ResponseOf<AdminController['links']> :
  P extends '/admin/members' ? M extends 'POST' ? ResponseOf<AdminController['createMember']> : ResponseOf<AdminController['members']> :
  P extends `/admin/members/${number}` ? ResponseOf<AdminController['updateMember']> :
  P extends '/admin/database/scenarios' ? ResponseOf<AuthController['databaseScenarios']> :
  P extends '/admin/database/remove-seeded' ? ResponseOf<AdminController['removeSeededData']> :
  P extends '/changelog' | '/admin/changelog' ? ResponseOf<MemberController['changelog']> :
  P extends '/me' | '/me/setup/start' ? ResponseOf<MemberController['me']> :
  P extends '/me/reminders' ? ResponseOf<MemberController['reminders']> :
  P extends '/me/availability' ? ResponseOf<MemberController['availability']> :
  P extends `/me/contact-grants/${number}/${string}` ? ResponseOf<MemberController['setContactGrant']> :
  P extends '/crew' ? ResponseOf<MemberController['crew']> :
  P extends `/crew/${number}` ? ResponseOf<MemberController['crewMember']> :
  P extends `/crew/${number}/photo/${string}` ? Buffer :
  P extends `/links/${string}` ? ResponseOf<AuthController['inspectLink']> :
  P extends '/meetups/events' ? NonNullable<Response['body']> :
  P extends '/activity-ideas' ? M extends 'POST' ? ActivityIdea : ActivityIdea[] :
  P extends `/activity-ideas/${number}` ? ActivityIdea :
  P extends '/meetups' ? M extends 'POST' ? ResponseOf<MeetupController['createMeetup']> : ResponseOf<MeetupController['meetups']> :
  P extends `/meetups?series=${number}` ? ResponseOf<MeetupController['meetups']> :
  P extends `/meetups/series/${number}/dates` ? ResponseOf<MeetupController['seriesDates']> :
  P extends `/meetups/series/${number}/dates/${number}` ? ResponseOf<MeetupController['useSeriesDate']> :
  P extends MeetupPath ? ResponseOf<MeetupController['meetup']> :
  P extends `${MeetupPath}/join` ? ResponseOf<MeetupController['join']> :
  P extends `${MeetupPath}/welcome` ? ResponseOf<MeetupController['welcome']> :
  P extends `${MeetupPath}/nearby` ? ResponseOf<MeetupController['nearby']> :
  P extends '/spontaneous/history' ? ResponseOf<SpontaneousController['history']> :
  P extends '/spontaneous/cards' ? ResponseOf<SpontaneousController['cards']> :
  P extends '/spontaneous' ? M extends 'POST' ? ResponseOf<SpontaneousController['create']> : ResponseOf<SpontaneousController['list']> :
  P extends `/spontaneous/${number}${'' | '/interest' | '/cancel'}` ? ResponseOf<SpontaneousController['get']> :
  P extends '/chat/threads' ? ResponseOf<ChatController['threads']> :
  P extends '/chat/conversations' ? ResponseOf<ChatController['conversations']> :
  P extends '/chat/crew/mute' | '/chat/announcements/mute' ? ResponseOf<ChatController['conversationSettings']> :
  P extends '/chat/crew/read' | '/chat/announcements/read' | `/chat/dm/${number}/read` ? ResponseOf<ChatController['readState']> :
  P extends ChatPath | `${ChatPath}?${string}` ? M extends 'POST' ? ResponseOf<ChatController['send']> : ResponseOf<ChatController['history']> :
  P extends `${ChatPath}/${number}/reactions/${string}` ? ResponseOf<ChatController['addReaction']> :
  P extends `${ChatPath}/${number}/poll${'' | '/close' | '/vote'}` ? ResponseOf<ChatController['poll']> :
  P extends `${ChatPath}/${number}` ? ResponseOf<ChatController['edit']> :
  unknown;

interface RequestOptions<M> {
  method?: M;
  cookie?: string | null;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

type Call = Awaited<ReturnType<typeof start>>;

function required<T>(value: T): NonNullable<T> {
  assert.ok(value !== null && value !== undefined, 'Expected test data to be present');
  return value;
}

type MeetupSummary = ResponseOf<MeetupController['meetups']>[number];
type SeriesDate = ResponseOf<MeetupController['seriesDates']>[number] |
  (MeetupSummary & { seriesOrdinal: number });
type RecurringCreation = ResponseOf<MeetupController['createMeetup']>;

function recurrenceId(created: RecurringCreation) {
  assert.ok('seriesId' in created);
  return required(created.seriesId);
}

function seriesDatesPath(seriesId: number) {
  return `/meetups/series/${seriesId}/dates` as const;
}

async function projectedDates(call: Call, cookie: Session, seriesId: number) {
  const result = await call(seriesDatesPath(seriesId), { cookie });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data;
}

async function seriesDates(call: Call, cookie: Session, seriesId: number) {
  const stored = await call(`/meetups?series=${seriesId}`, { cookie });
  assert.equal(stored.status, 200, JSON.stringify(stored.data));
  const occurrences = stored.data.filter((row): row is MeetupSummary & { seriesOrdinal: number } => row.seriesOrdinal !== null);
  return [...occurrences, ...await projectedDates(call, cookie, seriesId)]
    .sort((left, right) => left.seriesOrdinal - right.seriesOrdinal);
}

function saveSeriesDate(call: Call, cookie: Session, seriesId: number, date: SeriesDate, extra: object = {}) {
  return call(`${seriesDatesPath(seriesId)}/${date.seriesOrdinal}` as const, {
    method: 'POST', cookie, body: {
      start: date.proposedStart, durationMinutes: date.durationMinutes, proposalVersion: date.proposalVersion, ...extra,
    },
  });
}

async function materializedDates(call: Call, cookie: Session, seriesId: number, ordinals: number[]) {
  const dates = await seriesDates(call, cookie, seriesId);
  const rows = [];
  for (const ordinal of ordinals) {
    const date = required(dates.find(row => row.seriesOrdinal === ordinal));
    if (date.id !== null) {
      rows.push({ ...date, id: date.id });
    } else {
      const result = await saveSeriesDate(call, cookie, seriesId, date);
      assert.equal(result.status, 200, JSON.stringify(result.data));
      rows.push({ ...date, id: result.data.id });
    }
  }
  return rows;
}

function errorField(data: unknown, field: 'message' | 'code') {
  if (!data || typeof data !== 'object') return '';
  const value: unknown = Object.getOwnPropertyDescriptor(data, field)?.value;
  return typeof value === 'string' ? value : '';
}

function errorMessage(data: unknown) {
  return errorField(data, 'message');
}

function errorCode(data: unknown) {
  return errorField(data, 'code');
}

function imageBytes(data: unknown) {
  assert.ok(Buffer.isBuffer(data));
  return data;
}

async function undoMigrationsFrom(source: InstanceType<typeof DataSource>, timestamp: number) {
  const [{ count }] = await source.query<{ count: number }[]>('SELECT COUNT(*) AS count FROM migrations WHERE timestamp >= ?', [timestamp]);
  for (let index = 0; index < count; index++) await source.undoLastMigration();
}

function messageBody(message: ResponseOf<ChatController['history']>[number]) {
  assert.ok('body' in message);
  return message.body;
}

const adminCredentials = { username: 'crew-admin', password: 'admin-test-password' };
const operatorCredentials = { username: 'dylanh', password: 'test' };
const peerPassword = 'peer-test-password';
const termsVersion = '2026-12-04';
const attendanceHeaders = { 'X-Chat-Attendance': '1' };
// Tests in this file run one at a time, so a test may switch the shared post settings and restore them.
function setChatPosts(t: TestContext, posts: Partial<typeof chatPosts>) {
  const saved = { ...chatPosts };
  Object.assign(chatPosts, posts);
  t.after(() => { Object.assign(chatPosts, saved); });
}

test('daily tip timer reaches the first 07:00 wall minute after an off-minute startup', async t => {
  setChatPosts(t, { dailyTip: true, afternoonRoundup: true });
  const db = await openDatabase(':memory:');
  const notices = new ChatNotices(new Accounts(db), db);
  t.after(async () => { notices.onModuleDestroy(); await db.onApplicationShutdown(); });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-03-08T13:59:59Z') });
  await notices.onApplicationBootstrap();
  assert.deepEqual(await db.run(sql => sql.query('SELECT * FROM chat_daily_tips')), []);
  t.mock.timers.tick(1000);
  assert.deepEqual(await db.run(sql => sql.query('SELECT tip_date, created_at FROM chat_daily_tips')), [
    { tip_date: '2026-03-08', created_at: Date.parse('2026-03-08T14:00:00Z') },
  ]);
});

test('daily tips publish only at 07:00 Pacific, stay quiet and Crew-only, and support replies', async t => {
  setChatPosts(t, { dailyTip: true, afternoonRoundup: true });
  const { call, admin, path } = await fixture(t, { pausePush: true, operator: true });
  const peer = (await register(call, await invite(call, admin), 'tip-reader')).cookie;
  const peerId = (await call('/me', { cookie: peer })).data.id;
  const post = (now: string) => call.chatNotices.postDailyTip(Date.parse(now));
  const crew = '/chat/crew/messages';
  const headers = { 'X-Chat-Daily-Tips': '1' };
  const pushJobs = async () => {
    const db = await openDatabase(path);
    try { return await db.run(sql => sql.query('SELECT * FROM push_jobs')); }
    finally { await db.onApplicationShutdown(); }
  };
  const tips = async () => (await call(crew, { cookie: peer, headers })).data.filter(row => row.kind === 'daily-tip');
  const before = (await call('/chat/threads', { cookie: peer })).data;
  const jobs = await pushJobs();
  await post('2026-03-07T14:59:59.999Z');
  await post('2026-03-06T15:01:00Z');
  assert.deepEqual(await tips(), []);
  const observer = chatSocket(t, call, peer, { Origin: call.origin });
  const ready = socketOnce(observer, 'connect', { signal: AbortSignal.timeout(3000) });
  observer.connect();
  await ready;
  const changed = socketOnce(observer, 'chat:changed', { signal: AbortSignal.timeout(3000) });
  await Promise.all([post('2026-03-07T15:00:00Z'), post('2026-03-07T15:00:01Z')]);
  assert.deepEqual(await changed, []); // Refresh only: no incoming-post sound or notification metadata.
  await post('2026-03-07T15:00:59.999Z');
  const reopened = await openDatabase(path);
  try { await new ChatNotices(new Accounts(reopened), reopened).postDailyTip(Date.parse('2026-03-07T15:00:30Z')); }
  finally { await reopened.onApplicationShutdown(); }
  const [tip] = await tips();
  assert.ok(tip);
  assert.deepEqual(tip, { kind: 'daily-tip', id: tip.id, createdAt: Date.parse('2026-03-07T15:00:00Z'), tipDate: '2026-03-07' });
  assert.equal((await tips()).length, 1);
  assert.deepEqual((await call('/chat/threads', { cookie: peer })).data, before);
  assert.deepEqual(await pushJobs(), jobs);
  assert.ok((await call(crew, { cookie: peer })).data.every(row => row.id !== tip.id));
  for (const route of ['/chat/announcements/messages', `/chat/dm/${peerId}/messages`] as const) {
    assert.ok((await call(route, { cookie: admin, headers })).data.every(row => row.id !== tip.id));
    assert.equal((await call(route, { method: 'POST', cookie: admin, body: { body: 'Wrong thread', clientId: 'tip-wrong-' + route.split('/')[2], replyToId: tip.id } })).status, 400);
  }
  const reply = await call(crew, { method: 'POST', cookie: admin, body: { body: 'Trying this today', clientId: 'tip-reply', replyToId: tip.id } });
  assert.equal(reply.status, 201);
  assert.ok(reply.data.id > tip.id);
  assert.deepEqual(reply.data.replyTo, { id: tip.id, deleted: false, displayName: 'Daily Tip', excerpt: 'Daily tip', editedAt: null });
  assert.deepEqual((await call(`${crew}?before=${reply.data.id}`, { cookie: peer, headers })).data, [tip]);
  assert.deepEqual((await call(`${crew}?from=${tip.id}`, { cookie: peer, headers })).data.map(row => row.id), [tip.id, reply.data.id]);
  assert.deepEqual((await call(`${crew}?after=${tip.id}`, { cookie: peer, headers })).data, [reply.data]);
  assert.deepEqual((await call('/chat/crew/read', { cookie: peer, headers })).data, { firstUnreadId: reply.data.id, hasOlder: true });
  assert.deepEqual((await call('/chat/crew/read', { cookie: peer })).data, { firstUnreadId: reply.data.id, hasOlder: false });
  await post('2026-03-08T14:00:00Z'); // Spring DST, Sunday.
  await post('2026-03-09T14:01:00Z'); // Missed day is never backfilled.
  await post('2026-11-01T15:00:00Z'); // Fall DST, Sunday.
  assert.deepEqual((await tips()).map(row => row.tipDate), ['2026-03-07', '2026-03-08', '2026-11-01']);
});

test('daily roundups follow the Pacific schedule and return empty groups for creation prompts', async t => {
  setChatPosts(t, { dailyTip: true, afternoonRoundup: true });
  const at = (value: string) => Date.parse(value);
  t.mock.timers.enable({ apis: ['Date'], now: at('2027-03-13T14:59:00Z') });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const morningOnly = { 'X-Chat-Daily-Roundups': '1' };
  const headers = { ...morningOnly, 'X-Chat-Afternoon-Roundups': '1' };
  const crew = '/chat/crew/messages';
  const rows = async () => {
    const result = await call(crew, { cookie: admin, headers });
    assert.equal(result.status, 200);
    return result.data.filter(row => row.kind === 'daily-roundup');
  };
  const tick = async (value: string) => {
    t.mock.timers.setTime(at(value));
    const db = await openDatabase(path);
    const notices = new ChatNotices(new Accounts(db), db);
    try { await notices.onApplicationBootstrap(); }
    finally { notices.onModuleDestroy(); await db.onApplicationShutdown(); }
  };
  assert.deepEqual(await rows(), []);
  await tick('2027-03-13T15:00:00Z');
  const [empty] = await rows();
  assert.ok(empty);
  assert.deepEqual(empty, {
    kind: 'daily-roundup', id: empty.id, createdAt: at('2027-03-13T15:00:00Z'), date: '2027-03-13',
    snapshot: true, today: true, timed: [], idea: null, refreshAt: at('2027-03-14T08:00:00Z'),
  });
  const idea = await call('/activity-ideas', { method: 'POST', cookie: admin, body: { title: 'Board games' } });
  assert.equal(idea.status, 201);
  await tick('2027-03-13T15:01:00Z');
  await tick('2027-03-13T23:59:59Z');
  assert.deepEqual(await rows(), [empty]);
  await tick('2027-03-14T00:00:00Z');
  await tick('2027-03-14T00:00:59Z');
  const [, firstAfternoon] = await rows();
  assert.ok(firstAfternoon, 'Expected the 16:00 Pacific roundup on the same Pacific date');
  assert.deepEqual(firstAfternoon, {
    kind: 'daily-roundup', id: empty.id + 1, createdAt: at('2027-03-14T00:00:00Z'), date: '2027-03-13',
    edition: 'afternoon', snapshot: true, today: true, timed: [],
    idea: { id: idea.data.id, title: 'Board games', interestCount: 0, needsOrganizer: true },
    refreshAt: at('2027-03-14T08:00:00Z'),
  });
  await tick('2027-03-14T13:59:59Z');
  const old = { ...empty, today: false, refreshAt: null };
  const oldAfternoon = { ...firstAfternoon, today: false, refreshAt: null };
  assert.deepEqual(await rows(), [old, oldAfternoon]);
  const optedIn = { ...headers, 'X-Chat-Daily-Tips': '1' };
  await tick('2027-03-14T14:00:00Z');
  const scheduled = (await call(crew, { cookie: admin, headers: optedIn })).data.slice(-2);
  assert.deepEqual(scheduled.map(row => row.kind), ['daily-tip', 'daily-roundup']);
  assert.equal(scheduled[1].id, scheduled[0].id + 1);
  await tick('2027-03-14T14:00:59Z');
  const [, , roundup] = await rows();
  assert.ok(roundup, 'Expected the 07:00 Pacific roundup in opted-in Crew history');
  assert.deepEqual(await rows(), [old, oldAfternoon, {
    kind: 'daily-roundup', id: roundup.id, createdAt: at('2027-03-14T14:00:00Z'), date: '2027-03-14',
    snapshot: true, today: true, timed: [], idea: { id: idea.data.id, title: 'Board games', interestCount: 0, needsOrganizer: true },
    refreshAt: at('2027-03-15T07:00:00Z'),
  }]);
  await tick('2027-03-14T22:59:59Z');
  assert.equal((await rows()).length, 3);
  const dinner = at('2027-03-15T01:00:00Z');
  const remainingMeetups = await openDatabase(path);
  try {
    await remainingMeetups.run(db => db.query(`INSERT INTO meetups
      (title, organizer_id, start_date, end_date, duration_minutes, confirmed_start)
      VALUES ('Cafe lunch', 1, '2027-03-14', '2027-03-14', 60, ?),
        ('Crew dinner', 1, '2027-03-14', '2027-03-14', 60, ?),
        ('Early tomorrow', 1, '2027-03-15', '2027-03-15', 60, ?)`,
    [at('2027-03-14T20:00:00Z'), dinner, at('2027-03-15T08:00:00Z')]));
  } finally {
    await remainingMeetups.onApplicationShutdown();
  }
  await tick('2027-03-14T23:00:00Z');
  await tick('2027-03-14T23:00:59Z');
  await tick('2027-03-14T23:01:00Z');
  const afternoon = (await call(`${crew}?after=${roundup.id}`, { cookie: admin, headers: optedIn })).data;
  assert.equal(afternoon.length, 1);
  const [secondAfternoon] = afternoon;
  assert.equal(secondAfternoon?.kind, 'daily-roundup');
  const { upcoming: secondUpcoming, ...secondWithoutUpcoming } = secondAfternoon;
  assert.deepEqual({ ...secondWithoutUpcoming, timed: [] }, {
    ...firstAfternoon, id: roundup.id + 1, date: '2027-03-14', createdAt: at('2027-03-14T23:00:00Z'),
    refreshAt: at('2027-03-15T07:00:00Z'),
  });
  assert.deepEqual(secondAfternoon.timed.map(({ title, start }) => ({ title, start })), [{ title: 'Crew dinner', start: dinner }]);
  assert.deepEqual(secondUpcoming?.map(({ title, start }) => ({ title, start })), [
    { title: 'Early tomorrow', start: at('2027-03-15T08:00:00Z') },
  ]);
  const olderClient = await call(crew, { cookie: admin, headers: morningOnly });
  assert.deepEqual(olderClient.data.map(row => row.id), [empty.id, roundup.id]);
  assert.deepEqual((await call(crew, { cookie: admin })).data, []);
  assert.deepEqual((await call('/chat/announcements/messages', { cookie: admin, headers })).data, []);
  const alternate = await call('/activity-ideas', { method: 'POST', cookie: admin, body: { title: 'Make pottery' } });
  assert.equal(alternate.status, 201);
  await tick('2027-03-15T14:00:00Z');
  await tick('2027-03-16T14:00:00Z');
  assert.deepEqual((await rows()).slice(-2).map(row => row.idea?.id), [idea.data.id, alternate.data.id]);
});

test('by default the 07:00 Pacific roundup is the only daily post and carries the tip', async t => {
  setChatPosts(t, {});
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-14T13:59:00Z') });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const headers = { 'X-Chat-Daily-Tips': '1', 'X-Chat-Daily-Roundups': '1', 'X-Chat-Afternoon-Roundups': '1' };
  const history = async () => (await call('/chat/crew/messages', { cookie: admin, headers })).data as { id: number; kind: string; tip?: true; edition?: string }[];
  const tick = async (value: string) => {
    t.mock.timers.setTime(Date.parse(value));
    await call.chatNotices.postDailyTip(Date.parse(value));
    await call.chatNotices.postDailyRoundup(Date.parse(value));
  };
  await tick('2027-03-14T13:59:00Z'); // 06:59 Pacific, on the first day of daylight time.
  assert.deepEqual(await history(), []);
  await tick('2027-03-14T14:00:00Z');
  const [roundup, ...rest] = await history();
  assert.deepEqual(rest, []);
  assert.ok(roundup);
  assert.equal(roundup.kind, 'daily-roundup');
  assert.equal(roundup.tip, true);
  assert.equal(roundup.edition, undefined);
  for (const hour of ['2027-03-14T15:00:00Z', '2027-03-14T23:00:00Z']) await tick(hour); // 08:00 and 16:00 Pacific.
  assert.deepEqual((await history()).map(row => row.id), [roundup.id]);
  Object.assign(chatPosts, { dailyTip: true });
  await tick('2027-03-15T14:00:00Z');
  assert.deepEqual((await history()).map(row => [row.kind, row.tip]), [['daily-roundup', true], ['daily-tip', undefined], ['daily-roundup', undefined]]);
  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query("UPDATE chat_daily_roundups SET snapshot = json_remove(snapshot, '$.tip') WHERE id = ?", [roundup.id]));
  } finally {
    await db.onApplicationShutdown();
  }
  assert.equal((await history())[0]?.tip, undefined); // Roundups stored before the tip moved never show one.
  Object.assign(chatPosts, { dailyTip: false, afternoonRoundup: true });
  await tick('2027-03-15T23:00:00Z');
  const evening = (await history()).at(-1);
  assert.ok(evening);
  assert.equal(evening.edition, 'afternoon');
  assert.equal(evening.tip, undefined);
  Object.assign(chatPosts, { dailyTip: false, afternoonRoundup: false });
  assert.deepEqual((await history()).map(row => row.kind), ['daily-roundup', 'daily-tip', 'daily-roundup', 'daily-roundup']);
});

test('each daily roundup preserves its own meetup and idea details after publication', async t => {
  setChatPosts(t, { afternoonRoundup: true });
  const now = Date.parse('2027-03-14T14:00:00Z');
  const start = Date.parse('2027-03-15T01:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: now - 1000 });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const author = required((await register(call, await invite(call, admin), 'roundup-author')).cookie);
  const idea = await call('/activity-ideas', { method: 'POST', cookie: author, body: { title: 'Board games' } });
  assert.equal(idea.status, 201);
  const history = async (proposals = true) => {
    const result = await call('/chat/crew/messages', {
      cookie: admin, headers: {
        'X-Chat-Daily-Roundups': '1', 'X-Chat-Afternoon-Roundups': '1', ...(proposals && { 'X-Chat-Roundup-Proposals': '1' }),
      },
    });
    assert.equal(result.status, 200);
    return result.data.filter(row => row.kind === 'daily-roundup');
  };
  const db = await openDatabase(path);
  try {
    const midnight = Date.parse('2027-03-15T07:00:00Z');
    const ideaExpiry = midnight + minute;
    await db.run(sql => sql.query('UPDATE activity_ideas SET expires_at = ? WHERE id = ?', [ideaExpiry, idea.data.id]));
    await db.run(sql => sql.query(`
      INSERT INTO meetups(title, organizer_id, start_date, end_date, duration_minutes, proposed_start, meetup_type)
      VALUES ('Evening video call', 1, '2027-03-14', '2027-03-14', 60, ?, 'virtual')
    `, [start]));
    t.mock.timers.setTime(now);
    await call.chatNotices.postDailyRoundup(now);
    const [initial] = await history(false);
    assert.equal(initial.kind, 'daily-roundup');
    assert.deepEqual(initial.timed, []);
    const [proposed] = await history();
    assert.equal(proposed.kind, 'daily-roundup');
    assert.equal(proposed.id, initial.id);
    assert.deepEqual(proposed.timed.map(({ title, start, location, kind }) => ({ title, start, location, kind })), [
      { title: 'Evening video call', start, location: 'Video call', kind: 'proposed-meetup' },
    ]);
    t.mock.timers.setTime(now + minute);
    await db.run(async sql => {
      await sql.query(`UPDATE meetups SET confirmed_start = proposed_start + ?, title = 'Evening meetup',
        meetup_type = 'inPerson', meeting_spot = 'Cafe' WHERE title = 'Evening video call'`, [minute]);
      await sql.query("UPDATE members SET display_name = 'Renamed organizer' WHERE id = 1");
      await sql.query("UPDATE activity_ideas SET volunteer_id = 1, title = 'Card games' WHERE id = ?", [idea.data.id]);
      await sql.query('INSERT INTO activity_idea_interests(idea_id, member_id) VALUES (?, 1)', [idea.data.id]);
    });
    assert.deepEqual((await history())[0]?.timed, proposed.timed);
    assert.deepEqual((await history(false))[0], initial);
    const evening = Date.parse('2027-03-14T23:00:00Z');
    t.mock.timers.setTime(evening);
    await call.chatNotices.postDailyRoundup(evening);
    const [, updated] = await history();
    assert.equal(updated.kind, 'daily-roundup');
    assert.deepEqual(updated.timed, [
      { id: proposed.timed[0].id, title: 'Evening meetup', start: start + minute, location: 'Cafe', organizer: 'Renamed organizer', kind: 'meetup' },
    ]);
    assert.deepEqual((await history(false))[1], updated);
    assert.deepEqual(proposed.idea, { id: idea.data.id, title: 'Board games', interestCount: 0, needsOrganizer: true });
    assert.deepEqual(updated.idea, { id: idea.data.id, title: 'Card games', interestCount: 1, needsOrganizer: false });
    await db.run(sql => sql.query("UPDATE activity_ideas SET closed_reason = 'converted' WHERE id = ?", [idea.data.id]));
    assert.deepEqual((await history()).map(row => row.idea), [proposed.idea, updated.idea]);
    assert.equal(proposed.refreshAt, midnight);
    assert.equal(updated.refreshAt, midnight);
    t.mock.timers.setTime(ideaExpiry);
    assert.deepEqual(await history(), [proposed, updated].map(row => ({ ...row, today: false, refreshAt: null })));
    await db.run(sql => sql.query("UPDATE activity_ideas SET closed_reason = 'closed' WHERE id = ?", [idea.data.id]));
    assert.deepEqual((await history()).map(row => row.idea), [null, null]);
    await db.run(sql => sql.query("UPDATE activity_ideas SET closed_reason = 'converted' WHERE id = ?", [idea.data.id]));
    assert.equal((await call('/me', { method: 'DELETE', cookie: author, body: { currentPassword: peerPassword } })).status, 204);
    assert.deepEqual((await history()).map(row => row.idea), [null, null]);
    const stored = await db.run(sql => sql.query<{ snapshot: string }[]>(
      'SELECT snapshot FROM chat_daily_roundups ORDER BY id'));
    assert.deepEqual(stored.map(row => JSON.parse(row.snapshot).idea), [null, null]);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('legacy daily roundup markers retain their live meetup behavior', async t => {
  const now = Date.parse('2027-03-14T16:00:00Z');
  const start = now + minute;
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const db = await openDatabase(path);
  try {
    await db.run(async sql => {
      await sql.query(`INSERT INTO chat_daily_roundups(id, roundup_date, created_at, timed_sources)
        VALUES (20, '2027-03-14', ?, '[]')`, [now - 60 * minute]);
      await sql.query(`INSERT INTO meetups(title, organizer_id, start_date, end_date, duration_minutes, confirmed_start)
        VALUES ('Live legacy title', 1, '2027-03-14', '2027-03-14', 60, ?)`, [start]);
    });
    const load = async () => {
      const result = await call('/chat/crew/messages', { cookie: admin, headers: { 'X-Chat-Daily-Roundups': '1' } });
      assert.equal(result.status, 200);
      return required(result.data.find(row => row.kind === 'daily-roundup'));
    };
    const marker = await load();
    assert.equal(marker.snapshot, undefined);
    assert.deepEqual(marker.timed.map(row => row.title), ['Live legacy title']);
    assert.equal(marker.refreshAt, start);
    t.mock.timers.setTime(start);
    assert.deepEqual((await load()).timed, []);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('daily roundup includes the current materialized recurring proposal', async t => {
  const now = Date.parse('2027-03-14T14:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: now - 1000 });
  const { call, admin } = await fixture(t, { pausePush: true });
  const weekly = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Sunday weekly meetup', meetupType: 'virtual', startDate: '2027-03-14', endDate: '2027-03-14', durationMinutes: 60,
    start: '2027-03-15T01:00:00Z', acknowledgeAvailability: true,
    recurrence: { key: 'roundup-weekly', endDate: null, acknowledgeDst: true },
  } });
  assert.equal(weekly.status, 201);
  const [first] = await materializedDates(call, admin, recurrenceId(weekly.data), [0]);
  assert.equal(first.meetupType, 'virtual');
  t.mock.timers.setTime(now);
  await call.chatNotices.postDailyRoundup(now);
  const result = await call('/chat/crew/messages', { cookie: admin, headers: {
    'X-Chat-Daily-Roundups': '1', 'X-Chat-Roundup-Proposals': '1',
  } });
  assert.equal(result.status, 200);
  const roundup = required(result.data.find(row => row.kind === 'daily-roundup'));
  assert.deepEqual(roundup.timed.map(({ id, kind, title, start }) => ({ id, kind, title, start })), [
    { id: first.id, kind: 'proposed-meetup', title: 'Sunday weekly meetup', start: Date.parse('2027-03-15T01:00:00Z') },
  ]);
});

test('daily roundup caps timed entries after viewer filtering and preserves quiet cursor markers', async t => {
  const now = Date.parse('2027-03-14T14:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: now - 1000 });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const peer = required((await register(call, await invite(call, admin), 'roundup-peer')).cookie);
  const crew = '/chat/crew/messages';
  const headers = { 'X-Chat-Daily-Roundups': '1' };
  const history = async (cookie: Session, suffix: '' | `?${string}` = '') => {
    const result = await call(`${crew}${suffix}`, { cookie, headers });
    assert.equal(result.status, 200);
    return result.data;
  };
  const roundup = async (cookie: Session) => required((await history(cookie)).find(row => row.kind === 'daily-roundup'));
  const db = await openDatabase(path);
  try {
    const meetup = (title: string, start: number | null, proposed: number | null = null) => db.run(sql => sql.query(`
      INSERT INTO meetups(title, organizer_id, start_date, end_date, duration_minutes, confirmed_start, proposed_start)
      VALUES (?, 1, '2027-03-14', '2027-03-14', 60, ?, ?)
    `, [title, start, proposed]));
    await meetup('Early meetup', now + 30 * minute);
    await meetup('Middle meetup', now + 60 * minute);
    await meetup('Late meetup', now + 120 * minute);
    await meetup('Already started', now - minute);
    await meetup('Proposed only', null, now + 10 * minute);
    await meetup('Unscheduled', null);
    await meetup('Next Pacific day proposal', null, Date.parse('2027-03-15T07:00:00Z'));
    await meetup('Next Pacific day', Date.parse('2027-03-15T07:00:00Z'));
    await db.run(sql => sql.query(`
      INSERT INTO spontaneous_invitations(organizer_id, client_id, title, location, starts_at, created_at, canceled_at)
      VALUES (1, 'private', 'Private quick invite', 'Private location', ?, ?, NULL),
        (1, 'canceled', 'Canceled quick invite', NULL, ?, ?, ?)
    `, [now + 20 * minute, now - minute, now + 10 * minute, now - minute, now - 1000]));
    const jobs = async () => db.run(sql => sql.query('SELECT * FROM push_jobs'));
    const threads = (await call('/chat/conversations', { cookie: peer })).data;
    const beforeJobs = await jobs();
    const observer = chatSocket(t, call, peer, { Origin: call.origin });
    const ready = socketOnce(observer, 'connect', { signal: AbortSignal.timeout(3000) });
    observer.connect();
    await ready;
    const changed = socketOnce(observer, 'chat:changed', { signal: AbortSignal.timeout(3000) });
    t.mock.timers.setTime(now);
    await Promise.all([call.chatNotices.postDailyRoundup(now), call.chatNotices.postDailyRoundup(now + 1000)]);
    assert.deepEqual(await changed, []); // Quiet refresh without incoming-post metadata.
    assert.deepEqual(await jobs(), beforeJobs);
    assert.deepEqual((await call('/chat/conversations', { cookie: peer })).data, threads);
    const initial = await roundup(peer);
    assert.deepEqual(initial.timed.map(row => row.title), ['Private quick invite', 'Early meetup', 'Middle meetup']);
    assert.deepEqual(initial.upcoming?.map(row => row.title), ['Next Pacific day']);
    assert.equal(initial.idea, null);
    const proposals = await call(crew, { cookie: peer, headers: { ...headers, 'X-Chat-Roundup-Proposals': '1' } });
    assert.equal(proposals.status, 200);
    const optedIn = required(proposals.data.find(row => row.kind === 'daily-roundup'));
    assert.deepEqual(optedIn.timed.map(row => [row.title, row.kind]), [
      ['Proposed only', 'proposed-meetup'], ['Private quick invite', 'quick-invite'], ['Early meetup', 'meetup'],
    ]);
    assert.deepEqual(optedIn.upcoming?.map(row => [row.title, row.kind]), [
      ['Next Pacific day', 'meetup'], ['Next Pacific day proposal', 'proposed-meetup'],
    ]);
    await meetup('Added after publication', now + 15 * minute);
    await db.run(async sql => {
      await sql.query("UPDATE meetups SET title = 'Renamed meetup' WHERE title = 'Early meetup'");
      await sql.query("UPDATE spontaneous_invitations SET title = 'Updated invite', location = 'Somewhere else' WHERE client_id = 'private'");
    });
    for (const [cookie, ownerId, target] of [[admin, 1, 2], [peer, 2, 1]] as const) {
      assert.equal((await call(`/me/blocks/${target}`, { method: 'PUT', cookie, body: { ownerId } })).status, 204);
      const filtered = await roundup(peer);
      assert.deepEqual(filtered.timed.map(row => row.title), ['Early meetup', 'Middle meetup', 'Late meetup']);
      assert.doesNotMatch(JSON.stringify(filtered), /Private (quick invite|location)/);
      assert.deepEqual((await roundup(admin)).timed.map(row => row.title), ['Private quick invite', 'Early meetup', 'Middle meetup']);
      assert.equal((await call(`/me/blocks/${target}`, { method: 'DELETE', cookie, body: { ownerId } })).status, 204);
    }
    assert.ok((await call('/chat/dm/2/messages', { cookie: admin, headers })).data.every(row => row.id !== initial.id));
    assert.equal((await call(crew, { method: 'POST', cookie: admin, body: {
      clientId: 'roundup-reply', body: 'Reply', replyToId: initial.id,
    } })).status, 400);
    assert.equal((await call(`${crew}/${initial.id}/reactions/👍`, { method: 'PUT', cookie: admin })).status, 404);
    const [invite] = await db.run(sql => sql.query<{ expires_at: number }[]>(
      "SELECT expires_at FROM spontaneous_invitations WHERE client_id = 'private'"));
    assert.equal(initial.refreshAt, invite.expires_at);
    assert.deepEqual((await roundup(peer)).timed[0], initial.timed[0]);
    t.mock.timers.setTime(invite.expires_at);
    const timed = [{ ...initial.timed[0], location: null, organizer: '' }, ...initial.timed.slice(1)];
    assert.deepEqual((await roundup(peer)).timed, timed);
    t.mock.timers.setTime(Date.parse('2027-03-15T07:00:00Z'));
    const archived = await roundup(peer);
    const { upcoming: _archivedUpcoming, ...initialWithoutUpcoming } = initial;
    assert.equal('upcoming' in archived, false);
    assert.deepEqual(archived, { ...initialWithoutUpcoming, today: false, timed, refreshAt: null });
    await db.run(sql => sql.query(`
      WITH RECURSIVE rows(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM rows WHERE n < 50)
      INSERT INTO chat_messages(sender_id, client_id, body, created_at)
      SELECT 1, 'roundup-page-' || n, 'After the roundup', ? FROM rows
    `, [Date.now()]));
    const after = await history(peer, `?after=${initial.id}`);
    assert.equal(after.length, 50);
    const first = required(after[0]).id;
    assert.equal(first, initial.id + 1);
    assert.deepEqual(await history(peer, `?before=${first}`), [archived]);
    assert.deepEqual(await history(peer, `?from=${initial.id}`), [archived, ...after.slice(0, 49)]);
    assert.deepEqual((await call('/chat/crew/read', { cookie: peer, headers })).data, { firstUnreadId: first, hasOlder: true });
    assert.deepEqual((await call('/chat/crew/read', { cookie: peer })).data, { firstUnreadId: first, hasOlder: false });
    await db.run(async sql => {
      await sql.query("UPDATE spontaneous_invitations SET canceled_at = ? WHERE client_id = 'private'", [Date.now()]);
      await sql.query("DELETE FROM meetups WHERE title = 'Renamed meetup'");
    });
    const [afterRemoval] = await history(peer, `?before=${first}`);
    assert.equal(afterRemoval.kind, 'daily-roundup');
    assert.deepEqual(afterRemoval.timed.map(row => row.title), ['Middle meetup', 'Late meetup']);
    await db.run(sql => sql.query("DELETE FROM spontaneous_invitations WHERE client_id = 'private'"));
    const stored = await db.run(sql => sql.query<{ snapshot: string }[]>(
      'SELECT snapshot FROM chat_daily_roundups WHERE id = ?', [initial.id]));
    assert.deepEqual(JSON.parse(required(stored[0]).snapshot).timed.map(({ title }: { title: string }) => title),
      ['Proposed only', 'Middle meetup', 'Late meetup']);
    await db.run(sql => sql.query('DELETE FROM meetups'));
    const [emptySnapshot] = await db.run(sql => sql.query<{ snapshot: string }[]>(
      'SELECT snapshot FROM chat_daily_roundups WHERE id = ?', [initial.id]));
    assert.deepEqual(JSON.parse(required(emptySnapshot).snapshot).timed, []);
    assert.deepEqual(JSON.parse(required(emptySnapshot).snapshot).upcoming, []);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('daily roundup captures next three Pacific days in upcoming, enforces filters, and stays backward compatible', async t => {
  const springNow = Date.parse('2027-03-13T15:00:00Z'); // 07:00 PST on 2027-03-13 (day before Spring Forward)
  const springEnd = Date.parse('2027-03-14T08:00:00Z'); // 00:00 PST on 2027-03-14 (Spring Forward day)
  const springDay3Late = Date.parse('2027-03-17T06:59:59Z'); // 23:59:59 PDT on 2027-03-16 (day +3)
  const springDay4Midnight = Date.parse('2027-03-17T07:00:00Z'); // 00:00 PDT on 2027-03-17 (day +4, excluded)
  t.mock.timers.enable({ apis: ['Date'], now: springNow - 1000 });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const peer = required((await register(call, await invite(call, admin), 'upcoming-peer')).cookie);
  const crew = '/chat/crew/messages';
  const headers = { 'X-Chat-Daily-Roundups': '1' };
  const fetchRoundups = async (cookie: Session, includeProposals = false) => {
    const result = await call(crew, {
      cookie,
      headers: { ...headers, ...(includeProposals && { 'X-Chat-Roundup-Proposals': '1' }) },
    });
    assert.equal(result.status, 200);
    return result.data.filter(row => row.kind === 'daily-roundup');
  };
  const db = await openDatabase(path);
  try {
    const insertMeetup = (title: string, start: number | null, proposed: number | null = null, spot = 'Cafe') =>
      db.run(sql => sql.query(`
        INSERT INTO meetups(title, organizer_id, start_date, end_date, duration_minutes, confirmed_start, proposed_start, meeting_spot)
        VALUES (?, 1, '2027-03-13', '2027-03-13', 60, ?, ?, ?)
      `, [title, start, proposed, spot]));
    // 4+ meetups today: 4th must NOT spill over into upcoming.
    await insertMeetup('Today 1', springNow + 60 * minute);
    await insertMeetup('Today 2', springNow + 120 * minute);
    await insertMeetup('Today 3', springNow + 180 * minute);
    await insertMeetup('Today 4 overflow', springNow + 240 * minute);
    // Upcoming window [springEnd, springDay4Midnight)
    await insertMeetup('Tomorrow proposed', null, springEnd); // exact midnight tomorrow (included)
    await db.run(sql => sql.query(`
      INSERT INTO spontaneous_invitations(organizer_id, client_id, title, location, starts_at, created_at)
      VALUES (1, 'upcoming-invite', 'Tomorrow quick invite', 'Park', ?, ?)
    `, [springEnd + minute, springNow - minute]));
    const [{ expires_at: inviteExpiry }] = await db.run(sql => sql.query<{ expires_at: number }[]>(
      "SELECT expires_at FROM spontaneous_invitations WHERE client_id = 'upcoming-invite'"));
    await insertMeetup('Tomorrow confirmed', springEnd + 2 * minute, null, 'Bakery');
    await insertMeetup('Day 3 late', springDay3Late, null, 'Library');
    await insertMeetup('Day 3 late second', springDay3Late + 500, null, 'Studio');
    await insertMeetup('Day 4 midnight excluded', springDay4Midnight, null, 'Museum');

    t.mock.timers.setTime(springNow);
    await call.chatNotices.postDailyRoundup(springNow);

    // 3-item cap + X-Chat-Roundup-Proposals + blockedPair backfill
    const [withProposals] = await fetchRoundups(peer, true);
    assert.deepEqual(withProposals.timed.map(r => r.title), ['Today 1', 'Today 2', 'Today 3']);
    assert.deepEqual(withProposals.upcoming?.map(r => [r.title, r.kind]), [
      ['Tomorrow proposed', 'proposed-meetup'],
      ['Tomorrow quick invite', 'quick-invite'],
      ['Tomorrow confirmed', 'meetup'],
    ]);
    assert.equal(withProposals.refreshAt, Math.min(springEnd, inviteExpiry));

    const [withoutProposals] = await fetchRoundups(peer, false);
    assert.deepEqual(withoutProposals.upcoming?.map(r => r.title), [
      'Tomorrow quick invite',
      'Tomorrow confirmed',
      'Day 3 late',
    ]);

    assert.equal((await call('/me/blocks/1', { method: 'PUT', cookie: peer, body: { ownerId: 2 } })).status, 204);
    const [blockedView] = await fetchRoundups(peer, false);
    assert.deepEqual(blockedView.upcoming?.map(r => r.title), [
      'Tomorrow confirmed',
      'Day 3 late',
      'Day 3 late second',
    ]);
    assert.equal((await call('/me/blocks/1', { method: 'DELETE', cookie: peer, body: { ownerId: 2 } })).status, 204);

    // Snapshot immutability after publication
    await db.run(async sql => {
      await sql.query("UPDATE meetups SET title = 'Renamed tomorrow', meeting_spot = 'New Spot' WHERE title = 'Tomorrow confirmed'");
      await sql.query("UPDATE members SET display_name = 'New Admin Name' WHERE id = 1");
    });
    const [immutableView] = await fetchRoundups(peer, false);
    assert.equal(immutableView.upcoming?.[1]?.title, 'Tomorrow confirmed');
    assert.equal(immutableView.upcoming?.[1]?.location, 'Bakery');
    assert.equal(immutableView.upcoming?.[1]?.organizer, 'crew-admin');

    // Omission on past cards (today: false)
    t.mock.timers.setTime(springEnd);
    const [pastView] = await fetchRoundups(peer, false);
    assert.equal(pastView.today, false);
    assert.equal(pastView.refreshAt, null);
    assert.equal('upcoming' in pastView, false);

    // Trigger scrubbing on hard-deleted quick invite
    await db.run(sql => sql.query("DELETE FROM spontaneous_invitations WHERE client_id = 'upcoming-invite'"));
    const [afterDeleteRow] = await db.run(sql => sql.query<{ snapshot: string }[]>(
      'SELECT snapshot FROM chat_daily_roundups WHERE id = ?', [withProposals.id]));
    assert.deepEqual(
      JSON.parse(required(afterDeleteRow).snapshot).upcoming.map((e: { title: string }) => e.title),
      ['Tomorrow proposed', 'Tomorrow confirmed', 'Day 3 late', 'Day 3 late second'],
    );

    // Fall Back DST transition (2027-11-06 -> 2027-11-07 Fall Back, day +4 is 2027-11-10T08:00:00Z)
    const fallNow = Date.parse('2027-11-06T14:00:00Z'); // 07:00 PDT on 2027-11-06
    const fallEnd = Date.parse('2027-11-07T07:00:00Z'); // 00:00 PDT on 2027-11-07 (Fall Back day)
    const fallDay3Late = Date.parse('2027-11-10T07:59:59Z'); // 23:59:59 PST on 2027-11-09 (day +3)
    const fallDay4Midnight = Date.parse('2027-11-10T08:00:00Z'); // 00:00 PST on 2027-11-10 (day +4, excluded)
    await insertMeetup('Fall tomorrow midnight', fallEnd);
    await insertMeetup('Fall day 3 late', fallDay3Late);
    await insertMeetup('Fall day 4 midnight excluded', fallDay4Midnight);
    t.mock.timers.setTime(fallNow);
    const fallPeer = required((await call('/auth/login', {
      method: 'POST', body: { username: 'upcoming-peer', password: peerPassword },
    })).cookie);
    await call.chatNotices.postDailyRoundup(fallNow);
    const fallRoundup = required((await fetchRoundups(fallPeer, false)).find(r => r.date === '2027-11-06'));
    assert.deepEqual(fallRoundup.upcoming?.map(r => r.title), ['Fall tomorrow midnight', 'Fall day 3 late']);

    // Backward compatibility: snapshot without upcoming key, and legacy snapshot IS NULL
    await db.run(async sql => {
      await sql.query("UPDATE chat_daily_roundups SET snapshot = '{\"timed\":[],\"idea\":null}' WHERE id = ?", [fallRoundup.id]);
      await sql.query(`INSERT INTO chat_daily_roundups(id, roundup_date, created_at, timed_sources, edition, snapshot)
        VALUES (99, '2027-11-05', ?, '[]', 'morning', NULL)`, [fallNow - day]);
    });
    const compatRoundups = await fetchRoundups(fallPeer, false);
    const compatNoUpcomingKey = required(compatRoundups.find(r => r.id === fallRoundup.id));
    const compatLegacyNull = required(compatRoundups.find(r => r.id === 99));
    assert.equal('upcoming' in compatNoUpcomingKey, false);
    assert.equal('upcoming' in compatLegacyNull, false);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('admin users report only current terms acceptance', async t => {
  const { call, admin, path } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'terms-viewer')).cookie;
  assert.equal((await call('/admin/members', { cookie: peer })).status, 403);
  for (const name of ['terms-none', 'terms-stale']) {
    assert.equal((await call('/admin/members', { method: 'POST', cookie: admin, body: { username: name, password: peerPassword, displayName: name } })).status, 201);
  }
  const db = await openDatabase(path);
  try { await db.run(sql => sql.query("UPDATE members SET accepted_terms_version = 'old' WHERE username = 'terms-stale'")); }
  finally { await db.onApplicationShutdown(); }
  const users = (await call('/admin/members', { cookie: admin })).data;
  assert.equal(users.find(user => user.username === adminCredentials.username)?.acceptedTerms, true);
  assert.equal(users.find(user => user.username === 'terms-none')?.acceptedTerms, false);
  assert.equal(users.find(user => user.username === 'terms-stale')?.acceptedTerms, false);
});

test('terms and deletion reject a different signed-in account', async t => {
  const { call, admin, path } = await fixture(t);
  const expectedId = (await call('/me', { cookie: admin })).data.id;
  assert.equal((await call('/admin/members', { method: 'POST', cookie: admin, body: { username: 'identity-other', password: adminCredentials.password, displayName: 'Other' } })).status, 201);
  const other = (await call('/auth/login', { method: 'POST', body: { username: 'identity-other', password: adminCredentials.password } })).cookie;
  const otherId = (await call('/me', { cookie: other })).data.id;
  const db = await openDatabase(path);
  try { await db.run(sql => sql.query('UPDATE members SET accepted_terms_version = NULL, terms_accepted_at = NULL WHERE id = ?', [otherId])); }
  finally { await db.onApplicationShutdown(); }
  assert.equal((await call('/changelog')).status, 401);
  assert.equal((await call('/changelog', { cookie: other })).status, 200);
  for (const memberId of [undefined, null, '1', 0]) {
    assert.equal((await call('/auth/terms', { method: 'POST', cookie: other, body: { version: termsVersion, memberId } })).status, 400);
  }
  assert.equal((await call('/auth/terms', { method: 'POST', cookie: other, body: { version: termsVersion, memberId: expectedId } })).status, 409);
  assert.equal((await call('/me', { method: 'DELETE', cookie: other, body: { currentPassword: adminCredentials.password, memberId: expectedId } })).status, 409);
  assert.equal((await call('/me', { cookie: other })).data.acceptedTermsVersion, null);
});

test('terms require explicit current acceptance and preserve the first acceptance time', async t => {
  const { call, admin, path } = await fixture(t, { acceptTerms: false });
  assert.equal((await call('/meetups', { cookie: admin })).status, 403);
  const memberId = (await call('/me', { cookie: admin })).data.id;
  for (const version of [undefined, 'old']) {
    assert.equal((await call('/auth/terms', { method: 'POST', cookie: admin, body: { version, memberId } })).status, 400);
  }
  assert.equal((await call('/auth/terms', { method: 'POST', cookie: admin, body: { version: termsVersion, memberId } })).status, 204);
  assert.equal((await call('/meetups', { cookie: admin })).status, 200);
  const db = await openDatabase(path);
  try {
    const before = await db.run(sql => sql.query('SELECT accepted_terms_version, terms_accepted_at FROM members WHERE username = ?', [adminCredentials.username]));
    assert.equal(before[0].accepted_terms_version, termsVersion);
    assert.equal(typeof before[0].terms_accepted_at, 'number');
    assert.equal((await call('/auth/terms', { method: 'POST', cookie: admin, body: { version: termsVersion, memberId } })).status, 204);
    assert.deepEqual(await db.run(sql => sql.query('SELECT accepted_terms_version, terms_accepted_at FROM members WHERE username = ?', [adminCredentials.username])), before);
  } finally { await db.onApplicationShutdown(); }
  const token = await invite(call, admin);
  const body = { token, username: 'terms-test', password: peerPassword };
  assert.equal((await call('/auth/register', { method: 'POST', body })).status, 400);
  assert.equal((await call('/auth/register', { method: 'POST', body: { ...body, termsVersion: 'old' } })).status, 400);
  const registered = await call('/auth/register', { method: 'POST', body: { ...body, termsVersion } });
  assert.equal(registered.status, 204);
  assert.equal((await call('/me', { cookie: registered.cookie })).data.acceptedTermsVersion, termsVersion);
  const memberDb = await openDatabase(path);
  try { await memberDb.run(async sql => {
    const [row] = await sql.query('SELECT accepted_terms_version, terms_accepted_at FROM members WHERE username = ?', ['terms-test']);
    assert.equal(row.accepted_terms_version, termsVersion);
    assert.equal(typeof row.terms_accepted_at, 'number');
    await sql.query('UPDATE members SET accepted_terms_version = ? WHERE username = ?', ['old', 'terms-test']);
  }); }
  finally { await memberDb.onApplicationShutdown(); }
  assert.equal((await call('/chat/crew/messages', { method: 'POST', cookie: registered.cookie, body: { body: 'Denied', clientId: 'terms-denied' } })).status, 403);
  assert.equal((await call('/me', { cookie: registered.cookie })).data.acceptedTermsVersion, 'old');
  assert.equal((await call('/me', { method: 'DELETE', cookie: registered.cookie, body: { currentPassword: 'incorrect' } })).status, 403);
  assert.equal((await call('/me', { method: 'DELETE', cookie: registered.cookie, body: { currentPassword: peerPassword } })).status, 204);
});

test('private meetup feedback enforces access, eligibility and lifecycle at the API', async t => {
  const end = Date.parse('2026-11-01T21:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: end - 1 });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const add = async (name: string, displayName?: string) => {
    const { cookie, status } = await register(call, await invite(call, admin), name);
    assert.equal(status, 204);
    if (displayName) assert.equal((await call('/me', { method: 'PATCH', cookie, body: { displayName } })).status, 200);
    return { cookie, id: (await call('/me', { cookie })).data.id };
  };
  const organizer = await add('feedback-organizer', 'Meetup Host');
  const author = await add('feedback-author', 'Hidden Attendee');
  const peer = await add('feedback-peer');
  const { data: meetup, status } = await call('/meetups', { method: 'POST', cookie: organizer.cookie,
    body: { title: 'Library meetup', startDate: '2026-11-01', endDate: '2026-11-03', durationMinutes: 60 } });
  assert.equal(status, 201);
  const route = `/meetups/${meetup.id}` as const;
  const feedback = `${route}/feedback`;
  const body = { ownerId: author.id, workedWell: '  Private notes <b>in plain text</b>  ', attended: true, proposalVersion: 2 };
  const save = (cookie: Session = author.cookie, data: unknown = body) => call(feedback, { method: 'POST', cookie, body: data });
  const edit = (cookie: Session, ownerId: number) => call(feedback, { method: 'PATCH', cookie, body: { ownerId, couldImprove: 'More seats', proposalVersion: 2 } });
  const remove = (cookie: Session, ownerId: number) => call(feedback, { method: 'DELETE', cookie, body: { ownerId } });
  const read = (cookie: Session) => call(feedback, { cookie });
  const db = await openDatabase(path);
  try {
    const startAt = end - 60 * minute;
    assert.equal((await save()).status, 409, 'an unconfirmed meetup never qualifies');
    await db.run(async sql => {
      await sql.query('UPDATE meetups SET proposed_start = ?, proposal_version = 2 WHERE id = ?', [startAt, meetup.id]);
      await sql.query('INSERT INTO meetup_rsvps(meetup_id, member_id, proposal_version, answer) VALUES (?, ?, 1, ?)', [meetup.id, author.id, 'yes']);
      await sql.query('UPDATE members SET show_meetup_attendance = 0 WHERE id = ?', [author.id]);
    });
    assert.equal((await read(null)).status, 401);
    assert.equal((await save(null)).status, 401);
    assert.equal((await save()).status, 409, 'a proposed time never qualifies');
    await db.run(sql => sql.query('UPDATE meetups SET confirmed_start = proposed_start WHERE id = ?', [meetup.id]));
    assert.equal((await save()).status, 409, 'one millisecond before the end');
    assert.deepEqual((await read(organizer.cookie)).data, { role: 'pending', retryAfterMs: 1 }, 'fast device clocks can retry at the server end boundary');
    assert.equal((await read(peer.cookie)).status, 404, 'the pending response is private too');
    t.mock.timers.setTime(end);
    assert.equal((await save()).status, 403, 'a stale Yes does not qualify');
    const rsvp = (answer: string) => db.run(sql => sql.query(
      'UPDATE meetup_rsvps SET proposal_version = 2, answer = ? WHERE meetup_id = ? AND member_id = ?', [answer, meetup.id, author.id]));
    await rsvp('no');
    assert.equal((await save()).status, 403);
    assert.equal((await save(peer.cookie, { ...body, ownerId: peer.id })).status, 403, 'no RSVP does not qualify');
    await rsvp('maybe');
    assert.equal((await save(author.cookie, { ...body, proposalVersion: 1 })).status, 409, 'a form for an older occurrence cannot submit to this one');
    assert.equal((await save(peer.cookie)).status, 409, 'the signed-in account must match');
    for (const invalid of [{ attended: undefined }, { attended: false }, { attended: 'true' },
      { workedWell: '  ' }, { workedWell: 12 }, { workedWell: 'x'.repeat(2001) },
      { couldImprove: null }, { couldImprove: 'x'.repeat(2001) }, { authorId: peer.id }]) {
      assert.equal((await save(author.cookie, { ...body, ...invalid })).status, 400);
    }
    assert.equal((await save(organizer.cookie, { ...body, ownerId: organizer.id })).status, 403);
    assert.deepEqual((await read(organizer.cookie)).data, { role: 'organizer', entries: [] });
    const block = (cookie: Session, ownerId: number, peerId: number, method: 'PUT' | 'DELETE') =>
      call(`/me/blocks/${peerId}`, { method, cookie, body: { ownerId } });
    for (const [cookie, ownerId, peerId] of [[organizer.cookie, organizer.id, author.id], [author.cookie, author.id, organizer.id]] as const) {
      assert.equal((await block(cookie, ownerId, peerId, 'PUT')).status, 204);
      assert.equal((await save()).status, 403, 'new feedback respects blocks in either direction');
      assert.equal((await block(cookie, ownerId, peerId, 'DELETE')).status, 204);
    }
    const readSideEffects = () => db.run(async sql => Promise.all([
      sql.query('SELECT * FROM push_jobs ORDER BY id'), sql.query('SELECT * FROM admin_activity ORDER BY id'),
      sql.query('SELECT * FROM chat_messages ORDER BY id'),
    ]));
    assert.equal((await call('/chat/crew/messages', { method: 'POST', cookie: organizer.cookie,
      body: { meetupId: meetup.id, clientId: 'feedback-privacy-test' } })).status, 201);
    const sharedPayloads = () => Promise.all([
      call('/chat/crew/messages', { cookie: peer.cookie }), call('/meetups', { cookie: peer.cookie }),
      call(route, { cookie: peer.cookie }), call(route, { cookie: admin }),
    ]).then(results => results.map(result => result.data));
    const before = await readSideEffects();
    const sharedBefore = await sharedPayloads();
    const [created, repeated] = await Promise.all([save(), save()]);
    assert.equal(created.status, 201, 'a current Maybe qualifies at the exact end');
    assert.deepEqual(created.data, repeated.data);
    assert.equal((await save(author.cookie, { ...body, workedWell: 'Second tab draft' })).status, 409);
    const entry = { authorId: author.id, authorName: 'Hidden Attendee', workedWell: body.workedWell.trim(), couldImprove: '',
      createdAt: new Date(end).toISOString(), updatedAt: new Date(end).toISOString() };
    assert.deepEqual((await read(organizer.cookie)).data, { role: 'organizer', entries: [entry] });
    assert.deepEqual((await read(author.cookie)).data, { role: 'attendee', entry, canWrite: true, blocked: false });
    assert.equal((await call(feedback, { cookie: organizer.cookie,
      headers: { 'X-Meetup-Feedback-Member-Id': String(author.id) } })).status, 409);
    assert.deepEqual(await readSideEffects(), before);
    assert.deepEqual(await sharedPayloads(), sharedBefore);

    for (const { cookie, id: ownerId } of [peer, { cookie: admin, id: 1 }]) {
      assert.equal((await read(cookie)).status, 404);
      assert.equal((await edit(cookie, ownerId)).status, 403);
      assert.equal((await remove(cookie, ownerId)).status, 404);
      const detail = await call(route, { cookie });
      assert.equal(detail.status, 200);
      assert.equal(detail.data.canManage, ownerId === 1);
      assert.doesNotMatch(JSON.stringify(detail.data), /feedback|Private notes|Hidden Attendee/i);
    }
    assert.equal((await edit(organizer.cookie, organizer.id)).status, 403);
    assert.equal((await remove(organizer.cookie, organizer.id)).status, 404);
    const proposal = { start: '2026-11-02T20:00:00Z', proposalVersion: 2, acknowledgeAvailability: true };
    const proposed = await call(`${route}/proposal`, { method: 'POST', cookie: organizer.cookie, body: proposal });
    assert.equal(proposed.status, 409);
    assert.match(errorMessage(proposed.data), /Meet Again/);
    for (const changes of [{ durationMinutes: 90 }, { startDate: '2026-10-31', endDate: '2026-11-03' }]) {
      const edited = await call(route, { method: 'PATCH', cookie: organizer.cookie, body: { proposalVersion: 2, ...changes } });
      assert.equal(edited.status, 409);
      assert.match(errorMessage(edited.data), /Meet Again/);
      assert.equal((await call(route, { method: 'PATCH', cookie: admin, body: { proposalVersion: 2, ...changes } })).status, 403);
    }
    assert.equal((await call(route, { method: 'PATCH', cookie: organizer.cookie, body: { meetingSpot: 'Library' } })).status, 204);
    const duplicate = await call('/meetups', { method: 'POST', cookie: organizer.cookie,
      body: { title: 'Another meetup', startDate: '2026-11-02', endDate: '2026-11-02', durationMinutes: 60 } });
    assert.equal(duplicate.status, 201);
    assert.deepEqual(await db.run(sql => sql.query('SELECT meetup_id FROM meetup_feedback')), [{ meetup_id: meetup.id }]);

    t.mock.timers.tick(1000);
    const beforeEdit = await readSideEffects();
    assert.equal((await edit(author.cookie, author.id)).status, 200);
    assert.deepEqual(await readSideEffects(), beforeEdit);
    const updated = { ...entry, workedWell: '', couldImprove: 'More seats', updatedAt: new Date(end + 1000).toISOString() };
    assert.deepEqual((await read(organizer.cookie)).data, { role: 'organizer', entries: [updated] });
    await rsvp('yes');
    for (const [cookie, ownerId, peerId] of [[organizer.cookie, organizer.id, author.id], [author.cookie, author.id, organizer.id]] as const) {
      assert.equal((await block(cookie, ownerId, peerId, 'PUT')).status, 204);
      assert.equal((await edit(author.cookie, author.id)).status, 403);
      assert.equal((await read(author.cookie)).status, 200);
      assert.equal((await read(organizer.cookie)).status, 200);
      const beforeDelete = await readSideEffects();
      assert.equal((await remove(author.cookie, author.id)).status, 204);
      assert.deepEqual(await readSideEffects(), beforeDelete);
      assert.equal((await block(cookie, ownerId, peerId, 'DELETE')).status, 204);
      assert.equal((await edit(author.cookie, author.id)).status, 404, 'an edit cannot recreate deleted feedback');
      assert.equal((await save()).status, 201, 'a current Yes qualifies');
    }
    await db.run(sql => sql.query('UPDATE members SET active = 0 WHERE id = ?', [author.id]));
    assert.equal((await read(author.cookie)).status, 401);
    assert.equal((await edit(author.cookie, author.id)).status, 401);
    assert.equal((await remove(author.cookie, author.id)).status, 401);
    assert.equal((await read(organizer.cookie)).status, 200);
    await db.run(sql => sql.query('INSERT INTO meetup_rsvps(meetup_id, member_id, proposal_version, answer) VALUES (?, ?, 2, ?)', [meetup.id, peer.id, 'yes']));
    assert.deepEqual((await read(peer.cookie)).data, { role: 'attendee', entry: null, canWrite: true, blocked: false });
    await db.run(sql => sql.query('UPDATE members SET active = 1 WHERE id = ?', [author.id]));
    assert.equal((await call('/me', { method: 'DELETE', cookie: author.cookie, body: { currentPassword: peerPassword } })).status, 204);
    assert.deepEqual((await read(organizer.cookie)).data, { role: 'organizer', entries: [] });
    assert.equal((await save(peer.cookie, { ...body, ownerId: peer.id, couldImprove: 'x'.repeat(2000) })).status, 201);
    assert.equal((await call(route, { method: 'DELETE', cookie: organizer.cookie })).status, 204);
    assert.equal((await read(organizer.cookie)).status, 404);
    assert.equal((await save(peer.cookie, { ...body, ownerId: peer.id })).status, 404);
    assert.deepEqual(await db.run(sql => sql.query('SELECT * FROM meetup_feedback')), []);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('meetup attendance migration enables names for existing members and defaults new members on', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-attendance-migration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'crew.sqlite');
  const legacy = await new DataSource({
    type: 'better-sqlite3', database: path, migrationsRun: true,
    migrations: Object.values(migrationTypes).filter(migration => Number(migration.name.slice(-13)) < 1760000000031),
  }).initialize();
  try {
    await legacy.query("INSERT INTO members(username, display_name, password_hash) VALUES ('legacy', 'Legacy', '')");
  } finally {
    await legacy.destroy();
  }
  const upgraded = await openDatabase(path);
  try {
    await upgraded.run(async db => {
      assert.deepEqual(await db.query('SELECT show_meetup_attendance FROM members'), [{ show_meetup_attendance: 1 }]);
      assert.deepEqual(await db.query("INSERT INTO members(username, display_name, password_hash) VALUES ('new', 'New', '') RETURNING show_meetup_attendance"),
        [{ show_meetup_attendance: 1 }]);
    });
  } finally {
    await upgraded.onApplicationShutdown();
  }
});

test('chat attendance migration preserves existing system events and never schedules old Yes replies', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-chat-attendance-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'crew.sqlite');
  const migrations = Object.values(migrationTypes);
  const legacy = await new DataSource({
    type: 'better-sqlite3', database: path, migrationsRun: true,
    migrations: migrations.filter(migration => Number(migration.name.slice(-13)) < 1760000000033),
  }).initialize();
  const chat = 'SELECT id, kind, sobriety_milestone_day, body FROM chat_messages ORDER BY id';
  const exception = { member_id: 2, start: Date.parse('2099-01-01T18:00:00Z'), end: Date.parse('2099-01-01T19:00:00Z') };
  let before: unknown;
  try {
    await legacy.query(`INSERT INTO members(username, display_name, password_hash)
      VALUES ('host','Host',''), ('attendee','Attendee','')`);
    await legacy.query(`INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id, proposal_version)
      VALUES ('Coffee', '2099-01-01', '2099-01-01', 60, 1, 1)`);
    await legacy.query("INSERT INTO meetup_rsvps VALUES (1, 1, 2, 'yes')");
    await legacy.query('INSERT INTO member_availability_exceptions(member_id, start, end) VALUES (?, ?, ?)',
      [exception.member_id, exception.start, exception.end]);
    await legacy.query(`INSERT INTO chat_messages(sender_id, client_id, body, created_at, kind, sobriety_milestone_day)
      VALUES (2, '', '', 1, 'member-joined', NULL),
        (2, 'sobriety:2026-11-01', 'A celebration', 2, 'message', '2026-11-01')`);
    before = await legacy.query(chat);
  } finally {
    await legacy.destroy();
  }
  const db = await openDatabase(path);
  try {
    await db.run(async sql => {
      assert.deepEqual(await sql.query(chat), before);
      assert.deepEqual(await sql.query('SELECT answer, chat_notice_due_at, accepted_at FROM meetup_rsvps'),
        [{ answer: 'yes', chat_notice_due_at: null, accepted_at: null }]);
      assert.deepEqual(await sql.query('SELECT created_at FROM meetups'), [{ created_at: null }]);
      await assert.rejects(sql.query("UPDATE chat_messages SET body = 'Changed' WHERE id = 2"), /Automated celebrations cannot be edited/);
    });
  } finally {
    await db.onApplicationShutdown();
  }
  const upgraded = await new DataSource({ type: 'better-sqlite3', database: path, migrations }).initialize();
  try {
    await undoMigrationsFrom(upgraded, 1760000000033);
    assert.deepEqual(await upgraded.query("SELECT name FROM sqlite_schema WHERE name = 'chat_daily_tips'"), []);
    assert.deepEqual(await upgraded.query("SELECT name FROM pragma_table_info('chat_messages') WHERE name IN ('shared_spontaneous_id', 'shared_meetup_photo_id', 'shared_photo_meetup_id')"), []);
    assert.deepEqual(await upgraded.query("SELECT name FROM pragma_table_info('meetups') WHERE name = 'welcome_note'"), []);
    assert.deepEqual(await upgraded.query("SELECT name FROM sqlite_schema WHERE name = 'meetup_feedback'"), []);
    assert.deepEqual(await upgraded.query(chat), before);
    assert.deepEqual(await upgraded.query('SELECT answer FROM meetup_rsvps'), [{ answer: 'yes' }]);
    assert.deepEqual(await upgraded.query('SELECT member_id, start, end FROM member_availability_exceptions'),
      [exception]);
    const [lastMigration] = await upgraded.query('SELECT name FROM migrations ORDER BY id DESC LIMIT 1');
    assert.equal(lastMigration.name, 'MemberAvailabilityExceptions1760000000032');
  } finally {
    await upgraded.destroy();
  }
});

test('meetup attendance privacy defaults on and requires a persisted boolean', async t => {
  const { call, admin } = await fixture(t);
  const { cookie } = await register(call, await invite(call, admin), 'attendance-member');
  const setting = (data: ResponseOf<MemberController['me']>) => data.showMeetupAttendance;
  assert.equal(setting((await call('/me', { cookie: admin })).data), true);
  assert.equal(setting((await call('/me', { cookie })).data), true);
  for (const invalid of [0, 1, 'false', null, [], {}]) {
    assert.equal((await call('/me', { method: 'PATCH', cookie, body: { showMeetupAttendance: invalid } })).status, 400);
  }
  assert.equal((await call('/me', { method: 'PATCH', cookie, body: { showMeetupAttendance: false } })).status, 200);
  assert.equal(setting((await call('/me', { cookie })).data), false);
  await call('/me', { method: 'PATCH', cookie, body: { aboutMe: 'Still private' } });
  assert.equal(setting((await call('/me', { cookie })).data), false);
  assert.equal((await call('/me', { method: 'PATCH', cookie, body: { showMeetupAttendance: true } })).status, 200);
  assert.equal(setting((await call('/me', { cookie })).data), true);
});

test('meetup attending lists expose only sanitized names for the organizer and active current replies', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T18:00:00Z') });
  const { call, admin, path: databasePath } = await fixture(t);
  const db = await openDatabase(databasePath);
  try {
    await db.run(async sql => {
      for (const name of ['Zulu', 'Hidden attendee', 'Maybe attendee', 'No attendee', 'Stale attendee', 'Inactive attendee']) {
        await sql.query('INSERT INTO members(username, display_name, password_hash) VALUES (?, ?, ?)', [name, name, '']);
      }
    });
    const { data: meetup } = await call('/meetups', { method: 'POST', cookie: admin,
      body: { title: 'Attendance', startDate: '2027-01-01', endDate: '2027-01-01', durationMinutes: 60 } });
    const path = `/meetups/${meetup.id}` as const;
    const attending = async () => (await call(path, { cookie: admin })).data.attendees;
    const summary = async (cookie: Session) => {
      const { status, data } = await call('/meetups', { cookie });
      assert.equal(status, 200);
      return required(data.find(row => row.id === meetup.id));
    };
    assert.deepEqual(await attending(), { yes: [{ id: 1, displayName: 'crew-admin' }], maybe: [], no: [] });
    assert.equal(Object.hasOwn(await summary(admin), 'rsvpTally'), false);
    await db.run(async sql => {
      await sql.query('UPDATE meetups SET proposal_version = 2, proposed_start = ? WHERE id = ?', [Date.parse('2027-01-01T20:00:00Z'), meetup.id]);
      for (const [memberId, version, answer] of [[1, 2, 'yes'], [2, 2, 'yes'], [3, 2, 'yes'], [4, 2, 'maybe'], [5, 2, 'no'], [6, 1, 'yes'], [7, 2, 'yes']]) {
        await sql.query('INSERT INTO meetup_rsvps(meetup_id, member_id, proposal_version, answer) VALUES (?, ?, ?, ?)', [meetup.id, memberId, version, answer]);
      }
      await sql.query('UPDATE members SET active = 0 WHERE id = 7');
      await sql.query('UPDATE members SET show_meetup_attendance = 0 WHERE id = 3');
    });
    assert.deepEqual(await attending(), { yes: [{ displayName: 'Crew member' }, { id: 1, displayName: 'crew-admin' }, { id: 2, displayName: 'Zulu' }], maybe: [{ id: 4, displayName: 'Maybe attendee' }], no: [{ id: 5, displayName: 'No attendee' }] });
    await db.run(sql => sql.query('UPDATE members SET show_meetup_attendance = 0 WHERE id IN (4, 5)'));
    assert.equal((await call('/me', { method: 'PATCH', cookie: admin, body: { showMeetupAttendance: false } })).status, 200);
    assert.deepEqual(await attending(), { yes: [{ displayName: 'Crew member' }, { displayName: 'Crew member' }, { id: 2, displayName: 'Zulu' }], maybe: [{ displayName: 'Crew member' }], no: [{ displayName: 'Crew member' }] });
    const detail = (await call(path, { cookie: admin })).data;
    assert.equal(detail.organizerName, 'crew-admin');
    assert.deepEqual(detail.rsvpTally, { canMakeIt: 3, maybe: 1, cantMakeIt: 1, awaitingReply: 1 });
    const organizerSummary = await summary(admin);
    assert.deepEqual('rsvpTally' in organizerSummary ? organizerSummary.rsvpTally : undefined, { canMakeIt: 3, maybe: 1, cantMakeIt: 1 });
    const viewer = (await register(call, await invite(call, admin), 'attendance-viewer')).cookie;
    const memberSummary = await summary(viewer);
    assert.deepEqual('rsvpTally' in memberSummary ? memberSummary.rsvpTally : undefined,
      { canMakeIt: 3, maybe: 1, cantMakeIt: 1 });
    assert.equal(Object.hasOwn(memberSummary, 'attendees'), false);
    assert.equal(Object.hasOwn(memberSummary, 'awaitingReply'), false);
    await db.run(sql => sql.query('UPDATE meetups SET confirmed_start = proposed_start WHERE id = ?', [meetup.id]));
    const confirmedSummary = await summary(admin);
    assert.deepEqual('rsvpTally' in confirmedSummary ? confirmedSummary.rsvpTally : undefined,
      { canMakeIt: 3, maybe: 1, cantMakeIt: 1 });
    const confirmedMemberSummary = await summary(viewer);
    assert.deepEqual('rsvpTally' in confirmedMemberSummary ? confirmedMemberSummary.rsvpTally : undefined,
      { canMakeIt: 3, maybe: 1, cantMakeIt: 1 });
    assert.deepEqual(await attending(), { yes: [{ displayName: 'Crew member' }, { displayName: 'Crew member' }, { id: 2, displayName: 'Zulu' }], maybe: [{ displayName: 'Crew member' }], no: [{ displayName: 'Crew member' }] });
    const visible = (await call(path, { cookie: viewer })).data;
    assert.deepEqual(visible.attendees, await attending());
    assert.equal(Object.hasOwn(visible, 'rsvpTally'), false);
    await db.run(sql => sql.query('UPDATE meetups SET confirmed_start = NULL WHERE id = ?', [meetup.id]));
    t.mock.timers.setTime(Date.parse('2027-01-01T21:00:00Z'));
    assert.equal(Object.hasOwn(await summary(admin), 'rsvpTally'), false);
    assert.equal(Object.hasOwn(await summary(viewer), 'rsvpTally'), false);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('the not-replied count reaches only the organizer, and hidden names reach nobody', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T18:00:00Z') });
  const { call, admin } = await fixture(t);
  const join = async (username: string, displayName: string) =>
    (await register(call, await invite(call, admin), username, displayName)).cookie;
  const organizer = await join('plan-organizer', 'Plan Organizer');
  const invitee = await join('plan-invitee', 'Plan Invitee');
  const hidden = await join('quiet-person', 'Quiet Person');
  assert.equal((await call('/me', { method: 'PATCH', cookie: hidden, body: { showMeetupAttendance: false } })).status, 200);

  const plan = { startDate: '2027-01-02', endDate: '2027-01-02', durationMinutes: 60,
    start: '2027-01-02T20:00:00.000Z', acknowledgeAvailability: true };
  const single = await call('/meetups', { method: 'POST', cookie: organizer, body: { ...plan, title: 'Once' } });
  assert.equal(single.status, 201, JSON.stringify(single.data));
  const repeated = await call('/meetups', { method: 'POST', cookie: organizer, body: { ...plan, title: 'Weekly',
    recurrence: { key: 'privacy-weekly', endDate: null, acknowledgeDst: true } } });
  assert.equal(repeated.status, 201, JSON.stringify(repeated.data));
  const seriesId = recurrenceId(repeated.data);
  const occurrence = required((await seriesDates(call, invitee, seriesId)).find(date => date.id !== null));
  const ids = [single.data.id, occurrence.id!];
  for (const id of ids) {
    const rsvp = await call(`/meetups/${id}/rsvp`, { method: 'POST', cookie: hidden, body: { answer: 'yes', proposalVersion: 1 } });
    assert.equal(rsvp.status, 204, JSON.stringify(rsvp.data));
  }

  const paths = ['/meetups', `/meetups?series=${seriesId}`, seriesDatesPath(seriesId), '/home', ...ids.map(id => `/meetups/${id}` as const)] as const;
  async function check() {
    for (const [viewer, cookie] of [['organizer', organizer], ['invitee', invitee], ['admin', admin]] as const) {
      for (const path of paths) {
        const response = await call(path, { cookie });
        assert.equal(response.status, 200);
        const body = JSON.stringify(response.data);
        assert.doesNotMatch(body, /Quiet Person|quiet-person/, `${viewer} ${path}`);
        // Home also has a list of meetups under the name awaitingReply. Only a count is private.
        if (viewer !== 'organizer') assert.doesNotMatch(body, /"awaitingReply":\d/, `${viewer} ${path}`);
      }
    }
    for (const id of ids) {
      const detail = (await call(`/meetups/${id}`, { cookie: organizer })).data;
      assert.equal(typeof detail.rsvpTally?.awaitingReply, 'number');
      assert.deepEqual(required(detail.attendees).yes.filter(person => person.id === undefined), [{ displayName: 'Crew member' }]);
      for (const cookie of [invitee, admin]) {
        assert.equal(Object.hasOwn((await call(`/meetups/${id}`, { cookie })).data, 'rsvpTally'), false);
      }
    }
  }
  await check();
  for (const id of ids) {
    assert.equal((await call(`/meetups/${id}/confirm`, { method: 'POST', cookie: organizer, body: { proposalVersion: 1 } })).status, 204);
  }
  await check();
});

async function seedLegacyAdmin(db: import('typeorm').DataSource) {
  const { username, password } = adminCredentials;
  await db.query('INSERT INTO members(username, password_hash, display_name, is_admin) VALUES (?, ?, ?, 1)',
    [username, await hashPassword(password), username]);
}

async function start(t: TestContext, database: string, directory?: string, verifierPath?: string, pausePush = false, acceptTerms = true) {
  const app = await createApp(database, verifierPath);
  let closing: Promise<void> | undefined;
  const close = () => closing ??= app.close();
  t.after(async () => {
    await close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });
  await app.listen(0, '127.0.0.1');
  if (pausePush) await app.get(Notifications).onModuleDestroy();
  const origin = await app.getUrl();
  const call = async <P extends string, M extends string = 'GET'>(
    path: P, { method, cookie, body, headers = {}, signal }: RequestOptions<M> = {},
  ) => {
    const verb = method ?? 'GET';
    const response = await fetch(origin + '/api' + path, {
      method: verb,
      signal,
      headers: {
        ...(verb !== 'GET' && { Origin: origin }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(cookie && { Cookie: cookie }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (acceptTerms && path === '/auth/login' && verb === 'POST' && response.status === 204) {
      const session = response.headers.get('set-cookie')?.split(';')[0];
      const profile = await fetch(origin + '/api/me', { headers: { ...headers, Cookie: session! } });
      assert.equal(profile.status, 200, await profile.clone().text());
      const member = await profile.json() as { id: number };
      const acceptance = await fetch(origin + '/api/auth/terms', { method: 'POST', headers: { Origin: origin, ...headers, 'Content-Type': 'application/json', Cookie: session! }, body: JSON.stringify({ version: termsVersion, memberId: member.id }) });
      assert.equal(acceptance.status, 204, await acceptance.text());
    }
    const type = response.headers.get('content-type')?.split(';', 1)[0];
    const data: unknown = response.status === 204 ? undefined : type === 'text/event-stream' ? response.body
      : type?.startsWith('image/') ? Buffer.from(await response.arrayBuffer()) : await response.json();
    return {
      status: response.status,
      // Tests assert the response status and expected payload separately.
      data: data as ResponseData<P, M>,
      cookie: response.headers.get('set-cookie')?.split(';')[0],
      headers: response.headers,
    };
  };
  call.origin = origin;
  call.close = close;
  call.chatNotices = app.get<InstanceType<typeof ChatNotices>>(ChatNotices);
  return call;
}

async function fixture(t: TestContext, { pausePush = false, acceptTerms = true, operator = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-api-'));
  const path = join(directory, 'test.sqlite');
  const credentials = operator ? operatorCredentials : adminCredentials;
  const verifierPath = operator ? join(directory, 'root.verifier') : undefined;
  if (verifierPath) {
    await writeFile(verifierPath, await hashPassword(credentials.password));
  } else {
    const db = await openDatabase(path);
    try {
      assert.equal(await bootstrapAdmin(db, credentials.username, credentials.password), 1);
    } finally {
      await db.onApplicationShutdown();
    }
  }
  const call = await start(t, path, directory, verifierPath, pausePush, acceptTerms);
  const login = await call('/auth/login', { method: 'POST', body: credentials });
  assert.equal(login.status, 204);
  assert.match(login.headers.get('set-cookie') ?? '', /HttpOnly; SameSite=Lax/i);
  assert.ok(login.cookie);
  return { call, admin: login.cookie, path };
}

async function invite(call: Call, admin: string | undefined) {
  const response = await call('/admin/links', { method: 'POST', cookie: admin, body: { kind: 'invite', recipientName: 'Invited crew member' } });
  assert.equal(response.status, 201);
  return response.data.token;
}

async function register(call: Call, token: string, username: string, displayName?: string) {
  return call('/auth/register', { method: 'POST', body: { token, username, password: peerPassword, displayName, termsVersion } });
}

const googleClientId = '123-test.apps.googleusercontent.com';
const googleHeaders = { 'X-Virtue-Google': '1' };

function googleTokens(t: TestContext) {
  const previous = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = googleClientId;
  t.after(() => {
    if (previous === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = previous;
  });
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  t.mock.method(OAuth2Client.prototype, 'getFederatedSignonCertsAsync', async () => ({
    certs: { fixture: publicKey.export({ type: 'spki', format: 'pem' }) },
  }));
  return (nonce: string, claims: Record<string, unknown> = {}, badSignature = false) => {
    const now = Math.floor(Date.now() / 1000);
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const jwt = encode({ alg: 'RS256', kid: 'fixture' }) + '.' + encode({
      iss: 'https://accounts.google.com', aud: googleClientId, iat: now, exp: now + 3600,
      sub: 'google-member', nonce, email_verified: true, email: 'match@example.com', ...claims,
    });
    return jwt + '.' + (badSignature ? 'bad' : sign('RSA-SHA256', Buffer.from(jwt), privateKey).toString('base64url'));
  };
}

async function googleChallenge(call: Call, action: string, fields: Record<string, unknown> = {}, session?: string) {
  const response = await call('/auth/google/challenge', { method: 'POST', headers: googleHeaders, cookie: session,
    body: { action, ...fields } });
  assert.equal(response.status, 200, errorMessage(response.data));
  const { nonce } = response.data as { nonce: string };
  assert.match(nonce, /^[A-Za-z0-9_-]{43}$/);
  const browser = required(response.cookie);
  return { nonce, browser, cookie: session ? session + '; ' + browser : browser };
}

test('Google rejects invalid credentials and never signs in based on a matching email', async t => {
  const token = googleTokens(t);
  const { call, admin } = await fixture(t);
  assert.deepEqual((await call('/auth/google/config')).data, { clientId: googleClientId });
  const google = (cookie: string, credential?: string, headers: Record<string, string> = googleHeaders) =>
    call('/auth/google/login', { method: 'POST', cookie, headers, body: { credential } });
  assert.equal((await call('/me', { method: 'PATCH', cookie: admin, body: { email: 'match@example.com' } })).status, 200);
  const challenge = await googleChallenge(call, 'login');
  const valid = token(challenge.nonce);
  for (const invalid of [undefined, 'bad', token(challenge.nonce, {}, true),
    token(challenge.nonce, { exp: Math.floor(Date.now() / 1000) - 1 }),
    token(challenge.nonce, { aud: 'wrong-client' }), token(challenge.nonce, { iss: 'https://invalid.example' }),
    token(challenge.nonce, { sub: '' }), token(challenge.nonce, { nonce: undefined })]) {
    assert.equal((await google(challenge.cookie, invalid)).status, 401);
  }
  assert.equal((await google(challenge.cookie, valid, { 'X-Virtue-Google': '' })).status, 403);
  assert.equal((await google(challenge.cookie, valid, { ...googleHeaders, Origin: 'https://invalid.example' })).status, 403);
  assert.equal((await google('virtue_google=' + newToken(), valid)).status, 401);
  const unlinked = await google(challenge.cookie, valid);
  assert.equal(unlinked.status, 401);
  assert.match(errorMessage(unlinked.data), /Profile|invitation/i);
  assert.equal(unlinked.cookie, undefined);
  assert.equal((await call('/admin/members', { cookie: admin })).data.length, 1);
  assert.doesNotMatch(errorMessage((await google(challenge.cookie, valid)).data), /Profile|invitation/i);
});

test('Google registration claims one invitation and requires current terms', async t => {
  const token = googleTokens(t);
  const { call, admin } = await fixture(t);
  assert.equal((await call('/me', { method: 'PATCH', cookie: admin, body: { email: 'match@example.com' } })).status, 200);
  const invitation = await invite(call, admin);
  const badTerms = await googleChallenge(call, 'register', { token: invitation });
  const badTermsCredential = token(badTerms.nonce);
  const submit = (c: typeof badTerms, terms: string, jwt: string, actualInvite = invitation) =>
    call('/auth/google/register', { method: 'POST', headers: googleHeaders, cookie: c.cookie,
      body: { token: actualInvite, termsVersion: terms, credential: jwt } });
  assert.equal((await submit(badTerms, 'old', badTermsCredential)).status, 400);
  assert.equal((await submit(badTerms, termsVersion, badTermsCredential)).status, 401);
  const challenge = await googleChallenge(call, 'register', { token: invitation });
  const credential = token(challenge.nonce);
  const other = await invite(call, admin);
  assert.equal((await submit(challenge, termsVersion, credential, other)).status, 401);
  const second = await googleChallenge(call, 'register', { token: invitation });
  const raced = await Promise.all([submit(challenge, termsVersion, credential), submit(second, termsVersion,
    token(second.nonce, { sub: 'second-google-member' }))]);
  assert.deepEqual(raced.map(result => result.status).sort(), [204, 404]);
  const created = raced.find(result => result.status === 204)!;
  const { data: member } = await call('/me', { cookie: created.cookie });
  assert.equal(member.setupRequired, true);
  assert.equal(member.setupNamePending, true);
  assert.equal(member.acceptedTermsVersion, termsVersion);
  assert.equal(member.email, '');
  assert.equal(member.emailAudience, 'onlyMe');
  assert.notEqual(member.id, (await call('/me', { cookie: admin })).data.id);
  assert.equal((await call('/me', { cookie: admin })).data.email, 'match@example.com');
  assert.equal((await submit(challenge, termsVersion, credential)).status, 401);
  assert.equal((await call('/links/' + other)).status, 200);
  const linkedSub = raced[0].status === 204 ? 'google-member' : 'second-google-member';
  const duplicate = await googleChallenge(call, 'register', { token: other });
  assert.equal((await submit(duplicate, termsVersion, token(duplicate.nonce, { sub: linkedSub }), other)).status, 409);
  const retry = await googleChallenge(call, 'register', { token: other });
  assert.equal((await submit(retry, termsVersion, token(retry.nonce, { sub: 'another-google-member' }), other)).status, 204);
});

test('Google challenges expire and password sign-in or logout supersedes outstanding challenges', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const token = googleTokens(t);
  const { call } = await fixture(t);
  const finish = (item: Awaited<ReturnType<typeof googleChallenge>>) =>
    call('/auth/google/login', { method: 'POST', headers: googleHeaders, cookie: item.cookie,
      body: { credential: token(item.nonce) } });
  const expired = await googleChallenge(call, 'login');
  t.mock.timers.tick(5 * 60 * 1000 + 1);
  assert.match(errorMessage((await finish(expired)).data), /expired/);
  const superseded = await googleChallenge(call, 'login');
  assert.equal((await call('/auth/login', { method: 'POST', cookie: superseded.cookie, body: adminCredentials })).status, 204);
  assert.match(errorMessage((await finish(superseded)).data), /expired/);
  // A signed-out browser has no member session to revoke. Logout must clear its Google challenge too.
  const loggedOut = await googleChallenge(call, 'login');
  assert.equal((await call('/auth/logout', { method: 'POST', cookie: loggedOut.cookie })).status, 204);
  const replay = await finish(loggedOut);
  assert.equal(replay.status, 401);
  assert.match(errorMessage(replay.data), /expired/);
});

test('Google linking binds the action, member, and session and preserves password access', async t => {
  const token = googleTokens(t);
  const { call, admin } = await fixture(t);
  const first = required((await register(call, await invite(call, admin), 'google-first')).cookie);
  const second = required((await register(call, await invite(call, admin), 'google-second')).cookie);
  const ids = await Promise.all([first, second].map(async cookie => (await call('/me', { cookie })).data.id));
  const challenge = await googleChallenge(call, 'link', { memberId: ids[0] }, first);
  const finish = (cookie: string, memberId: number, credential: string, currentPassword = peerPassword) =>
    call('/auth/google/link', { method: 'POST', headers: googleHeaders, cookie, body: { memberId, credential, currentPassword } });
  const credential = token(challenge.nonce);
  assert.equal((await finish(challenge.cookie, ids[1], credential)).status, 409);
  assert.equal((await finish(second + '; ' + challenge.browser, ids[1], credential)).status, 401);
  const otherSession = required((await call('/auth/login', { method: 'POST', body: { username: 'google-first', password: peerPassword } })).cookie);
  assert.equal((await finish(otherSession + '; ' + challenge.browser, ids[0], credential)).status, 401);
  assert.equal((await call('/auth/google/login', { method: 'POST', headers: googleHeaders, cookie: challenge.cookie,
    body: { credential } })).status, 401);
  assert.equal((await finish(challenge.cookie, ids[0], credential, 'incorrect')).status, 403);
  assert.equal((await finish(challenge.cookie, ids[0], credential)).status, 401);
  const challenges = await Promise.all([first, second].map((cookie, index) =>
    googleChallenge(call, 'link', { memberId: ids[index] }, cookie)));
  const raced = await Promise.all(challenges.map((item, index) => finish(item.cookie, ids[index], token(item.nonce))));
  assert.deepEqual(raced.map(result => result.status).sort(), [204, 409]);
  const winner = raced.findIndex(result => result.status === 204);
  const loser = 1 - winner;
  const stale = await googleChallenge(call, 'link', { memberId: ids[loser] }, [first, second][loser]);
  assert.equal((await call('/admin/members/' + ids[loser], { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await finish(stale.cookie, ids[loser], token(stale.nonce, { sub: 'new-sub' }))).status, 401);
  const login = await googleChallenge(call, 'login');
  const signIn = await call('/auth/google/login', { method: 'POST', headers: googleHeaders, cookie: login.cookie,
    body: { credential: token(login.nonce) } });
  assert.equal(signIn.status, 204);
  assert.equal((await call('/me', { cookie: signIn.cookie })).data.id, ids[winner]);
  assert.equal((await call('/auth/login', { method: 'POST', body: {
    username: winner === 0 ? 'google-first' : 'google-second', password: peerPassword,
  } })).status, 204);
  assert.equal((await call('/admin/members/' + ids[winner], { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  const inactive = await googleChallenge(call, 'login');
  assert.equal((await call('/auth/google/login', { method: 'POST', headers: googleHeaders, cookie: inactive.cookie,
    body: { credential: token(inactive.nonce) } })).status, 401);
});

test('Google only members can recover with a reset or delete using only a fresh proof of their linked identity', async t => {
  const token = googleTokens(t);
  const { call, admin } = await fixture(t);
  async function join(sub: string) {
    const invitation = await invite(call, admin);
    const challenge = await googleChallenge(call, 'register', { token: invitation });
    const signup = await call('/auth/google/register', { method: 'POST', headers: googleHeaders, cookie: challenge.cookie,
      body: { token: invitation, termsVersion, credential: token(challenge.nonce, { sub }) } });
    assert.equal(signup.status, 204);
    const session = required(signup.cookie);
    const { data: member } = await call('/me', { cookie: session });
    assert.equal(member.hasPassword, false);
    return { session, member };
  }
  const { session, member } = await join('delete-me');
  const remove = (cookie: string, form: object) => call('/me', {
    method: 'DELETE', cookie, headers: googleHeaders, body: { memberId: member.id, ...form },
  });
  assert.equal((await remove(session, { currentPassword: peerPassword })).status, 401);
  const login = await googleChallenge(call, 'login', {}, session);
  assert.equal((await remove(login.cookie, { credential: token(login.nonce, { sub: 'delete-me' }) })).status, 401);
  const wrong = await googleChallenge(call, 'delete', { memberId: member.id }, session);
  assert.equal((await remove(wrong.cookie, { credential: token(wrong.nonce, { sub: 'wrong-sub' }) })).status, 401);
  assert.equal((await remove(wrong.cookie, { credential: token(wrong.nonce, { sub: 'delete-me' }) })).status, 401);
  const right = await googleChallenge(call, 'delete', { memberId: member.id }, session);
  assert.equal((await remove(right.cookie, { credential: token(right.nonce, { sub: 'delete-me' }) })).status, 204);
  assert.equal((await call('/me', { cookie: session })).status, 401);

  const recovery = await join('recover-me');
  const beforeReset = await googleChallenge(call, 'login', {}, recovery.session);
  const reset = await call('/admin/links', { method: 'POST', cookie: admin,
    body: { kind: 'reset', memberId: recovery.member.id } });
  assert.equal(reset.status, 201, errorMessage(reset.data));
  const recovered = await call('/auth/reset', { method: 'POST', body: { token: reset.data.token, password: peerPassword } });
  assert.equal(recovered.status, 204);
  assert.equal((await call('/auth/google/login', { method: 'POST', headers: googleHeaders, cookie: beforeReset.cookie,
    body: { credential: token(beforeReset.nonce, { sub: 'recover-me' }) } })).status, 401);
  const updated = (await call('/me', { cookie: recovered.cookie })).data;
  assert.equal(updated.id, recovery.member.id);
  assert.equal(updated.hasPassword, true);
  assert.equal(updated.googleLinked, true);
  assert.equal((await call('/auth/login', { method: 'POST',
    body: { username: updated.username, password: peerPassword } })).status, 204);
});

test('Google is optional', async t => {
  const previous = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  t.after(() => { if (previous !== undefined) process.env.GOOGLE_CLIENT_ID = previous; });
  const { call } = await fixture(t);
  assert.deepEqual((await call('/auth/google/config')).data, { clientId: null });
  assert.equal((await call('/auth/google/challenge', { method: 'POST', headers: googleHeaders, body: { action: 'login' } })).status, 503);
  assert.equal((await call('/auth/login', { method: 'POST', body: adminCredentials })).status, 204);
});

test('Google root linking requires the operator password and login follows verifier rotation', async t => {
  const token = googleTokens(t);
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-google-root-'));
  const path = join(directory, 'test.sqlite');
  const verifierPath = join(directory, 'root.verifier');
  const root = { username: 'dylanh', password: 'test' };
  const rotated = { ...root, password: 'rotated-test-password' };
  await writeFile(verifierPath, await hashPassword(root.password));
  const call = await start(t, path, directory, verifierPath);
  const passwordLogin = (app: Call, body: typeof root) => app('/auth/login', { method: 'POST', body });
  const googleLogin = (app: Call, challenge: Awaited<ReturnType<typeof googleChallenge>>) =>
    app('/auth/google/login', { method: 'POST', headers: googleHeaders, cookie: challenge.cookie,
      body: { credential: token(challenge.nonce) } });

  const passwordSession = await passwordLogin(call, root);
  assert.equal(passwordSession.status, 204);
  const { data: member } = await call('/me', { cookie: passwordSession.cookie });
  const memberId = member.id;
  assert.equal(member.googleLinked, false);
  assert.equal((await googleLogin(call, await googleChallenge(call, 'login'))).status, 401);

  const link = () => googleChallenge(call, 'link', { memberId }, passwordSession.cookie);
  const finish = (challenge: Awaited<ReturnType<typeof link>>, currentPassword: string) =>
    call('/auth/google/link', { method: 'POST', headers: googleHeaders, cookie: challenge.cookie,
      body: { memberId, credential: token(challenge.nonce), currentPassword } });
  const wrong = await link();
  assert.equal((await finish(wrong, 'incorrect')).status, 403);
  assert.equal((await finish(wrong, root.password)).status, 401);
  assert.equal((await call('/me', { cookie: passwordSession.cookie })).data.googleLinked, false);
  const pendingLink = await link();
  const acceptedLink = await link();
  assert.notEqual(acceptedLink.browser, pendingLink.browser);
  assert.equal((await finish(acceptedLink, root.password)).status, 204);

  const googleSession = await googleLogin(call, await googleChallenge(call, 'login'));
  assert.equal(googleSession.status, 204);
  const { data: linked } = await call('/me', { cookie: googleSession.cookie });
  assert.equal(linked.id, memberId);
  assert.equal(linked.operatorManaged, true);
  assert.equal(linked.isAdmin, true);
  assert.equal(linked.googleLinked, true);
  assert.equal(linked.hasPassword, true);
  assert.equal((await call('/admin/database/scenarios', { cookie: googleSession.cookie })).status, 200);
  assert.equal((await call('/auth/google/challenge', { method: 'POST', headers: googleHeaders, cookie: googleSession.cookie,
    body: { action: 'delete', memberId } })).status, 403);
  assert.equal((await call('/me', { method: 'DELETE', headers: googleHeaders, cookie: googleSession.cookie,
    body: { memberId, credential: token(pendingLink.nonce) } })).status, 403);
  assert.equal((await call('/admin/links', { method: 'POST', cookie: googleSession.cookie,
    body: { kind: 'reset', memberId } })).status, 403);

  await t.test('rotation revokes sessions and pending session-bound challenges', async sub => {
    const pendingLogin = await googleChallenge(call, 'login', {}, googleSession.cookie);
    await writeFile(verifierPath, await hashPassword(rotated.password));
    const current = await start(sub, path, undefined, verifierPath);
    for (const cookie of [passwordSession.cookie, googleSession.cookie]) {
      assert.equal((await current('/me', { cookie })).status, 401);
    }
    assert.equal((await finish(pendingLink, root.password)).status, 401);
    assert.equal((await googleLogin(current, pendingLogin)).status, 401);
    const db = await openDatabase(path);
    try {
      const challenges = await db.run(sql => sql.query(
        'SELECT 1 FROM google_challenges WHERE nonce_hash IN (?, ?)',
        [tokenHash(pendingLink.nonce), tokenHash(pendingLogin.nonce)],
      ));
      assert.deepEqual(challenges, []);
    } finally {
      await db.onApplicationShutdown();
    }
    assert.equal((await googleLogin(call, await googleChallenge(call, 'login'))).status, 401);
    assert.equal((await passwordLogin(current, root)).status, 401);
    assert.equal((await passwordLogin(current, rotated)).status, 204);
    const fresh = await googleLogin(current, await googleChallenge(current, 'login'));
    assert.equal(fresh.status, 204);
    assert.equal((await current('/me', { cookie: fresh.cookie })).data.id, memberId);
    assert.equal((await call('/me', { cookie: fresh.cookie })).status, 401);

    const unconfigured = await start(sub, path);
    assert.equal((await googleLogin(unconfigured, await googleChallenge(unconfigured, 'login'))).status, 401);
    assert.equal((await passwordLogin(unconfigured, rotated)).status, 401);
  });
});

test('Home shows recent public activity and keeps attendance and personal plans private', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T18:00:00Z') });
  const { call, admin } = await fixture(t, { operator: true });
  const viewer = required((await register(call, await invite(call, admin), 'home-viewer', 'Home Viewer')).cookie);
  const peer = required((await register(call, await invite(call, admin), 'home-peer', 'Home Peer')).cookie);
  const hidden = required((await register(call, await invite(call, admin), 'home-hidden', 'Home Hidden')).cookie);
  for (const [cookie, displayName] of [[viewer, 'Home Viewer'], [peer, 'Home Peer'], [hidden, 'Home Hidden']]) {
    assert.equal((await call('/me', { method: 'PATCH', cookie, body: { displayName, setupStep: 0 } })).status, 200);
  }
  assert.equal((await call('/home', { cookie: null })).status, 401);
  assert.equal((await call('/home', { cookie: admin, headers: { 'X-Chat-Member-Id': '2' } })).status, 409);
  const home = async (cookie: string) => {
    const { status, data } = await call('/home', { cookie });
    assert.equal(status, 200);
    return data;
  };
  const { data: plan } = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Dashboard coffee', startDate: '2027-01-01', endDate: '2027-01-01', durationMinutes: 60,
    start: '2027-01-01T20:00:00.000Z', acknowledgeAvailability: true,
  } });
  const path = `/meetups/${plan.id}` as const;
  assert.equal((await call(`${path}/confirm`, { method: 'POST', cookie: admin, body: {
    proposalVersion: 1, meetingSpot: 'Library',
  } })).status, 204);
  const invited = await home(viewer);
  assert.deepEqual(invited.upcoming, []);
  assert.equal(invited.invitation?.id, plan.id);
  assert.ok(invited.feed.some(row => row.kind === 'meetup-updated' && row.href === path));
  assert.ok(!JSON.stringify(invited.feed).includes('Library'));
  assert.deepEqual(invited.attention, []);
  for (const cookie of [viewer, peer, hidden]) {
    assert.equal((await call(`${path}/rsvp`, { method: 'POST', cookie, body: { proposalVersion: 1, answer: 'yes' } })).status, 204);
  }
  assert.equal((await call('/spontaneous', { method: 'POST', cookie: peer, body: {
    title: 'Dash quick invite', clientId: 'home-quick-invite', startsAt: Date.now() + 30 * minute, location: 'Park',
  } })).status, 201);
  const { data: idea } = await call('/activity-ideas', { method: 'POST', cookie: admin, body: { title: 'Home idea' } });
  assert.equal((await call(`/activity-ideas/${idea.id}/volunteer`, { method: 'PUT', cookie: admin, body: { volunteering: true } })).status, 204);
  const conversion = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Converted home idea', sourceIdeaId: idea.id, startDate: '2027-01-02', endDate: '2027-01-02', durationMinutes: 60,
  } });
  assert.equal(conversion.status, 201);
  const announcement = await call('/chat/announcements/messages', { method: 'POST', cookie: admin,
    body: { clientId: 'home-announcement', body: 'News for the whole crew' } });
  assert.equal(announcement.status, 201);
  assert.equal((await call('/chat/dm/2/messages', { method: 'POST', cookie: admin,
    body: { clientId: 'home-private', body: 'Private chat body' } })).status, 201);
  assert.equal((await call('/chat/crew/messages', { method: 'POST', cookie: admin,
    body: { clientId: 'home-ordinary', body: 'Ordinary chat body' } })).status, 201);
  assert.equal((await call('/me', { method: 'PATCH', cookie: hidden, body: { sobrietyDate: '2026-01-01', showSobrietyDate: false } })).status, 200);
  await call.chatNotices.celebrateSobriety(Date.now());
  const celebration = (await call('/chat/crew/messages', { cookie: viewer })).data.find(row => row.kind === 'sobriety-celebration');
  assert.ok(celebration);
  assert.ok((await home(viewer)).feed.some(row => row.kind === 'milestone' && row.title.includes('Home Hidden')
    && row.href === `/chat?message=${celebration.id}`));
  const publish = t.mock.method(call.chatNotices, 'publish');
  assert.equal((await call('/me', { method: 'PATCH', cookie: hidden, body: { celebrateSobrietyMilestones: false } })).status, 200);
  assert.ok(publish.mock.calls.some(({ arguments: [thread] }) => thread[0] === null && thread[2] === 0),
    'withdrawing milestone consent invalidates open crew feeds');
  const dueAt = Date.now() + minute;
  assert.equal((await call('/me/connection-reminders', { method: 'POST', cookie: viewer,
    headers: { 'X-Reminder-Member-Id': '2' }, body: { peerId: 1, dueAt, note: 'Private Home reminder' } })).status, 200);
  assert.deepEqual((await home(viewer)).reminders, []);
  t.mock.timers.setTime(dueAt);
  assert.deepEqual((await home(viewer)).reminders.map(row => row.note), ['Private Home reminder']);
  assert.deepEqual((await home(admin)).reminders, []);
  assert.equal((await call('/me', { method: 'PATCH', cookie: hidden, body: { showMeetupAttendance: false } })).status, 200);
  assert.equal((await call('/me/blocks/2', { method: 'PUT', cookie: peer, body: { ownerId: 3 } })).status, 204);
  const feed = (await home(viewer)).feed;
  assert.ok(feed.some(row => row.kind === 'meetup' && row.href === path));
  assert.ok(feed.some(row => row.kind === 'member' && row.href === '/crew/4'));
  assert.ok(feed.some(row => row.kind === 'idea' && row.href === `/meetups/ideas/${idea.id}`));
  assert.ok(feed.some(row => row.kind === 'idea-converted' && row.href === `/meetups/${conversion.data.id}`));
  assert.ok(feed.some(row => row.kind === 'announcement' && row.detail === 'News for the whole crew'
    && row.href === `/chat/announcements?message=${announcement.data.id}`));
  assert.ok(feed.every(row => !['invitation', 'milestone'].includes(row.kind) && row.href !== '/crew/3'));
  assert.ok(!/Private chat body|Ordinary chat body|Private Home reminder/.test(JSON.stringify(feed)));
  assert.ok(feed.every((row, index) => index === 0 || feed[index - 1].createdAt >= row.createdAt));
  assert.deepEqual(feed.filter(row => row.kind === 'attendance').map(row => row.detail), ['Home Viewer']);
  assert.ok((await home(admin)).feed.some(row => row.kind === 'invitation' && row.title === 'Dash quick invite'));
  assert.deepEqual((await home(admin)).feed.filter(row => row.kind === 'attendance').map(row => row.detail), ['Home Viewer and 1 other']);
  t.mock.timers.setTime(dueAt + 30 * minute);
  assert.ok((await home(admin)).feed.every(row => row.kind !== 'invitation'));
  assert.deepEqual((await home(viewer)).upcoming.map(row => row.id), [plan.id]);
  assert.equal((await call(`${path}/rsvp`, { method: 'POST', cookie: viewer, body: { proposalVersion: 1, answer: 'maybe' } })).status, 204);
  assert.equal((await home(viewer)).feed.some(row => row.kind === 'attendance'), false);
  assert.equal((await call(`${path}/rsvp`, { method: 'POST', cookie: viewer, body: { proposalVersion: 1, answer: 'yes' } })).status, 204);
  assert.equal((await call(path, { method: 'PATCH', cookie: admin, body: { meetingSpot: 'West entrance' } })).status, 204);
  const updatedPlace = await home(viewer);
  const location = updatedPlace.attention.find(row => row.href === path);
  assert.equal(location?.kind, 'meetup-updated');
  assert.deepEqual(location?.changes, [
    { field: 'location', before: { spot: 'Library', address: null }, after: { spot: 'West entrance', address: null } },
  ]);
  assert.ok(!JSON.stringify(updatedPlace.feed).includes('West entrance'));
  const revised = await call(`${path}/proposal`, { method: 'POST', cookie: admin, body: {
    proposalVersion: 1, startDate: '2027-01-02', endDate: '2027-01-02', start: '2027-01-02T20:00:00Z',
    durationMinutes: 90, acknowledgeAvailability: true,
  } });
  assert.equal(revised.status, 204);
  const revisedHome = await home(viewer);
  assert.equal(revisedHome.attention[0].href, path);
  assert.deepEqual(revisedHome.attention[0].changes, [
    { field: 'time', before: { start: Date.parse('2027-01-01T20:00:00Z'), status: 'confirmed', planningTimeZone: 'America/Los_Angeles' },
      after: { start: Date.parse('2027-01-02T20:00:00Z'), status: 'proposed', planningTimeZone: 'America/Los_Angeles' } },
    { field: 'duration', before: 60, after: 90 },
  ]);
  assert.deepEqual(revisedHome.attention[1], location);
  assert.ok((await home(admin)).feed.every(row => row.kind !== 'attendance'));
  for (const cookie of [viewer, hidden]) {
    assert.equal((await call(`${path}/rsvp`, { method: 'POST', cookie, body: { proposalVersion: 2, answer: 'yes' } })).status, 204);
  }
  assert.equal((await call(path, { method: 'DELETE', cookie: admin })).status, 204);
  const canceled = await home(viewer);
  assert.deepEqual(canceled.upcoming, []);
  const cancellation = canceled.attention.find(row => row.kind === 'meetup-canceled' && row.title === 'Dashboard coffee');
  assert.ok(cancellation);
  assert.equal(cancellation.changes, undefined);
  assert.ok(canceled.feed.some(row => row.kind === 'meetup-canceled' && row.href === '/meetups'));
  assert.ok(canceled.feed.every(row => row.href !== path));
  assert.ok((await home(hidden)).attention.some(row => row.kind === 'meetup-canceled'));
  assert.equal((await call(`/meetups/${conversion.data.id}`, {
    method: 'PATCH', cookie: admin, body: { meetupType: 'virtual' },
  })).status, 204);
  const online = await home(admin);
  assert.deepEqual(online.attention[0].changes, [{ field: 'format', before: 'inPerson', after: 'virtual' }]);
  assert.equal((await call('/admin/members/4', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await call('/home', { cookie: hidden })).status, 401);
  assert.ok((await home(viewer)).feed.every(row => row.href !== '/crew/4'));
});

test('Home picks the first card by one rule and lists the other meetups with their Meetups rows', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T18:00:00Z') });
  const { call, admin } = await fixture(t, { operator: true });
  const viewer = required((await register(call, await invite(call, admin), 'rule-viewer', 'Rule Viewer')).cookie);
  assert.equal((await call('/me', { method: 'PATCH', cookie: viewer, body: { displayName: 'Rule Viewer', setupStep: 0 } })).status, 200);
  const home = async (cookie = viewer) => {
    const { status, data } = await call('/home', { cookie });
    assert.equal(status, 200);
    return data;
  };
  const plan = async (title: string, start: string, body: Record<string, unknown> = {}, cookie = admin) => {
    const date = new Date(Date.parse(start) - 8 * 60 * minute).toISOString().slice(0, 10);
    const { status, data } = await call('/meetups', { method: 'POST', cookie, body: {
      title, startDate: date, endDate: date, durationMinutes: 60, start, acknowledgeAvailability: true, ...body,
    } });
    assert.equal(status, 201);
    return data.id;
  };
  const reply = async (id: number, answer: string, cookie = viewer) => {
    assert.equal((await call(`/meetups/${id}/rsvp`, { method: 'POST', cookie, body: { proposalVersion: 1, answer } })).status, 204);
  };
  const titles = async () => {
    const data = await home();
    return [data.featured && [data.featured.meetup.title, data.featured.reason], data.yourMeetups.map(row => row.title)];
  };

  assert.deepEqual(await titles(), [null, []]);

  const next = await plan('Next week', '2027-01-09T19:00:00Z');
  const soon = await plan('Soon unanswered', '2027-01-02T00:00:00Z');
  const tonight = await plan('Tonight', '2027-01-02T03:00:00Z');
  await reply(tonight, 'yes');
  assert.deepEqual(await titles(), [['Tonight', 'today'], ['Soon unanswered', 'Next week']]);
  assert.equal((await home()).featured?.replyNeeded, 2);
  await reply(tonight, 'maybe');
  assert.deepEqual((await titles())[0], ['Tonight', 'today']);
  await reply(tonight, 'no');
  assert.deepEqual(await titles(), [['Soon unanswered', 'replyNeeded'], ['Next week']]);
  await reply(soon, 'no');
  await reply(next, 'maybe');
  assert.deepEqual(await titles(), [['Next week', 'upNext'], []]);
  assert.equal((await home()).featured?.meetup.rsvp, 'maybe');

  // The organizer starts with a Yes to their own meetup.
  const own = await plan('My own plan', '2027-01-01T23:00:00Z', {}, viewer);
  assert.deepEqual(await titles(), [['My own plan', 'today'], ['Next week']]);
  assert.equal((await home()).featured?.meetup.organizerId, (await call('/me', { cookie: viewer })).data.id);

  // Each new field is the row Meetups lists.
  const rows = (await call('/meetups', { cookie: viewer })).data;
  const shown = await home();
  assert.deepEqual(shown.featured?.meetup, rows.find(row => row.id === own));
  assert.deepEqual(shown.yourMeetups, [rows.find(row => row.id === next)]);

  // Installed Android apps read every earlier field.
  assert.deepEqual(Object.keys(shown).sort(), ['attention', 'awaitingReply', 'comingUp', 'featured', 'feed',
    'ideasGainingInterest', 'invitation', 'reminders', 'upcoming', 'yourMeetups']);
  assert.deepEqual(Object.keys(shown.upcoming[0]).sort(), ['confirmed', 'durationMinutes', 'endDate', 'hasVideoCall', 'id',
    'meetingAddress', 'meetingSpot', 'meetupType', 'planningTimeZone', 'start', 'startDate', 'title']);

  // A member's own arrival is news to everyone but them.
  const joined = (data: typeof shown) => data.feed.filter(row => row.kind === 'member').map(row => row.title);
  assert.ok(!joined(shown).includes('Rule Viewer joined the crew'));
  assert.ok(joined(await home(admin)).includes('Rule Viewer joined the crew'));

  // An unconfirmed proposal counts only until its start.
  t.mock.timers.setTime(Date.parse('2027-01-01T23:00:00Z'));
  assert.deepEqual(await titles(), [['Next week', 'upNext'], []]);

  // Once confirmed, a meetup counts while it is under way.
  const live = await plan('Under way', '2027-01-02T01:00:00Z');
  assert.equal((await call(`/meetups/${live}/confirm`, { method: 'POST', cookie: admin, body: { proposalVersion: 1 } })).status, 204);
  await reply(live, 'yes');
  t.mock.timers.setTime(Date.parse('2027-01-02T01:30:00Z'));
  assert.deepEqual(await titles(), [['Under way', 'today'], ['Next week']]);
  t.mock.timers.setTime(Date.parse('2027-01-02T02:00:00Z'));
  assert.deepEqual(await titles(), [['Next week', 'upNext'], []]);

  // A meetup with no time comes last of all, with whether the member's free time is counted.
  assert.equal((await call(`/meetups/${next}`, { method: 'DELETE', cookie: admin })).status, 204);
  const { status, data: untimed } = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'No time yet', startDate: '2027-01-12', endDate: '2027-01-12', durationMinutes: 60,
  } });
  assert.equal(status, 201);
  const finding = async (counted: boolean) => {
    const { featured } = await home();
    assert.deepEqual([featured?.meetup.id, featured?.reason, featured?.meetup.freeTimeCounted], [untimed.id, 'findingTime', counted]);
    assert.deepEqual(featured?.meetup, (await call('/meetups', { cookie: viewer })).data.find(row => row.id === untimed.id));
  };
  await finding(false);
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: viewer, body: {
    weekly: [], windows: [{ start: '2027-01-12T18:00:00.000Z', end: '2027-01-12T20:00:00.000Z' }],
  } })).status, 204);
  await finding(true);

  // Neither side of a block sees the other's meetups.
  const block = async (cookie: string, peerId: number, ownerId: number, method: 'PUT' | 'DELETE') => {
    assert.equal((await call(`/me/blocks/${peerId}`, { method, cookie, body: { ownerId } })).status, 204);
  };
  await block(viewer, 1, 2, 'PUT');
  assert.deepEqual(await titles(), [null, []]);
  await block(viewer, 1, 2, 'DELETE');
  assert.deepEqual((await titles())[0], ['No time yet', 'findingTime']);
  await block(admin, 2, 1, 'PUT');
  assert.deepEqual(await titles(), [null, []]);
});

test('Home takes a series by its next date even when a later one already has a meetup', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T18:00:00Z') });
  const { call, admin } = await fixture(t, { operator: true });
  const viewer = required((await register(call, await invite(call, admin), 'later-viewer', 'Later Viewer')).cookie);
  const { status, data: created } = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Weekly walk', startDate: '2027-01-01', endDate: '2027-01-01', durationMinutes: 60,
    start: '2027-01-01T20:00:00.000Z', recurrence: { key: 'home-later', acknowledgeDst: true },
  } });
  assert.equal(status, 201);
  const seriesId = required((await call('/home', { cookie: viewer })).data.featured?.meetup.seriesId);
  assert.equal(typeof created.id, 'number');
  assert.equal((await call(`/meetups/series/${seriesId}/dates/2`, { method: 'POST', cookie: viewer, body: {
    start: '2027-01-15T20:00:00.000Z', proposalVersion: 1, durationMinutes: 60,
  } })).status, 200);
  t.mock.timers.setTime(Date.parse('2027-01-02T18:00:00Z'));
  const home = (await call('/home', { cookie: viewer })).data;
  assert.equal(home.featured?.meetup.id, null);
  assert.equal(home.featured?.meetup.proposedStart, '2027-01-08T20:00:00.000Z');
  assert.deepEqual(home.yourMeetups, []);
});

test('Home counts a recurring meetup once, and offers a date that has no meetup yet', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T18:00:00Z') });
  const { call, admin } = await fixture(t, { operator: true });
  const viewer = required((await register(call, await invite(call, admin), 'series-viewer', 'Series Viewer')).cookie);
  const home = async () => (await call('/home', { cookie: viewer })).data;
  const { status, data: created } = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Weekly walk', startDate: '2027-01-01', endDate: '2027-01-01', durationMinutes: 60,
    start: '2027-01-01T20:00:00.000Z', recurrence: { key: 'home-weekly', acknowledgeDst: true },
  } });
  assert.equal(status, 201);
  const first = await home();
  assert.equal(first.featured?.meetup.id, created.id);
  assert.equal(first.featured?.reason, 'replyNeeded');
  assert.deepEqual(first.yourMeetups, []);
  assert.equal((await call(`/meetups/${created.id}/confirm`, { method: 'POST', cookie: admin,
    body: { proposalVersion: 1 } })).status, 204);

  // The member missed the date under way, so the next one is a week out and has no meetup yet.
  t.mock.timers.setTime(Date.parse('2027-01-01T20:30:00Z'));
  const projected = required((await home()).featured);
  assert.equal(projected.meetup.id, null);
  assert.equal(projected.meetup.proposedStart, '2027-01-08T20:00:00.000Z');
  const seriesId = required(projected.meetup.seriesId);
  const dates = (await call(`/meetups/series/${seriesId}/dates`, { cookie: viewer })).data;
  assert.deepEqual(projected.meetup, dates[0]);
  // The series still counts once.
  assert.deepEqual((await home()).yourMeetups, []);
});

test('Home turns full announcements into plain-text excerpts and keeps the latest 30 rows within 30 days', async t => {
  const now = Date.parse('2027-01-01T18:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, admin } = await fixture(t, { operator: true });
  let cookie = admin;
  const announce = async (clientId: string, body: string) => {
    const result = await call('/chat/announcements/messages', { method: 'POST', cookie, body: { clientId, body } });
    assert.equal(result.status, 201);
    assert.equal(result.data.body, body);
    return `chat-${result.data.id}`;
  };
  const excerpts = async () => {
    const result = await call('/home', { cookie });
    assert.equal(result.status, 200);
    return result.data.feed;
  };

  const plain = 'Crew update! Snacks & coffee. See the schedule, bring a mug, and enjoy *stars*. First item. Second item. Map';
  const body = '## Crew **update**!\n\nSnacks &amp; coffee. See [the schedule][plan], bring a `mug`, and enjoy \\*stars\\*.\n\n' +
    '- First item.\n- Second item.\n\n![Map](https://example.com/map.png) <span></span>\n\n[plan]: https://example.com/schedule';
  const readable = await announce('home-readable', body);
  const long = await announce('home-long', `## **${'🌱'.repeat(160)}!**`);
  const original = await excerpts();
  assert.equal(original.find(row => row.key === readable)?.detail, plain);
  assert.equal(original.find(row => row.key === long)?.detail, `${'🌱'.repeat(160)}…`);
  assert.equal(original.find(row => row.key === readable)?.href, `/chat/announcements?message=${readable.slice('chat-'.length)}`);

  t.mock.timers.setTime(now + 30 * day + 1);
  cookie = required((await call('/auth/login', { method: 'POST', body: operatorCredentials })).cookie);
  const recent = await announce('home-recent', '**Still recent**');
  assert.deepEqual((await excerpts()).map(row => row.key), [recent]);
  const latest = [recent];
  for (let i = 0; i < 31; i++) {
    t.mock.timers.tick(1);
    latest.unshift(await announce(`home-fill-${i}`, `Announcement ${i}`));
  }
  assert.deepEqual((await excerpts()).map(row => row.key), latest.slice(0, 30));
});

test('Home lists all visible upcoming meetups alongside the personal hero', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-01T18:00:00Z') });
  const { call, admin, path } = await fixture(t);
  const viewer = required((await register(call, await invite(call, admin), 'upcoming-viewer')).cookie);
  const blocker = required((await register(call, await invite(call, admin), 'upcoming-blocker')).cookie);
  const blocked = required((await register(call, await invite(call, admin), 'upcoming-blocked')).cookie);
  const inactive = required((await register(call, await invite(call, admin), 'upcoming-inactive')).cookie);
  const meetup = async (cookie: string, title: string, date: string, start?: string) => {
    const result = await call('/meetups', { method: 'POST', cookie, body: {
      title, startDate: date, endDate: date, durationMinutes: 60, start, acknowledgeAvailability: start ? true : undefined,
    } });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result.data.id;
  };
  const today = '2027-01-01';
  const tomorrow = '2027-01-02';
  const later = '2027-01-03';
  await meetup(admin, 'Past plan', today, `${today}T19:00:00Z`);
  const declined = await meetup(admin, 'Declined plan', today, `${today}T21:00:00Z`);
  const pending = await meetup(admin, 'Pending response', today, `${today}T22:00:00Z`);
  const attending = await meetup(admin, 'Attending', today, `${today}T23:00:00Z`);
  const undated = await meetup(admin, 'Time TBD', tomorrow);
  const own = await meetup(viewer, 'My meetup', later, `${later}T20:00:00Z`);
  const noAnswer = await meetup(admin, 'No answer', later, `${later}T21:00:00Z`);
  const canceled = await meetup(admin, 'Canceled', today, `${today}T20:15:00Z`);
  await meetup(blocker, 'Organized by blocker', today, `${today}T20:15:00Z`);
  await meetup(blocked, 'Organized by blocked member', today, `${today}T20:15:00Z`);
  await meetup(inactive, 'Organized by inactive member', today, `${today}T20:15:00Z`);

  assert.equal((await call(`/meetups/${canceled}`, { method: 'DELETE', cookie: admin })).status, 204);
  assert.equal((await call('/me/blocks/2', { method: 'PUT', cookie: blocker, body: { ownerId: 3 } })).status, 204);
  assert.equal((await call('/me/blocks/4', { method: 'PUT', cookie: viewer, body: { ownerId: 2 } })).status, 204);
  const db = await openDatabase(path);
  try {
    // Keep an existing meetup row while testing the organizer visibility backstop.
    await db.run(sql => sql.query('UPDATE members SET active = 0 WHERE id = 5'));
  } finally {
    await db.onApplicationShutdown();
  }
  assert.equal((await call(`/meetups/${attending}/confirm`, { method: 'POST', cookie: admin, body: {
    proposalVersion: 1, meetingSpot: 'Library',
  } })).status, 204);
  for (const [id, answer] of [[declined, 'no'], [pending, 'maybe'], [attending, 'yes']] as const) {
    assert.equal((await call(`/meetups/${id}/rsvp`, { method: 'POST', cookie: viewer, body: { proposalVersion: 1, answer } })).status, 204);
  }
  t.mock.timers.setTime(Date.parse(`${today}T20:00:00Z`));
  const { status, data } = await call('/home', { cookie: viewer });
  assert.equal(status, 200);
  assert.deepEqual(data.upcoming.map(row => row.id), [attending, own]);
  assert.equal(data.invitation, null);
  assert.deepEqual(data.comingUp.map(row => row.id), [declined, pending, attending, undated, own, noAnswer]);
  assert.deepEqual(data.comingUp.map(row => row.confirmed), [0, 0, 1, 0, 0, 0]);
  assert.deepEqual(data.comingUp.find(row => row.id === undated), {
    id: undated, title: 'Time TBD', start: null, durationMinutes: 60, confirmed: 0, startDate: tomorrow, endDate: tomorrow,
    planningTimeZone: 'America/Los_Angeles', meetingSpot: null, meetingAddress: null, meetupType: 'inPerson', hasVideoCall: 0,
  });
  assert.ok(data.upcoming.every(row => typeof row.planningTimeZone === 'string' && row.planningTimeZone.length > 0));
  assert.deepEqual(data.awaitingReply?.map(row => row.id), [noAnswer]);

  const revisedDb = await openDatabase(path);
  try {
    // Keep the old reply row to exercise version matching. Reproposing through the API prunes old replies.
    await revisedDb.run(sql => sql.query('UPDATE meetups SET proposed_start = ?, proposal_version = 2 WHERE id = ?',
      [Date.parse(`${today}T22:30:00Z`), declined]));
  } finally {
    await revisedDb.onApplicationShutdown();
  }
  const soonest = await meetup(admin, 'Soonest', today, `${today}T20:30:00Z`);
  const next = await meetup(admin, 'Next', today, `${today}T20:30:00Z`);
  assert.deepEqual((await call('/home', { cookie: viewer })).data.awaitingReply.map(row => row.id), [soonest, next, declined]);
  assert.equal((await call(`/meetups/${declined}/rsvp`, { method: 'POST', cookie: viewer, body: {
    proposalVersion: 2, answer: 'maybe',
  } })).status, 204);
  assert.deepEqual((await call('/home', { cookie: viewer })).data.awaitingReply.map(row => row.id), [soonest, next, noAnswer]);
});

test('Home ranks eligible ideas by visible interest and limits the list to three', async t => {
  const now = Date.parse('2027-01-01T18:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, path } = await fixture(t);
  const previous = process.env.DEMO_SCENARIOS;
  process.env.DEMO_SCENARIOS = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.DEMO_SCENARIOS;
    else process.env.DEMO_SCENARIOS = previous;
  });
  const db = await openDatabase(path);
  try {
    await db.run(await databaseScenarios()[0].prepare('test'));
    await db.run(async sql => {
      const members = await sql.query<{ id: number }[]>("SELECT id FROM members WHERE username LIKE 'demo%' ORDER BY username");
      const [viewer, author, peer, blocked] = members.map(row => row.id);
      const inactive = members[19].id;
      const [meetup] = await sql.query<{ id: number }[]>('SELECT id FROM meetups ORDER BY id LIMIT 1');
      for (const [title, owner, interested, expires, closed] of [
        ['Third', author, [peer], now + day, null],
        ['Second', author, [viewer], now + day, null],
        ['First', author, [viewer, peer, blocked, inactive], now + day, null],
        ['Fourth', author, [peer], now + day, null],
        ['No visible interest', author, [blocked, inactive], now + day, null],
        ['Blocked author', blocked, [viewer, peer, author], now + day, null],
        ['Inactive author', inactive, [viewer, peer, author], now + day, null],
        ['Expired', author, [viewer, peer, author], now, null],
        ['Closed', author, [viewer, peer, author], now + day, 'closed'],
        ['Converted', author, [viewer, peer, author], now + day, 'converted'],
      ] as const) {
        const [idea] = await sql.query<{ id: number }[]>(`INSERT INTO activity_ideas
          (title, author_id, created_at, expires_at, closed_at, closed_reason, meetup_id) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        [title, owner, now - (title === 'Fourth' ? 1 : 0), expires, closed ? now : null, closed, closed === 'converted' ? meetup.id : null]);
        for (const memberId of interested) {
          await sql.query('INSERT INTO activity_idea_interests(idea_id, member_id) VALUES (?, ?)', [idea.id, memberId]);
        }
      }
    });
  } finally {
    await db.onApplicationShutdown();
  }
  const login = (username: string) => call('/auth/login', { method: 'POST', body: { username, password: 'test' } });
  const viewer = required((await login('demo01')).cookie);
  const blocker = required((await login('demo04')).cookie);
  const viewerId = (await call('/me', { cookie: viewer })).data.id;
  const blockerId = (await call('/me', { cookie: blocker })).data.id;
  assert.equal((await call(`/me/blocks/${viewerId}`, { method: 'PUT', cookie: blocker, body: { ownerId: blockerId } })).status, 204);
  const { status, data } = await call('/home', { cookie: viewer });
  assert.equal(status, 200);
  assert.deepEqual(data.ideasGainingInterest?.map(idea => [idea.title, idea.interestCount]), [
    ['First', 2], ['Second', 1], ['Third', 1],
  ]);
});

test('Anyone free requires membership and creates an active invitation', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const host = (await register(call, await invite(call, admin), 'free-host')).cookie;
  const hidden = (await register(call, await invite(call, admin), 'free-hidden')).cookie;
  const visible = (await register(call, await invite(call, admin), 'free-visible')).cookie;
  for (const [cookie, displayName] of [[host, 'Coffee Host'], [hidden, 'Private Member'], [visible, 'Visible Member']]) {
    assert.equal((await call('/me', { method: 'PATCH', cookie, body: { displayName } })).status, 200);
  }
  const outbox = await pushOutbox(path, [host, hidden, visible], ['invitation', 'rsvp', 'confirmed']);
  const post = (body: unknown, cookie = host) => call('/spontaneous', { method: 'POST', cookie, body });
  assert.equal((await call('/spontaneous')).status, 401);
  const now = Date.now();
  const body = { clientId: 'first', title: ' Coffee? ', startsAt: now + minute, location: ' Cafe ' };
  for (const invalid of [
    { title: ' ' }, { title: 'x'.repeat(121) }, { location: 42 }, { location: 'x'.repeat(201) },
    { locationAddress: 42 }, { locationAddress: 'x'.repeat(201) },
    { startsAt: now }, { startsAt: now + day + 1 }, { startsAt: 'soon' }, { clientId: 'invalid id' },
  ]) assert.equal((await post({ ...body, ...invalid })).status, 400);
  const race = await Promise.all([post(body), post({ ...body, clientId: 'other' })]);
  assert.deepEqual(race.map(result => result.status).sort(), [201, 409]);
  const created = race.find(result => result.status === 201)!;
  const winningInput = { ...body, clientId: created === race[0] ? 'first' : 'other' };
  const retry = await post(winningInput);
  assert.equal(retry.data.id, created.data.id);
  const endpoint = `/spontaneous/${created.data.id}` as const;
  assert.equal((await outbox()).filter(job => job.category === 'invitation').length, 2);
  assert.ok((await outbox()).every(job => !/Coffee Host|Coffee\?|Cafe/.test(JSON.stringify(job.payload))));
  const list = async (cookie: Session) => (await call('/spontaneous', { cookie })).data;
  assert.deepEqual((await list(admin)).map(row => [row.title, row.location]), [['Coffee?', 'Cafe']]);

  const interest = (cookie: Session, method = 'PUT') => call(`${endpoint}/interest`, { method, cookie });
  const cancel = (cookie: Session) => call(`${endpoint}/cancel`, { method: 'POST', cookie });
  const block = (method: string) => call('/me/blocks/2', { method, cookie: visible, body: { ownerId: 4 } });
  assert.equal((await interest(host)).status, 403);
  assert.equal((await cancel(visible)).status, 403);
  assert.equal((await block('PUT')).status, 204);
  assert.deepEqual(await list(visible), []);
  assert.equal((await call(endpoint, { cookie: visible })).status, 404);
  assert.equal((await interest(visible)).status, 404);
  assert.ok(!(await outbox()).some(job => job.member_id === 4));
  assert.equal((await block('DELETE')).status, 204);

  await call('/me', { method: 'PATCH', cookie: hidden, body: { showMeetupAttendance: false } });
  const duplicates = await Promise.all([interest(hidden), interest(hidden)]);
  assert.ok(duplicates.every(result => result.status === 200 && result.data.status === 'active' && result.data.interestCount === 1));
  const [privateAlert] = (await outbox()).filter(job => job.category === 'rsvp');
  assert.ok(privateAlert);
  assert.doesNotMatch(JSON.stringify(privateAlert.payload), /Private Member|free-hidden/);
  const publicView = await interest(visible);
  assert.equal(publicView.status, 200);
  assert.equal('roster' in publicView.data, false);
  const roster = async () => {
    const { data } = await call(endpoint, { cookie: host });
    assert.equal(data.status, 'active');
    return data;
  };
  assert.deepEqual(await roster(), {
    id: created.data.id, status: 'active', title: 'Coffee?', location: 'Cafe', startsAt: body.startsAt,
    locationAddress: null, meetupType: 'inPerson', expiresAt: body.startsAt,
    organizer: { id: 2, displayName: 'Coffee Host' }, isOrganizer: true, canManage: true,
    interested: false, interestCount: 2, roster: [{ id: 4, displayName: 'Visible Member' }],
  });
  assert.equal('roster' in (await call(endpoint, { cookie: admin })).data, false);
  assert.equal((await outbox()).filter(job => job.category === 'rsvp').length, 1);
  assert.equal((await block('PUT')).status, 204);
  assert.equal((await roster()).interestCount, 1);
  assert.deepEqual((await roster() as { roster?: unknown[] }).roster, []);
  assert.ok(!(await outbox()).some(job => job.category === 'rsvp'));
  assert.equal((await block('DELETE')).status, 204);
  for (let i = 0; i < 2; i++) {
    const removed = await interest(visible, 'DELETE');
    assert.equal(removed.data.status, 'active');
    if (removed.data.status === 'active') assert.equal(removed.data.interestCount, 1);
  }
  const [responded, firstCancel, secondCancel] = await Promise.all([interest(visible), cancel(admin), cancel(host)]);
  assert.ok(responded.status === 200 || responded.status === 409);
  assert.ok([firstCancel, secondCancel].every(result => result.status === 200 && result.data.status === 'canceled'));
  assert.deepEqual((await outbox()).map(job => [job.category, job.member_id]),
    (responded.status === 200 ? [3, 4] : [3]).map(memberId => ['confirmed', memberId]));
  assert.deepEqual(await list(hidden), []);
  assert.equal((await interest(hidden)).status, 409);
  assert.deepEqual((await call(endpoint, { cookie: hidden })).data, { id: created.data.id, status: 'canceled' });

  const atStart = await post({ ...body, clientId: 'expiry' });
  const sorted = await post({ ...body, clientId: 'soonest', startsAt: now + 1 }, admin);
  assert.deepEqual((await list(visible)).map(row => row.id), [sorted.data.id, atStart.data.id]);
  const expiring = `/spontaneous/${atStart.data.id}` as const;
  t.mock.timers.setTime(body.startsAt - 1);
  assert.equal((await call(expiring, { cookie: hidden })).data.status, 'active');
  t.mock.timers.setTime(body.startsAt);
  const archived = { id: atStart.data.id, status: 'expired', title: 'Coffee?', startsAt: body.startsAt, meetupType: 'inPerson' };
  assert.deepEqual((await call(expiring, { cookie: hidden })).data, archived);
  assert.deepEqual((await call('/spontaneous/history', { cookie: hidden })).data, [
    archived, { ...archived, id: sorted.data.id, startsAt: now + 1 },
  ]);
  assert.equal((await call(`${expiring}/interest`, { method: 'PUT', cookie: hidden })).status, 409);
  assert.deepEqual(await list(hidden), []);
  assert.equal((await post(winningInput)).data.id, created.data.id);

  const latest = await post({ ...body, clientId: 'lifecycle', startsAt: now + 2 * minute });
  const live = `/spontaneous/${latest.data.id}` as const;
  assert.equal((await call(`${live}/interest`, { method: 'PUT', cookie: hidden })).status, 200);
  assert.equal((await call('/admin/members/3', { method: 'PATCH', cookie: admin, body: { active: false, reason: 'other' } })).status, 200);
  assert.equal((await call(live, { cookie: hidden })).status, 401);
  const afterDeactivation = (await call(live, { cookie: host })).data;
  assert.equal(afterDeactivation.status, 'active');
  if (afterDeactivation.status === 'active') assert.equal(afterDeactivation.interestCount, 0);
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: false, reason: 'other' } })).status, 200);
  assert.equal((await call(live, { cookie: visible })).status, 404);
  assert.deepEqual((await outbox()).map(job => job.payload.tag), [`spontaneous-${sorted.data.id}`]);
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: true, reason: 'other' } })).status, 200);
  assert.equal((await call(live, { cookie: visible })).data.status, 'canceled');
  const relogin = await call('/auth/login', { method: 'POST', body: { username: 'free-host', password: peerPassword } });
  assert.equal((await call('/me', { method: 'DELETE', cookie: relogin.cookie, body: { currentPassword: peerPassword } })).status, 204);
  const db = await openDatabase(path);
  try {
    await db.run(async tx => {
      assert.deepEqual(await tx.query('SELECT id FROM spontaneous_invitations WHERE organizer_id = 2'), []);
      assert.deepEqual(await tx.query('SELECT * FROM spontaneous_interests'), []);
    });
  } finally {
    await db.onApplicationShutdown();
  }
});

test('virtual quick invites stay shareable and issue private join links through the call window', async t => {
  const now = 1_800_000_000_000;
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const host = (await register(call, await invite(call, admin), 'call-host')).cookie;
  const peer = (await register(call, await invite(call, admin), 'call-peer')).cookie;
  const outbox = await pushOutbox(path, [host, peer], ['invitation', 'confirmed', 'rsvp']);
  const previousKey = process.env.DAILY_API_KEY;
  process.env.DAILY_API_KEY = 'mocked-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = previousKey;
  });
  const realFetch = globalThis.fetch;
  const rooms = new Map<string, { name: string; privacy: string; url: string; config: Record<string, unknown> }>();
  const tokens: Record<string, unknown>[] = [];
  let failCreate = false;
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith(call.origin + '/api/')) return realFetch(url, init);
    const target = new URL(String(url));
    assert.equal(target.origin, 'https://api.daily.co');
    if (target.pathname === '/v1/rooms' && init?.method === 'POST') {
      if (failCreate) return new Response(null, { status: 503 });
      const { name, privacy, properties } = JSON.parse(String(init.body));
      const room = { name, privacy, url: `https://crew-test.daily.co/${name}`, config: properties };
      rooms.set(name, room);
      return Response.json(room);
    }
    if (target.pathname === '/v1/meeting-tokens' && init?.method === 'POST') {
      tokens.push(JSON.parse(String(init.body)).properties);
      return Response.json({ token: 'mocked.meeting.token' });
    }
    assert.equal(init?.method, 'DELETE');
    rooms.delete(target.pathname.replace('/v1/rooms/', ''));
    return new Response(null, { status: 204 });
  });

  const first = { title: 'Crew call', meetupType: 'virtual', startsAt: now + 20 * minute,
    location: null as string | null, locationAddress: null as string | null };
  const create = (clientId: string, fields = first) => call('/spontaneous', {
    method: 'POST', cookie: host, body: { ...fields, clientId },
  });
  assert.equal((await create('invalid', { ...first, meetupType: 'elsewhere' })).status, 400);
  const created = await create('call', { ...first, location: 'Do not publish', locationAddress: '10 Park Avenue' });
  assert.equal(created.status, 201);
  assert.deepEqual(await create('call').then(result => result.data), created.data);
  assert.equal(created.data.status, 'active');
  assert.equal(created.data.meetupType, 'virtual');
  assert.equal(created.data.location, null);
  assert.equal(created.data.locationAddress, null);
  const room = required([...rooms.values()][0]);
  assert.equal(rooms.size, 1);
  assert.equal(room.privacy, 'private');
  assert.deepEqual(room.config, {
    nbf: (now + 5 * minute) / 1000, exp: (now + 140 * minute) / 1000,
    enable_knocking: false, eject_at_room_exp: true,
  });
  const endpoint = `/spontaneous/${created.data.id}` as const;
  const joinCall = (cookie?: string | null) => call(`${endpoint}/join`, { method: 'POST', cookie });
  const edit = (original: object, updated: object) =>
    call(endpoint, { method: 'PATCH', cookie: host, body: { original, ...updated } });
  const list = () => call('/spontaneous', { cookie: peer });
  assert.equal((await joinCall(null)).status, 401);
  assert.equal((await joinCall(peer)).status, 409);
  t.mock.timers.setTime(now + 5 * minute);
  assert.equal((await call(`${endpoint}/join`, {
    method: 'POST', cookie: peer, headers: { 'X-Chat-Member-Id': '1' },
  })).status, 409);
  assert.equal(tokens.length, 0);
  for (const cookie of [host, peer, admin]) {
    const result = await joinCall(cookie);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.deepEqual(result.data, { url: room.url + '?t=mocked.meeting.token' });
  }
  assert.deepEqual(tokens.map(token => token.is_owner), [true, false, false]);
  assert.deepEqual(tokens[1].permissions, { canAdmin: false });
  assert.equal(tokens[1].exp, (now + 10 * minute) / 1000);
  assert.doesNotMatch(JSON.stringify((await list()).data), /daily\.co|mocked\.meeting\.token|daily_room|Do not publish/);
  t.mock.timers.setTime(first.startsAt);
  assert.equal((await list()).data[0]?.id, created.data.id);
  assert.equal((await create('overlap', { ...first, startsAt: now + 40 * minute })).status, 409);
  assert.equal((await call(`${endpoint}/interest`, { method: 'PUT', cookie: peer })).status, 200);
  assert.ok((await outbox()).some(job => job.category === 'rsvp' && job.expires_at > first.startsAt));
  assert.equal((await call('/chat/crew/messages', { method: 'POST', cookie: peer,
    body: { clientId: 'share-call', quickInviteId: created.data.id } })).status, 201);
  assert.equal((await call('/me/blocks/2', { method: 'PUT', cookie: peer, body: { ownerId: 3 } })).status, 204);
  assert.equal((await joinCall(peer)).status, 404);
  assert.deepEqual((await list()).data, []);
  assert.equal((await call('/me/blocks/2', { method: 'DELETE', cookie: peer, body: { ownerId: 3 } })).status, 204);
  const renamed = { ...first, title: 'Renamed call' };
  assert.equal((await edit(first, renamed)).status, 200);
  assert.deepEqual([...rooms.keys()], [room.name]);
  const moved = { ...renamed, startsAt: now + 30 * minute };
  assert.equal((await edit({ ...renamed, meetupType: 'inPerson' }, moved)).status, 409);
  failCreate = true;
  assert.equal((await edit(renamed, moved)).status, 503);
  assert.equal((await joinCall(peer)).status, 200);
  failCreate = false;
  assert.equal((await edit(renamed, moved)).status, 200);
  assert.equal(rooms.has(room.name), false);
  const replacement = required([...rooms.values()][0]);
  const inPerson = { ...moved, meetupType: 'inPerson', location: 'Cafe', locationAddress: '10 Park Avenue' };
  assert.equal((await edit(moved, inPerson)).status, 200);
  assert.equal(rooms.has(replacement.name), false);
  assert.equal((await joinCall(peer)).status, 409);
  const madeVirtual = await edit(inPerson, { ...inPerson, meetupType: 'virtual' });
  assert.equal(madeVirtual.status, 200);
  assert.partialDeepStrictEqual(madeVirtual.data, { meetupType: 'virtual', location: null, locationAddress: null });
  t.mock.timers.setTime(moved.startsAt + 120 * minute - 1);
  assert.equal((await joinCall(peer)).status, 200);
  assert.equal(tokens.at(-1)?.exp, (moved.startsAt + 120 * minute) / 1000);
  assert.deepEqual((await call('/spontaneous/history', { cookie: peer })).data, []);
  t.mock.timers.setTime(moved.startsAt + 120 * minute);
  assert.equal((await joinCall(peer)).status, 409);
  assert.deepEqual((await list()).data, []);
  const archived = { id: created.data.id, status: 'expired', title: 'Renamed call', startsAt: moved.startsAt, meetupType: 'virtual' };
  assert.deepEqual((await call(endpoint, { cookie: peer })).data, archived);
  assert.deepEqual((await call('/spontaneous/history', { cookie: peer })).data, [archived]);
  const next = { ...first, startsAt: Date.now() + minute };
  const later = await create('later', next);
  assert.equal(later.status, 201);
  const latestRoom = required([...rooms.values()].at(-1));
  t.mock.timers.setTime(next.startsAt + minute);
  const latest = `/spontaneous/${later.data.id}` as const;
  assert.equal((await call(`${latest}/cancel`, { method: 'POST', cookie: host })).status, 200);
  assert.equal(rooms.has(latestRoom.name), false);
  assert.equal((await call(`${latest}/join`, { method: 'POST', cookie: host })).status, 409);
  const final = await create('deactivate', { ...first, startsAt: Date.now() + minute });
  assert.equal(final.status, 201);
  const activeRoom = required([...rooms.values()].at(-1));
  t.mock.timers.tick(2 * minute);
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal(rooms.has(activeRoom.name), false);
  assert.equal((await call(`/spontaneous/${final.data.id}/join`, { method: 'POST', cookie: peer })).status, 404);
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: true } })).status, 200);
  assert.equal((await call(`/spontaneous/${final.data.id}`, { cookie: peer })).data.status, 'canceled');
});

test('quick invite locations round-trip and legacy edits preserve the address', async t => {
  const { call, admin } = await fixture(t);
  const legacy = { title: 'Coffee', startsAt: Date.now() + 30 * minute, location: null };
  const created = await call('/spontaneous', { method: 'POST', cookie: admin, body: {
    clientId: 'invite-address', ...legacy, locationAddress: '  10 Park Avenue  ',
  } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const location = { location: null, locationAddress: '10 Park Avenue' };
  assert.partialDeepStrictEqual(created.data, location);
  const endpoint = `/spontaneous/${created.data.id}` as const;
  assert.partialDeepStrictEqual((await call(endpoint, { cookie: admin })).data, location);
  assert.partialDeepStrictEqual((await call('/spontaneous', { cookie: admin })).data[0], location);

  const patch = (body: object) => call(endpoint, { method: 'PATCH', cookie: admin, body });
  const renamed = { ...legacy, title: 'Afternoon coffee' };
  const legacyEdit = await patch({ ...renamed, original: legacy });
  assert.equal(legacyEdit.status, 200);
  assert.partialDeepStrictEqual(legacyEdit.data, { ...renamed, ...location });

  const original = { ...renamed, ...location };
  const moved = { ...original, locationAddress: '12 Park Avenue' };
  assert.equal((await patch({ ...moved, original })).status, 200);
  assert.equal((await patch({ ...moved, original })).status, 200);
  assert.equal((await patch({ ...original, locationAddress: null, original })).status, 409);
  assert.equal((await patch({ ...moved, locationAddress: null, original: renamed })).status, 400);
  const cleared = await patch({ ...moved, location: 'x'.repeat(200), locationAddress: '  ', original: moved });
  assert.equal(cleared.status, 200);
  assert.partialDeepStrictEqual(cleared.data, { location: 'x'.repeat(200), locationAddress: null });
});

test('quick invite edits preserve interest, enforce current details, and cap alerts at the new start', async t => {
  const now = 1_800_000_000_000;
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const host = (await register(call, await invite(call, admin), 'edit-invite-host')).cookie;
  const interested = (await register(call, await invite(call, admin), 'edit-invite-peer')).cookie;
  const blocked = (await register(call, await invite(call, admin), 'edit-invite-blocked')).cookie;
  const outbox = await pushOutbox(path, [host, interested, blocked], ['invitation', 'confirmed', 'rsvp']);
  const original = { title: 'Original coffee', startsAt: now + 30 * minute, location: 'Original cafe' };
  const result = await call('/spontaneous', { method: 'POST', cookie: host, body: { clientId: 'edit-invite', ...original } });
  assert.equal(result.status, 201);
  const endpoint = `/spontaneous/${result.data.id}` as const;
  assert.equal((await call(`${endpoint}/interest`, { method: 'PUT', cookie: blocked })).status, 200);
  assert.equal((await call(`${endpoint}/interest`, { method: 'PUT', cookie: interested })).status, 200);
  assert.equal((await call('/me/blocks/2', { method: 'PUT', cookie: blocked, body: { ownerId: 4 } })).status, 204);
  const patch = (body: unknown, cookie = host) => call(endpoint, { method: 'PATCH', cookie, body });
  const moved = { title: 'Earlier coffee', startsAt: now + 3 * minute, location: 'Different cafe' };
  const request = { ...moved, original };
  assert.equal((await patch(request, interested)).status, 403);
  for (const invalid of [{ startsAt: now }, { startsAt: now + day + 1 }, { location: 3 }, { title: '' }, { original: null }]) {
    assert.equal((await patch({ ...request, ...invalid })).status, 400);
  }
  const noOp = await patch({ ...original, original });
  assert.equal(noOp.status, 200);
  assert.ok(!(await outbox()).some(job => job.category === 'confirmed'));
  const changed = await patch(request);
  assert.equal(changed.status, 200);
  assert.equal(changed.data.status, 'active');
  assert.deepEqual([changed.data.title, changed.data.startsAt, changed.data.location, changed.data.interestCount],
    [moved.title, moved.startsAt, moved.location, 1]);
  assert.equal((await patch(request)).status, 200);
  assert.equal((await patch({ ...request, title: 'Stale write' })).status, 409);
  const jobs = await outbox();
  assert.ok(jobs.some(job => job.category === 'rsvp'));
  assert.ok(jobs.some(job => job.category === 'invitation'));
  assert.ok(jobs.every(job => job.expires_at <= moved.startsAt));
  assert.deepEqual(jobs.filter(job => job.category === 'confirmed').map(job => [job.member_id, job.payload.title, job.payload.tag]),
    [[3, 'Quick invite updated', `spontaneous-update-${changed.data.id}`]]);
  assert.doesNotMatch(JSON.stringify(jobs), /Earlier coffee|Different cafe|Original cafe/);
  const adminEdit = { ...moved, title: 'Admin update' };
  assert.equal((await patch({ ...adminEdit, original: moved }, admin)).status, 200);
  assert.equal((await outbox()).filter(job => job.category === 'confirmed').length, 1);
  assert.equal((await call(`${endpoint}/cancel`, { method: 'POST', cookie: host })).status, 200);
  assert.deepEqual((await outbox()).map(job => [job.member_id, job.payload.title, job.payload.tag]),
    [[3, 'Quick invite canceled', `spontaneous-${changed.data.id}`]]);
  assert.equal((await patch({ ...adminEdit, original: adminEdit }, admin)).status, 409);

  const next = await call('/spontaneous', { method: 'POST', cookie: host, body: { clientId: 'expiring', ...moved } });
  assert.equal(next.status, 201);
  t.mock.timers.setTime(moved.startsAt);
  assert.equal((await call(`/spontaneous/${next.data.id}`, {
    method: 'PATCH', cookie: host, body: { ...original, original: moved },
  })).status, 409);
  const prior = { ...moved, startsAt: Date.now() + minute };
  const latest = await call('/spontaneous', { method: 'POST', cookie: host, body: { clientId: 'extend', ...prior } });
  assert.equal(latest.status, 201);
  const latestPath = `/spontaneous/${latest.data.id}` as const;
  assert.equal((await call(latestPath, {
    method: 'PATCH', cookie: host, body: { ...prior, startsAt: prior.startsAt + minute, original: prior },
  })).status, 200);
  t.mock.timers.setTime(prior.startsAt);
  const stale = await call(latestPath, { method: 'PATCH', cookie: host, body: { ...prior, title: 'Stale title', original: prior } });
  assert.equal(stale.status, 409);
  assert.match(errorMessage(stale.data), /Close and reopen the editor/);
});

async function pushOutbox(path: string, cookies: (string | undefined)[], categories: string[]) {
  const query = async <T,>(operation: (sql: EntityManager) => Promise<T>) => {
    const db = await openDatabase(path);
    try {
      return await db.run(operation);
    } finally {
      await db.onApplicationShutdown();
    }
  };
  await query(async sql => {
    for (const cookie of cookies) {
      assert.ok(cookie);
      const session = tokenHash(cookie.split('=')[1]);
      await sql.query(`
        INSERT INTO push_subscriptions(endpoint, member_id, session_hash, p256dh, auth, categories)
        SELECT ?, member_id, token_hash, 'test-key', 'test-auth', ? FROM sessions WHERE token_hash = ?
      `, [`https://push.example.test/${session}`, JSON.stringify(categories), session]);
    }
  });
  return async () => {
    const rows = await query(sql => sql.query<PushRow[]>(
      'SELECT member_id, category, payload, deliver_at, expires_at FROM push_jobs ORDER BY member_id'));
    return rows.map(row => ({ ...row, payload: JSON.parse(row.payload) as NotificationPayload }));
  };
}

test('admin reminders are validated, deduplicated, and acknowledged only by the recipient', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const peer = required((await register(call, await invite(call, admin), 'reminder-peer')).cookie);
  const { id } = (await call('/me', { cookie: peer })).data;
  const queue = (memberId: number | string, kind: unknown, cookie: Session = admin) =>
    call(`/admin/members/${memberId}/reminders`, { method: 'POST', body: { kind }, cookie });
  const read = (cookie: Session = peer) => call('/me/reminders', { cookie });
  const ack = (reminderId: number, cookie: Session = peer) =>
    call(`/me/reminders/${reminderId}`, { method: 'DELETE', cookie });

  assert.equal((await queue(id, 'schedule', null)).status, 401);
  assert.equal((await queue(id, 'schedule', peer)).status, 403);
  assert.equal((await queue('bad', 'schedule')).status, 400);
  assert.equal((await queue(id, 'invalid')).status, 400);
  assert.equal((await queue(id + 1, 'notifications')).status, 404);
  assert.equal((await read(null)).status, 401);
  assert.equal((await ack(1, null)).status, 401);
  assert.deepEqual((await read()).data, { reminder: null });

  await pushOutbox(path, [peer], ['direct']);
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: peer, body: {
    windows: [], weekly: [{ days: [1], start: '09:00', end: '10:00', exceptions: [] }],
  } })).status, 204);
  assert.equal((await call('/admin/members', { cookie: admin })).data.find(member => member.id === id)?.notificationsEnabled, true);
  const queued = await Promise.all([queue(id, 'notifications'), queue(id, 'notifications')]);
  assert.deepEqual(queued.map(result => result.status), [200, 200]);
  assert.deepEqual(queued.map(result => JSON.stringify(result.data)).sort(), ['{"queued":false}', '{"queued":true}']);
  assert.deepEqual((await queue(id, 'schedule')).data, { queued: true });
  assert.deepEqual((await read(admin)).data, { reminder: null });
  const notifications = required((await read()).data.reminder);
  assert.equal(notifications.kind, 'notifications');
  assert.equal((await ack(notifications.id, admin)).status, 204);
  assert.deepEqual((await read()).data, { reminder: notifications });
  assert.equal((await ack(notifications.id)).status, 204);
  assert.equal((await ack(notifications.id)).status, 204);

  const schedule = required((await read()).data.reminder);
  assert.equal(schedule.kind, 'schedule');
  await t.test('acknowledgment survives opening the database with a fresh app', async sub => {
    const reopened = await start(sub, path);
    assert.deepEqual((await reopened('/me/reminders', { cookie: peer })).data, { reminder: schedule });
  });
  assert.equal((await ack(schedule.id)).status, 204);
  assert.deepEqual((await read()).data, { reminder: null });
  assert.deepEqual((await queue(id, 'schedule')).data, { queued: true });
  assert.equal((await ack(schedule.id)).status, 204);
  const replacement = required((await read()).data.reminder);
  assert.equal(replacement.kind, 'schedule');
  assert.notEqual(replacement.id, schedule.id);
  assert.equal((await call(`/admin/members/${id}`, { cookie: admin, method: 'PATCH', body: { active: false } })).status, 200);
  assert.deepEqual((await queue(id, 'notifications')).data, { queued: true });
  assert.equal((await read()).status, 401);
});

test('sober date reminder migration preserves queued reminders and recipient ownership', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-sober-reminders-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'crew.sqlite');
  const legacy = await new DataSource({
    type: 'better-sqlite3', database: path, migrationsRun: true,
    migrations: Object.values(migrationTypes).filter(migration => Number(migration.name.slice(-13)) < 1760000000040),
  }).initialize();
  try {
    await legacy.query("INSERT INTO members(username, display_name, password_hash) VALUES ('legacy', 'Legacy', '')");
    await legacy.query("INSERT INTO member_reminders(id, member_id, kind) VALUES (7, 1, 'schedule'), (8, 1, 'notifications')");
    await legacy.query("DELETE FROM member_reminders WHERE kind = 'schedule'");
    await legacy.query("INSERT INTO member_reminders(id, member_id, kind) VALUES (21, 1, 'schedule')");
    await legacy.query('DELETE FROM member_reminders WHERE id = 21');
    await legacy.query("INSERT INTO member_reminders(id, member_id, kind) VALUES (7, 1, 'schedule')");
  } finally {
    await legacy.destroy();
  }
  const upgraded = await openDatabase(path);
  try {
    await upgraded.run(async db => {
      assert.deepEqual(await db.query('SELECT * FROM member_reminders ORDER BY id'), [
        { id: 7, member_id: 1, kind: 'schedule' }, { id: 8, member_id: 1, kind: 'notifications' },
      ]);
      const [added] = await db.query("INSERT INTO member_reminders(member_id, kind) VALUES (1, 'sobriety') RETURNING id");
      assert.equal(added.id, 22);
      await assert.rejects(db.query("INSERT INTO member_reminders(member_id, kind) VALUES (1, 'sobriety')"), /UNIQUE/);
      await db.query('DELETE FROM members WHERE id = 1');
      assert.deepEqual(await db.query('SELECT * FROM member_reminders'), []);
    });
  } finally {
    await upgraded.onApplicationShutdown();
  }
});

test('sober date reminders are private, deduplicated, and stop when a date is saved', async t => {
  const { call, admin } = await fixture(t, { pausePush: true });
  const peer = required((await register(call, await invite(call, admin), 'sober-reminder')).cookie);
  const { id } = (await call('/me', { cookie: peer })).data;
  const queue = (cookie: Session = admin) => call(`/admin/members/${id}/reminders`, {
    method: 'POST', body: { kind: 'sobriety' }, cookie,
  });
  assert.equal((await queue(null)).status, 401);
  assert.equal((await queue(peer)).status, 403);
  assert.equal((await queue()).status, 200);
  assert.deepEqual((await queue()).data, { queued: false });
  const reminder = required((await call('/me/reminders', { cookie: peer })).data.reminder);
  assert.equal(reminder.kind, 'sobriety');
  assert.equal((await call(`/me/reminders/${reminder.id}`, { method: 'DELETE', cookie: admin })).status, 204);
  assert.equal((await call('/me/reminders', { cookie: peer })).data.reminder?.id, reminder.id);
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer,
    body: { sobrietyDate: '2020-01-01', showSobrietyDate: false } })).status, 200);
  assert.deepEqual((await call('/me/reminders', { cookie: peer })).data, { reminder: null });
  assert.deepEqual((await queue()).data, { queued: false });
  const status = required((await call('/admin/members', { cookie: admin })).data.find(member => member.id === id));
  assert.equal(status.hasSobrietyDate, true);
  assert.equal('sobrietyDate' in status, false);
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { sobrietyDate: null } })).status, 200);
  assert.deepEqual((await call('/me/reminders', { cookie: peer })).data, { reminder: null });
  assert.deepEqual((await queue()).data, { queued: true });
});

test('chat push addresses the DM recipient, groups a crew burst, and omits message text', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const peer = (await register(call, await invite(call, admin), 'push-chat-peer')).cookie;
  const other = (await register(call, await invite(call, admin), 'push-chat-other')).cookie;
  const jobs = await pushOutbox(path, [admin, peer, other], ['direct', 'crew']);
  const send = (path: ChatPath, clientId: string) => call(path, { method: 'POST', cookie: admin, body: { clientId, body: 'Private message text' } });

  const dm = '/chat/dm/2/messages';
  const sent = await send(dm, 'test-dm');
  assert.equal(sent.status, 201);
  const directJobs = await jobs();
  assert.deepEqual(directJobs.map(row => [row.member_id, row.category, row.payload.url]), [[2, 'direct', '/chat/dm/1']]);
  const message = dm + '/' + sent.data.id;
  assert.equal((await call(`${message}/reactions/${encodeURIComponent('👍')}`, { method: 'PUT', cookie: admin })).status, 200);
  const edited = await call(message, { method: 'PATCH', cookie: admin, body: { body: 'Edited private text' } });
  assert.equal(edited.status, 200);
  assert.deepEqual((await send(dm, 'test-dm')).data, edited.data);
  const deleted = await call(message, { method: 'DELETE', cookie: admin });
  assert.equal(deleted.status, 200);
  assert.deepEqual((await send(dm, 'test-dm')).data, deleted.data);
  assert.deepEqual(await jobs(), directJobs);

  assert.equal((await send('/chat/crew/messages', 'test-crew-first')).status, 201);
  assert.equal((await send('/chat/crew/messages', 'test-crew-second')).status, 201);
  const outbox = await jobs();
  assert.deepEqual(outbox.filter(row => row.category === 'crew').map(row => [row.member_id, row.payload.url]),
    [[2, '/chat'], [3, '/chat']]);
  assert.doesNotMatch(JSON.stringify(outbox), /Private message text|Edited private text/);
});

test('daily meetup API previews, replays creation and stops the remaining dates', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-03-01T18:00:00Z') });
  const { call, admin, path: database } = await fixture(t, { pausePush: true });
  const peer = (await register(call, await invite(call, admin), 'daily-api-peer')).cookie;
  const jobs = await pushOutbox(database, [peer], ['invitation', 'proposal']);
  const draft = {
    title: 'Daily coffee', startDate: '2027-03-07', endDate: '2027-03-07', durationMinutes: 60,
    start: '2027-03-07T17:00:00.000Z',
    recurrence: { key: 'daily-test-key', frequency: 'daily', endDate: '2027-03-09', acknowledgeDst: true },
  };
  const preview = await call('/meetups/series-preview', { method: 'POST', cookie: admin, body: draft });
  assert.equal(preview.status, 200);
  const starts = ['2027-03-07T17:00:00.000Z', '2027-03-08T17:00:00.000Z', '2027-03-09T17:00:00.000Z'];
  const suggested = preview.data as { dates: { start: string }[] };
  assert.deepEqual(suggested.dates.map(date => date.start), starts);
  const create = (frequency: unknown) => call('/meetups', { method: 'POST', cookie: admin,
    body: { ...draft, recurrence: { ...draft.recurrence, frequency } } });
  assert.equal((await create(null)).status, 400);
  const created = await create('daily');
  assert.equal(created.status, 201);
  assert.deepEqual((await create('daily')).data, created.data);
  assert.equal((await create('weekly')).status, 409);
  assert.deepEqual((await jobs()).map(row => row.payload.title), ['Daily meetup invitation']);

  const seriesId = recurrenceId(created.data);
  const list = () => seriesDates(call, peer, seriesId);
  assert.deepEqual((await projectedDates(call, peer, seriesId)).map(row => [row.seriesOrdinal, row.id]),
    [[1, null], [2, null]]);
  const dates = await list();
  assert.deepEqual(dates.map(row => [row.proposedStart, row.seriesFrequency]), starts.map(start => [start, 'daily']));
  assert.deepEqual(dates.map(row => [row.seriesOrdinal, row.id, row.proposalVersion]),
    [[0, created.data.id, 1], [1, null, 1], [2, null, 1]]);
  const stored = async () => (await call('/meetups', { cookie: peer })).data.map(row => row.id);
  await list();
  assert.deepEqual(await stored(), [created.data.id], 'reading dates preserves the concrete meetup list');
  const [first, projection, cancelled] = dates;
  const duplicate = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: draft.title, startDate: '2027-03-09', endDate: '2027-03-09', durationMinutes: draft.durationMinutes,
    start: cancelled.proposedStart, acknowledgeAvailability: true,
  } });
  assert.equal(duplicate.status, 409);
  assert.equal(errorCode(duplicate.data), 'meetup-duplicate', 'duplicate detection includes unmaterialized dates');
  assert.equal((await call(seriesDatesPath(seriesId))).status, 401);
  assert.equal((await saveSeriesDate(call, undefined, seriesId, projection)).status, 401);
  assert.equal((await saveSeriesDate(call, peer, seriesId, projection, { start: cancelled.proposedStart })).status, 409);
  assert.equal((await saveSeriesDate(call, peer, seriesId, projection, { durationMinutes: 90 })).status, 409);
  assert.equal((await saveSeriesDate(call, peer, seriesId, projection, { proposalVersion: 2 })).status, 409);
  assert.deepEqual(await stored(), [first.id]);
  const [reply, shared] = await Promise.all([
    saveSeriesDate(call, peer, seriesId, projection, { answer: 'maybe' }),
    saveSeriesDate(call, admin, seriesId, projection),
  ]);
  assert.equal(reply.status, 200);
  assert.equal(shared.status, 200);
  assert.deepEqual(reply.data, shared.data);
  assert.deepEqual((await saveSeriesDate(call, peer, seriesId, projection)).data, reply.data, 'sharing preserves an existing reply');
  const { id: secondId } = reply.data;
  assert.deepEqual(await stored(), [first.id, secondId]);
  const second = (await list())[1];
  assert.equal(second.id, secondId);
  assert.equal(second.rsvp, 'maybe');
  assert.deepEqual((await jobs()).map(row => row.payload.title), ['Daily meetup invitation']);
  const firstPath = `/meetups/${required(first.id)}` as const;
  const secondPath = `/meetups/${secondId}` as const;
  const peerDetails = await call(secondPath, { cookie: peer });
  assert.equal(peerDetails.data.seriesFrequency, 'daily');
  assert.equal(peerDetails.data.series, undefined);
  assert.equal((await call(`${firstPath}/rsvp`, { method: 'POST', cookie: peer,
    body: { proposalVersion: first.proposalVersion, answer: 'yes' } })).status, 204);
  assert.deepEqual((await list()).map(row => row.rsvp), ['yes', 'maybe', null]);

  const ownerFirst = await call(firstPath, { cookie: admin });
  assert.equal(ownerFirst.data.rsvp, null);
  assert.equal(ownerFirst.data.attendees.yes.length, 1);
  const ownerReply = (path: typeof firstPath, version: number, answer: string | null) =>
    call(`${path}/rsvp`, { method: 'POST', cookie: admin, body: { proposalVersion: version, answer } });
  assert.equal((await ownerReply(firstPath, first.proposalVersion, 'yes')).status, 204);
  assert.equal((await call(firstPath, { cookie: admin })).data.rsvpTally?.canMakeIt, 2);
  assert.equal((await call(secondPath, { cookie: admin })).data.rsvp, null);
  assert.equal((await ownerReply(firstPath, first.proposalVersion, null)).status, 204);
  assert.equal((await call(firstPath, { cookie: admin })).data.rsvp, null);

  const details = await call(secondPath, { cookie: admin });
  assert.ok(details.data.series);
  assert.equal((await call(secondPath, { method: 'DELETE', cookie: admin,
    body: { scope: 'future', seriesRevision: details.data.series.revision, proposalVersion: second.proposalVersion } })).status, 204);
  assert.deepEqual((await list()).map(row => row.id), [first.id]);
  assert.equal((await saveSeriesDate(call, peer, seriesId, cancelled)).status, 409);
  assert.deepEqual(await stored(), [first.id]);
});

test('canceling the only materialized occurrence immediately promotes the next date and keeps the series invitation open', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-03-01T18:00:00Z') });
  const { call, admin, path: database } = await fixture(t, { pausePush: true });
  const peer = (await register(call, await invite(call, admin), 'series-cancel-promotion')).cookie;
  const jobs = await pushOutbox(database, [peer], ['invitation', 'proposal']);
  const created = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Daily walk', startDate: '2027-03-07', endDate: '2027-03-07', durationMinutes: 60,
    start: '2027-03-07T17:00:00.000Z', recurrence: { key: 'daily-cancel-promotion', frequency: 'daily', acknowledgeDst: true },
  } });
  assert.equal(created.status, 201);
  const path = `/meetups/${created.data.id}` as const;
  const { series, proposalVersion } = (await call(path, { cookie: admin })).data;
  assert.equal((await call(path, { method: 'DELETE', cookie: admin,
    body: { scope: 'one', seriesRevision: required(series).revision, proposalVersion } })).status, 204);
  const { data: rows } = await call(`/meetups?series=${recurrenceId(created.data)}`, { cookie: peer });
  assert.deepEqual(rows.map(row => row.proposedStart), ['2027-03-08T17:00:00.000Z']);
  assert.deepEqual((await jobs()).map(row => row.payload.title), ['Daily meetups updated']);
});

test('future rescheduling detects projected-only collisions across an organizer’s series', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-03-01T18:00:00Z') });
  const { call, admin } = await fixture(t, { pausePush: true });
  const create = (title: string, date: string, clock: string) => call('/meetups', { method: 'POST', cookie: admin, body: {
    title, startDate: date, endDate: date, durationMinutes: 60, start: `${date}T${clock}:00.000Z`,
    recurrence: { key: title, frequency: 'daily', acknowledgeDst: true },
  } });
  const first = await create('Evening run', '2027-03-07', '18:00');
  const second = await create('Morning walk', '2027-03-08', '17:00');
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  const path = `/meetups/${first.data.id}` as const;
  const detail = (await call(path, { cookie: admin })).data;
  const propose = (date: string, clock = '17:00') => call(`${path}/proposal`, { method: 'POST', cookie: admin, body: {
    scope: 'future', seriesRevision: required(detail.series).revision, proposalVersion: detail.proposalVersion,
    startDate: date, endDate: date, start: `${date}T${clock}:00.000Z`, acknowledgeDst: true,
  } });
  assert.equal((await propose('2027-03-09')).status, 409, 'the selected saved occurrence would collide with a projected date');
  assert.equal((await propose('2027-03-07')).status, 409, 'the proposed suffix would collide even though the selected time is free');
  assert.equal((await create('Summer hike', '2027-06-07', '19:00')).status, 201);
  assert.equal((await propose('2027-06-06', '19:00')).status, 409, 'validate the suffix from its proposed new start');
});

test('the organizer can change a one-time meetup default Yes before it starts', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-03-01T18:00:00Z') });
  const { call, admin } = await fixture(t, { pausePush: true });
  const created = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Once', startDate: '2027-03-07', endDate: '2027-03-07', durationMinutes: 60,
    start: '2027-03-07T17:00:00.000Z', acknowledgeAvailability: true,
  } });
  assert.equal(created.status, 201);
  const path = `/meetups/${created.data.id}` as const;
  const detail = async () => (await call(path, { cookie: admin })).data;
  const initial = await detail();
  assert.equal(initial.rsvp, 'yes');
  assert.equal(initial.rsvpTally?.canMakeIt, 1);
  const reply = (answer: string | null, version = initial.proposalVersion) => call(`${path}/rsvp`, {
    method: 'POST', cookie: admin, body: { proposalVersion: version, answer },
  });
  assert.equal((await reply('no', initial.proposalVersion + 1)).status, 409);
  assert.equal((await reply('no')).status, 204);
  const declined = await detail();
  assert.equal(declined.rsvp, 'no');
  assert.equal(declined.attendees.yes.length, 0);
  assert.equal(declined.attendees.no.length, 1);
  assert.equal(declined.rsvpTally?.canMakeIt, 0);
  assert.equal(declined.rsvpTally?.cantMakeIt, 1);
  assert.equal((await call(`${path}/confirm`, { method: 'POST', cookie: admin, body: {
    proposalVersion: initial.proposalVersion,
  } })).status, 204);
  assert.equal((await reply('maybe')).status, 204);
  assert.equal((await detail()).rsvpTally?.maybe, 1);
  assert.equal((await reply(null)).status, 204);
  assert.equal((await detail()).rsvp, 'yes');
});

test('future edits and cancellations preserve earlier unmaterialized dates in a sparse series', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-03-01T18:00:00Z') });
  const { call, admin } = await fixture(t, { pausePush: true });
  const created = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Morning coffee', startDate: '2027-03-07', endDate: '2027-03-07', durationMinutes: 60,
    start: '2027-03-07T17:00:00Z', acknowledgeAvailability: true,
    recurrence: { key: 'sparse-series', frequency: 'daily', endDate: '2027-03-13', acknowledgeDst: true },
  } });
  assert.equal(created.status, 201);
  const seriesId = recurrenceId(created.data);
  const [third, fifth] = await materializedDates(call, admin, seriesId, [2, 4]);
  const list = () => seriesDates(call, admin, seriesId);
  const stored = async () => (await call('/meetups', { cookie: admin })).data.map(row => row.id);
  const oldLast = (await list())[6];
  const change = async (id: number, method: string, body: object, suffix = '', status = 204) => {
    const path = `/meetups/${id}` as const;
    const detail = (await call(path, { cookie: admin })).data;
    const result = await call(path + suffix, { method, cookie: admin, body: {
      proposalVersion: detail.proposalVersion, seriesRevision: required(detail.series).revision, ...body,
    } });
    assert.equal(result.status, status, JSON.stringify(result.data));
  };
  await change(third.id, 'PATCH', { scope: 'future', title: 'Morning tea' });
  assert.deepEqual((await list()).map(row => row.title), [
    'Morning coffee', 'Morning coffee', 'Morning tea', 'Morning tea', 'Morning tea', 'Morning tea', 'Morning tea',
  ]);

  await change(fifth.id, 'POST', {
    scope: 'future', startDate: '2027-03-10', endDate: '2027-03-10', start: '2027-03-10T17:00:00Z',
    durationMinutes: 60, acknowledgeAvailability: true, acknowledgeDst: true,
  }, '/proposal', 409);
  await change(fifth.id, 'POST', {
    scope: 'future', startDate: '2027-03-11', endDate: '2027-03-11', start: '2027-03-11T18:00:00Z',
    durationMinutes: 90, acknowledgeAvailability: true, acknowledgeDst: true,
  }, '/proposal');
  const changed = await list();
  assert.deepEqual(changed.map(row => row.proposedStart), [
    '2027-03-07T17:00:00.000Z', '2027-03-08T17:00:00.000Z', '2027-03-09T17:00:00.000Z', '2027-03-10T17:00:00.000Z',
    '2027-03-11T18:00:00.000Z', '2027-03-12T18:00:00.000Z', '2027-03-13T18:00:00.000Z',
  ]);
  assert.deepEqual(changed.map(row => row.durationMinutes), [60, 60, 60, 60, 90, 90, 90]);
  assert.equal((await saveSeriesDate(call, admin, seriesId, oldLast)).status, 409);
  assert.deepEqual(await stored(), [created.data.id, third.id, fifth.id]);
  const [last] = await materializedDates(call, admin, seriesId, [6]);
  assert.equal((await call(`/meetups/${last.id}`, { cookie: admin })).data.title, 'Morning tea');

  await change(third.id, 'DELETE', { scope: 'one' });
  await change(fifth.id, 'DELETE', { scope: 'future' });
  assert.deepEqual((await list()).map(row => [row.seriesOrdinal, row.id, row.title]),
    [[0, created.data.id, 'Morning coffee'], [1, null, 'Morning coffee'], [3, null, 'Morning tea']]);
  assert.equal((await saveSeriesDate(call, admin, seriesId, changed[5])).status, 409);
  const [, fourth] = await materializedDates(call, admin, seriesId, [1, 3]);
  assert.equal((await call(`/meetups/${fourth.id}`, { cookie: admin })).data.title, 'Morning tea');
});

test('weekly API replays creation, preserves exceptions and replies, and stops the suffix', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-03-01T18:00:00Z') });
  const { call, admin, path: database } = await fixture(t, { pausePush: true });
  const peer = (await register(call, await invite(call, admin), 'weekly-api-peer')).cookie;
  const jobs = await pushOutbox(database, [peer], ['invitation', 'proposal', 'confirmed', 'reminder']);
  const draft = {
    title: 'Weekly coffee', startDate: '2027-03-07', endDate: '2027-03-07', durationMinutes: 60,
    start: '2027-03-07T17:00:00.000Z', acknowledgeAvailability: true,
    recurrence: { key: 'weekly-test-key', endDate: null, acknowledgeDst: true },
  };
  const create = (body: unknown) => call('/meetups', { method: 'POST', cookie: admin, body });
  const created = await create(draft);
  assert.equal(created.status, 201);
  const seriesId = recurrenceId(created.data);
  const list = () => seriesDates(call, admin, seriesId);
  assert.equal((await list()).length, 8);
  assert.equal((await call('/me', { method: 'PATCH', cookie: admin, body: { homeTimeZone: 'Asia/Kathmandu' } })).status, 200);
  assert.ok((await list()).every(row => row.planningTimeZone === legacyTimeZone));
  assert.deepEqual((await create(draft)).data, created.data);
  assert.deepEqual((await create({ ...draft, recurrence: { ...draft.recurrence, frequency: 'weekly' } })).data, created.data);
  assert.equal((await create({ ...draft, title: 'Changed' })).status, 409);
  assert.equal((await create({ ...draft, recurrence: { ...draft.recurrence, key: 'independent-key' } })).status, 409);
  assert.equal((await jobs()).length, 1);
  assert.match((await jobs())[0].payload.tag, /^meetup-series-/);
  assert.equal((await jobs())[0].payload.url, '/meetups', 'installed web and Android clients accept the notification route');

  const [first, second, third] = await materializedDates(call, admin, seriesId, [0, 1, 2]);
  const meetupPath = (row: typeof first) => `/meetups/${row.id}` as const;
  const details = async (row: typeof first) => (await call(meetupPath(row), { cookie: admin })).data as
    typeof first & { series: { revision: number } };
  const scoped = async (row: typeof first, body: object, method = 'PATCH', cookie: Session = admin) => {
    const detail = await details(row);
    return call(meetupPath(row), { method, cookie, body: {
      seriesRevision: detail.series.revision, proposalVersion: detail.proposalVersion, ...body,
    } });
  };
  assert.equal((await scoped(second, { scope: 'future', title: 'Denied' }, 'PATCH', peer)).status, 403);
  const stale = await details(second);
  assert.equal((await call(`${meetupPath(second)}/rsvp`, { method: 'POST', cookie: peer,
    body: { proposalVersion: second.proposalVersion, answer: 'yes' } })).status, 204);
  assert.equal((await call(meetupPath(second), { method: 'PATCH', cookie: admin, body: {
    scope: 'future', title: 'Stale', seriesRevision: stale.series.revision, proposalVersion: stale.proposalVersion,
  } })).status, 409);
  const setPhotos = (row: typeof first, cookie: Session) =>
    call(meetupPath(row), { method: 'PATCH', cookie, body: { photosOpen: true } });
  const photos = (row: typeof first) => call(`${meetupPath(row)}/photos`, { cookie: peer });
  assert.equal((await setPhotos(second, peer)).status, 403);
  assert.equal((await scoped(second, { scope: 'future', photosOpen: true })).status, 400);
  assert.deepEqual((await photos(second)).data, { photosOpen: false, ownCount: 0, items: [] });
  assert.equal((await setPhotos(second, admin)).status, 409);
  // Give these two occurrences started galleries, then restore their proposed slots for the series edit.
  await setPhotoFixtureStart(database, second.id);
  await setPhotoFixtureStart(database, third.id);
  assert.equal((await setPhotos(second, admin)).status, 204);
  assert.equal((await scoped(third, { scope: 'one', photosOpen: true, description: 'Keep this exception' })).status, 204);
  const photo = (await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toBuffer()).toString('base64');
  const upload = async (row: typeof first, cookie: Session) => {
    const response = await call(`${meetupPath(row)}/photos`, { method: 'POST', cookie, body: { photo, clientId: 'weekly-photo', consent: true } });
    assert.equal(response.status, 201);
    return `${meetupPath(row)}/photos/${(response.data as { id: number }).id}` as const;
  };
  const secondPhoto = await upload(second, peer);
  const thirdPhoto = await upload(third, admin);
  const evidence = await call(`${thirdPhoto}/report`, { method: 'POST', cookie: peer, body: {} });
  assert.equal(evidence.status, 201);
  assert.equal((await call(`${secondPhoto}/image`, { cookie: peer })).status, 200);
  assert.equal((await call(`${thirdPhoto}/image`, { cookie: peer })).status, 200);
  await setPhotoFixtureStart(database, second.id, null);
  await setPhotoFixtureStart(database, third.id, null);
  assert.equal((await scoped(second, { scope: 'future', title: 'Weekly tea' })).status, 204);
  assert.deepEqual((await photos(first)).data, { photosOpen: false, ownCount: 0, items: [] });
  assert.equal((await call(`${secondPhoto}/image`, { cookie: peer })).status, 404);
  assert.equal((await call(`${thirdPhoto}/image`, { cookie: peer })).status, 404);
  assert.equal((await call(`${meetupPath(first)}/photos/${secondPhoto.split('/').at(-1)}/image`, { cookie: peer })).status, 404);
  assert.equal((await call(meetupPath(third), { cookie: admin })).data.description, 'Keep this exception');
  assert.equal((await call(meetupPath(second), { cookie: peer })).data.rsvp, 'yes');
  assert.equal((await call(meetupPath(third), { cookie: peer })).data.rsvp, null);
  assert.equal((await list())[0].title, 'Weekly coffee');
  assert.ok((await list()).slice(1).every(row => row.title === 'Weekly tea'));
  assert.equal((await jobs()).filter(row => row.payload.tag.startsWith('meetup-series-')).length, 1);
  assert.equal((await scoped(second, {}, 'DELETE')).status, 204);
  assert.deepEqual((await list()).map(row => row.seriesOrdinal), [0, 2, 3, 4, 5, 6, 7]);
  assert.equal((await saveSeriesDate(call, peer, seriesId, second)).status, 409);
  assert.equal((await scoped(third, { scope: 'future' }, 'DELETE')).status, 204);
  assert.equal((await call(`${secondPhoto}/image`, { cookie: peer })).status, 404);
  assert.equal((await call(`${thirdPhoto}/image`, { cookie: peer })).status, 404);
  assert.equal((await call(`/admin/reports/${(evidence.data as { id: number }).id}/photo`, { cookie: admin })).status, 200);
  assert.deepEqual((await list()).map(row => row.id), [first.id]);
  assert.deepEqual((await create(draft)).data, created.data);
  await call.close();
  t.mock.timers.setTime(Date.parse('2027-06-01T18:00:00Z'));
  const restarted = await start(t, database, undefined, undefined, true);
  try {
    const login = await restarted('/auth/login', { method: 'POST', body: adminCredentials });
    assert.deepEqual((await restarted('/meetups', { cookie: login.cookie })).data.map(row => row.id), [first.id]);
  } finally {
    await restarted.close();
  }
});

test('weekly reschedule protects ungenerated slots, preserves date-specific replies, and rolls forward under the new rule', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-03-01T18:00:00Z') });
  const { call, admin, path: database } = await fixture(t, { pausePush: true });
  const peer = (await register(call, await invite(call, admin), 'weekly-reschedule-peer')).cookie;
  const fallback = (await register(call, await invite(call, admin), 'weekly-confirmed-device')).cookie;
  const inviteOnly = (await register(call, await invite(call, admin), 'weekly-invite-device')).cookie;
  const jobs = await pushOutbox(database, [peer], ['invitation', 'proposal', 'confirmed', 'reminder']);
  await pushOutbox(database, [fallback], ['confirmed']);
  await pushOutbox(database, [inviteOnly], ['invitation']);
  const create = (body: unknown) => call('/meetups', { method: 'POST', cookie: admin, body });
  const draft = {
    title: 'Repeating run', startDate: '2027-03-07', endDate: '2027-03-07', durationMinutes: 60,
    meetingAddress: '  10 Park Avenue  ',
    start: '2027-03-07T17:00:00Z', acknowledgeAvailability: true,
    recurrence: { key: 'weekly-reschedule-key', endDate: null, acknowledgeDst: true },
  };
  assert.equal((await create({ ...draft, recurrence: { ...draft.recurrence, acknowledgeDst: false } })).status, 400);
  const created = await create(draft);
  assert.equal(created.status, 201);
  const seriesId = recurrenceId(created.data);
  const [first, second, third, fourth] = await materializedDates(call, admin, seriesId, [0, 1, 2, 3]);
  assert.equal(first.meetingAddress, '10 Park Avenue');
  assert.equal(second.meetingAddress, '10 Park Avenue');
  assert.equal((await create({ ...draft, meetingAddress: '12 Park Avenue' })).status, 409);
  const path = (row: typeof first) => `/meetups/${row.id}` as const;
  const detail = async (row: typeof first, cookie: Session = admin) => (await call(path(row), { cookie })).data;
  const revision = async (row: typeof first) => {
    const response = await detail(row);
    return { proposalVersion: response.proposalVersion, seriesRevision: required(response.series).revision };
  };
  const propose = async (row: typeof first, body: object, cookie: Session = admin) => call(`${path(row)}/proposal`, {
    method: 'POST', cookie, body: { ...await revision(row), ...body },
  });
  const summary = async () => (await jobs()).filter(job => job.payload.tag.startsWith('meetup-series-'));
  assert.deepEqual((await summary()).map(job => [job.member_id, job.category]), [[2, 'proposal'], [4, 'invitation']]);
  assert.equal((await propose(first, {
    startDate: '2027-05-02', endDate: '2027-05-02', start: '2027-05-02T16:00:00Z', acknowledgeAvailability: true,
  })).status, 409, 'an individual date cannot move onto an ungenerated slot in the same series');
  assert.equal((await propose(second, {
    startDate: '2027-03-15', endDate: '2027-03-15', start: '2027-03-15T17:00:00Z', acknowledgeAvailability: true,
  })).status, 204);
  assert.equal((await detail(third)).proposedStart, '2027-03-21T16:00:00.000Z');
  assert.equal((await call(path(fourth), { method: 'DELETE', cookie: admin, body: await revision(fourth) })).status, 204);
  const votes = (row: typeof first, answer: string) => call(`${path(row)}/rsvp`, {
    method: 'POST', cookie: peer, body: { proposalVersion: (row === second ? 2 : 1), answer },
  });
  const confirm = async (row: typeof first, cookie: Session = admin) => call(`${path(row)}/confirm`, {
    method: 'POST', cookie, body: await revision(row),
  });
  assert.equal((await votes(second, 'yes')).status, 204);
  assert.equal((await votes(third, 'yes')).status, 204);
  assert.equal((await confirm(second, peer)).status, 403);
  assert.equal((await confirm(first)).status, 204);
  assert.equal((await confirm(second)).status, 204);
  assert.equal((await detail(third)).confirmedStart, null);
  assert.equal((await call(path(third), { method: 'PATCH', cookie: admin, body: { photosOpen: false } })).status, 204);
  const window = { start: '2027-03-15T16:00:00Z', end: '2027-03-15T20:00:00Z' };
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: peer, body: { weekly: [], windows: [window] } })).status, 204);
  const change = { scope: 'future', startDate: '2027-03-15', endDate: '2027-03-15', start: '2027-03-15T18:00:00Z',
    durationMinutes: 90, acknowledgeDst: true };
  assert.equal((await propose(second, change, peer)).status, 403);
  assert.equal((await detail(second)).confirmedStart, '2027-03-15T17:00:00.000Z');
  const preview = await call(`${path(second)}/series-preview`, { method: 'POST', cookie: admin,
    body: { operation: 'reschedule', ...await revision(second), ...change } });
  assert.equal(preview.status, 200);
  assert.equal((await propose(second, change)).status, 204);
  assert.equal((await detail(first)).confirmedStart, '2027-03-07T17:00:00.000Z');
  assert.equal((await detail(second)).confirmedStart, null);
  assert.equal((await detail(second)).photosOpen, true);
  assert.equal((await detail(third)).photosOpen, false);
  assert.equal((await detail(second, peer)).rsvp, 'yes');
  assert.equal((await detail(third, peer)).rsvp, null);
  assert.equal((await detail(third)).proposedStart, '2027-03-22T18:00:00.000Z');
  assert.equal((await call(path(fourth), { cookie: admin })).status, 404);
  assert.deepEqual((await summary()).map(job => [job.member_id, job.category]), [[2, 'proposal'], [3, 'confirmed'], [4, 'invitation']]);
  assert.ok((await summary()).every(job => /current dates/.test(job.payload.body)));
  assert.deepEqual((await jobs()).filter(job => job.category === 'reminder'), []);
  const beforeNoop = await revision(second);
  assert.equal((await call(path(second), { method: 'PATCH', cookie: admin, body: { ...beforeNoop, scope: 'future' } })).status, 204);
  assert.deepEqual(await revision(second), beforeNoop);
  assert.equal((await call(path(second), { method: 'PATCH', cookie: admin,
    body: { ...beforeNoop, scope: 'future', title: 'Later run', meetingAddress: '12 Park Avenue', seriesEndDate: '2027-05-10' } })).status, 204);
  assert.equal((await detail(first)).meetingAddress, '10 Park Avenue');
  assert.equal((await detail(second)).meetingAddress, '12 Park Avenue');
  await call.close();
  t.mock.timers.setTime(Date.parse('2027-04-02T18:00:00Z'));
  const restarted = await start(t, database, undefined, undefined, true);
  try {
    const login = await restarted('/auth/login', { method: 'POST', body: adminCredentials });
    assert.equal((await restarted(path(third), { cookie: login.cookie })).data.photosOpen, false);
    const rows = (await restarted('/meetups', { cookie: login.cookie })).data;
    assert.deepEqual(rows.map(row => row.proposedStart).filter(start => start && Date.parse(start) > Date.now()),
      ['2027-04-05T18:00:00.000Z'], 'startup rolls over to the nearest outstanding date');
    const projected = await projectedDates(restarted, login.cookie, seriesId);
    const mayDates = projected.filter(row => required(row.proposedStart).startsWith('2027-05-'));
    assert.deepEqual(mayDates.map(row => [row.proposedStart, row.title, row.durationMinutes]), [
      ['2027-05-03T18:00:00.000Z', 'Later run', 90], ['2027-05-10T18:00:00.000Z', 'Later run', 90],
    ]);
    const newRows = await materializedDates(restarted, login.cookie, seriesId, mayDates.map(row => row.seriesOrdinal));
    for (const row of newRows) {
      assert.equal(row.meetingAddress, '12 Park Avenue');
      assert.equal((await restarted(path(row), { cookie: login.cookie })).data.photosOpen, true);
      assert.deepEqual((await restarted(`${path(row)}/photos`, { cookie: login.cookie })).data,
        { photosOpen: false, ownCount: 0, items: [] });
    }
    assert.equal((await summary()).length, 0, 'rollover and advance materialization send no mass notifications');
  } finally {
    await restarted.close();
  }
});

test('weekly end extension rejects a collision with an individually moved earlier occurrence', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-03-01T18:00:00Z') });
  const { call, admin, path: database } = await fixture(t, { pausePush: true });
  const created = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Finite weekly coffee', startDate: '2027-03-07', endDate: '2027-03-07', durationMinutes: 60,
    start: '2027-03-07T17:00:00Z', acknowledgeAvailability: true,
    recurrence: { key: 'end-extension', endDate: '2027-03-21', acknowledgeDst: true },
  } });
  assert.equal(created.status, 201);
  const seriesId = recurrenceId(created.data);
  const [first, second] = await materializedDates(call, admin, seriesId, [0, 1]);
  const revision = async (meetupId: number) => {
    const detail = (await call(`/meetups/${meetupId}`, { cookie: admin })).data;
    return { proposalVersion: detail.proposalVersion, seriesRevision: required(detail.series).revision };
  };
  assert.equal((await call(`/meetups/${first.id}/proposal`, { method: 'POST', cookie: admin, body: {
    ...await revision(first.id), startDate: '2027-03-28', endDate: '2027-03-28',
    start: '2027-03-28T16:00:00Z', acknowledgeAvailability: true,
  } })).status, 204);
  const extend = async () => call(`/meetups/${second.id}`, { method: 'PATCH', cookie: admin,
    body: { ...await revision(second.id), scope: 'future', seriesEndDate: null } });
  assert.equal((await extend()).status, 409, 'extension cannot create a duplicate outside the edited suffix');
  assert.equal((await call(`/meetups/${first.id}/proposal`, { method: 'POST', cookie: admin, body: {
    ...await revision(first.id), startDate: '2027-03-28', endDate: '2027-03-28',
    start: '2027-03-28T17:00:00Z', acknowledgeAvailability: true,
  } })).status, 204);
  assert.equal((await extend()).status, 204);
  await call.close();
  const restarted = await start(t, database, undefined, undefined, true);
  try {
    const login = await restarted('/auth/login', { method: 'POST', body: adminCredentials });
    const rows = await seriesDates(restarted, login.cookie, seriesId);
    assert.equal(rows.length, 8);
    assert.equal(new Set(rows.map(row => row.proposedStart)).size, rows.length);
  } finally {
    await restarted.close();
  }
});

test('weekly confirmed detail updates use proposal fallback and one summary per device', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-03-01T18:00:00Z') });
  const { call, admin, path: database } = await fixture(t, { pausePush: true });
  const proposal = (await register(call, await invite(call, admin), 'detail-proposal')).cookie;
  const confirmed = (await register(call, await invite(call, admin), 'detail-confirmed')).cookie;
  const both = (await register(call, await invite(call, admin), 'detail-both')).cookie;
  const jobs = await pushOutbox(database, [proposal], ['proposal']);
  await pushOutbox(database, [confirmed], ['confirmed']);
  await pushOutbox(database, [both], ['proposal', 'confirmed']);
  const created = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Weekly location', startDate: '2027-03-07', endDate: '2027-03-07', durationMinutes: 60,
    start: '2027-03-07T17:00:00Z', acknowledgeAvailability: true,
    recurrence: { key: 'detail-fallback', endDate: '2027-03-14', acknowledgeDst: true },
  } });
  assert.equal(created.status, 201);
  const rows = await materializedDates(call, admin, recurrenceId(created.data), [0, 1]);
  for (const row of rows) assert.equal((await call(`/meetups/${row.id}/confirm`, {
    method: 'POST', cookie: admin, body: { proposalVersion: row.proposalVersion },
  })).status, 204);
  const db = await openDatabase(database);
  try { await db.run(sql => sql.query('DELETE FROM push_jobs')); }
  finally { await db.onApplicationShutdown(); }
  const detail = (await call(`/meetups/${rows[0].id}`, { cookie: admin })).data;
  assert.equal((await call(`/meetups/${rows[0].id}`, { method: 'PATCH', cookie: admin, body: {
    scope: 'future', seriesRevision: required(detail.series).revision, proposalVersion: detail.proposalVersion,
    meetingSpot: 'New cafe',
  } })).status, 204);
  assert.deepEqual((await jobs()).map(row => [row.member_id, row.category]),
    [[2, 'proposal'], [3, 'confirmed'], [4, 'confirmed']]);
});

test('organizers can confirm a proposal after it starts and before its scheduled end', async t => {
  const start = '2027-03-07T17:00:00.000Z';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-01T18:00:00Z') });
  const { call, admin, path: database } = await fixture(t, { pausePush: true });
  const { cookie: peer } = await register(call, await invite(call, admin), 'late-confirmation-peer');
  const jobs = await pushOutbox(database, [peer], ['confirmed', 'reminder']);
  const previousKey = process.env.DAILY_API_KEY;
  process.env.DAILY_API_KEY = 'late-confirmation-test';
  t.after(() => {
    if (previousKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = previousKey;
  });
  const fetchApi = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith(call.origin + '/api/')) return fetchApi(url, init);
    const target = new URL(String(url));
    assert.equal(target.origin, 'https://api.daily.co');
    assert.equal(init?.method, 'POST');
    if (target.pathname === '/v1/rooms') {
      const { name, privacy, properties } = JSON.parse(String(init?.body));
      assert.equal(privacy, 'private');
      assert.equal(properties.nbf, Date.parse('2027-03-07T16:45:00Z') / 1000);
      assert.equal(properties.exp, Date.parse('2027-03-07T19:00:00Z') / 1000);
      return Response.json({ name, privacy, url: `https://crew-test.daily.co/${name}`, config: properties });
    }
    assert.equal(target.pathname, '/v1/meeting-tokens');
    assert.equal(JSON.parse(String(init?.body)).properties.is_owner, true);
    return Response.json({ token: 'mocked.late.token' });
  });
  const create = (fields: object) => call('/meetups', { method: 'POST', cookie: admin, body: {
    start, startDate: '2027-03-07', endDate: '2027-03-07', durationMinutes: 60, acknowledgeAvailability: true, ...fields,
  } });
  const virtual = await create({ title: 'Weekly call', meetupType: 'virtual',
    recurrence: { key: 'late-confirmation', endDate: '2027-03-14', acknowledgeDst: true } });
  const physical = await create({ title: 'Coffee', meetingSpot: 'Library lobby' });
  const expiring = await create({ title: 'Quick coffee', durationMinutes: 30 });
  for (const result of [virtual, physical, expiring]) assert.equal(result.status, 201, JSON.stringify(result.data));
  const virtualPath = `/meetups/${virtual.data.id}` as const;
  const confirm = (id: number) => call(`/meetups/${id}/confirm`, {
    method: 'POST', cookie: admin, body: { proposalVersion: 1 },
  });
  const reply = (answer: 'yes' | 'no') => call(`${virtualPath}/rsvp`, {
    method: 'POST', cookie: peer, body: { proposalVersion: 1, answer },
  });
  assert.equal((await reply('yes')).status, 204);
  t.mock.timers.setTime(Date.parse('2027-03-07T17:30:00Z'));
  assert.equal((await confirm(expiring.data.id)).status, 400, 'confirmation closes at the scheduled end');
  assert.equal((await confirm(virtual.data.id)).status, 204);
  const joined = await call(`${virtualPath}/join`, { method: 'POST', cookie: admin });
  assert.equal(joined.status, 200);
  assert.match(joined.data.url, /^https:\/\/crew-test\.daily\.co\/.+\?t=mocked\.late\.token$/);
  assert.equal((await reply('no')).status, 409);
  assert.equal((await confirm(physical.data.id)).status, 204);
  const confirmed = (await call(virtualPath, { cookie: peer })).data;
  assert.deepEqual([confirmed.confirmedStart, confirmed.rsvp, confirmed.hasVideoCall], [start, 'yes', true]);
  assert.deepEqual((await jobs()).map(job => job.category), ['confirmed', 'confirmed']);
});

test('weekly virtual confirmation stays individual and scoped admin removal audits and cleans the room', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-03-01T18:00:00Z') });
  const { call, admin, path: database } = await fixture(t, { pausePush: true });
  const host = (await register(call, await invite(call, admin), 'weekly-virtual-host')).cookie;
  const hostId = (await call('/me', { cookie: host })).data.id;
  const previousKey = process.env.DAILY_API_KEY;
  process.env.DAILY_API_KEY = 'mocked-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = previousKey;
  });
  const fetchApi = globalThis.fetch;
  const rooms = new Map<string, unknown>();
  const deleted: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith(call.origin + '/api/')) return fetchApi(url, init);
    const target = new URL(String(url));
    assert.equal(target.origin, 'https://api.daily.co');
    if (target.pathname === '/v1/rooms' && init?.method === 'POST') {
      const { name, privacy, properties } = JSON.parse(String(init.body));
      const room = { name, privacy, url: `https://crew-test.daily.co/${name}`, config: properties };
      rooms.set(name, room);
      return Response.json(room);
    }
    assert.equal(init?.method, 'DELETE');
    const name = target.pathname.slice('/v1/rooms/'.length);
    if (!rooms.delete(name)) return new Response(null, { status: 404 });
    deleted.push(name);
    return new Response(null, { status: 200 });
  });
  const created = await call('/meetups', { method: 'POST', cookie: host, body: {
    title: 'Weekly video', meetupType: 'virtual', startDate: '2027-03-07', endDate: '2027-03-07',
    start: '2027-03-07T17:00:00Z', durationMinutes: 60, acknowledgeAvailability: true,
    recurrence: { key: 'weekly-video-key', endDate: '2027-03-21', acknowledgeDst: true },
  } });
  assert.equal(created.status, 201);
  assert.equal(rooms.size, 0);
  const seriesId = recurrenceId(created.data);
  const [first, second] = await materializedDates(call, host, seriesId, [0, 1]);
  for (const row of [first, second]) {
    const result = await call(`/meetups/${row.id}/confirm`, { method: 'POST', cookie: host, body: { proposalVersion: row.proposalVersion } });
    assert.equal(result.status, 204);
  }
  const [firstRoom, secondRoom] = rooms.keys();
  const [third] = await projectedDates(call, host, seriesId);
  assert.equal(third.confirmedStart, null);
  assert.equal(third.meetupType, 'virtual');
  assert.doesNotMatch(JSON.stringify(third), /daily\.co|daily_room|mocked-key/);
  const endpoint = `/meetups/${second.id}` as const;
  const detail = (await call(endpoint, { cookie: admin })).data;
  const body = { scope: 'future', seriesRevision: required(detail.series).revision, proposalVersion: detail.proposalVersion };
  assert.equal((await call(endpoint, { method: 'DELETE', cookie: admin, body: { ...body, reason: 'unsupported' } })).status, 400);
  assert.equal((await call(endpoint, { method: 'DELETE', cookie: admin, body: { ...body, reason: 'abuse' } })).status, 204);
  assert.deepEqual(await projectedDates(call, host, seriesId), []);
  assert.deepEqual(deleted, [secondRoom]);
  assert.deepEqual([...rooms.keys()], [firstRoom]);
  const activity = await call('/admin/activity/search', { method: 'POST', body: {}, cookie: admin });
  assert.ok(activity.data.events.some(event => event.type === 'meetup_removed' && event.accountId === hostId && event.reason === 'abuse'));
  assert.equal((await call('/me', { method: 'DELETE', cookie: host, body: { currentPassword: peerPassword } })).status, 204);
  assert.deepEqual(deleted, [secondRoom, firstRoom]);
  const db = await openDatabase(database);
  try {
    await db.run(async sql => {
      assert.deepEqual(await sql.query('SELECT id FROM meetup_series'), []);
      assert.deepEqual(await sql.query('PRAGMA foreign_key_check'), []);
    });
  } finally {
    await db.onApplicationShutdown();
  }
});

test('weekly welcome notes carry into new dates and buddy arrangements stay with each date', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-03-01T18:00:00Z') });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const guest = (await register(call, await invite(call, admin), 'weekly-welcome-guest')).cookie;
  const other = (await register(call, await invite(call, admin), 'weekly-welcome-other')).cookie;
  const outbox = await pushOutbox(path, [admin, guest, other], ['proposal', 'confirmed']);
  const draft = {
    title: 'Weekly welcome', welcomeNote: 'Patio door', startDate: '2027-03-07', endDate: '2027-03-07',
    durationMinutes: 60, start: '2027-03-07T17:00:00Z', acknowledgeAvailability: true,
    recurrence: { key: 'weekly-welcome', acknowledgeDst: true },
  };
  const create = (body: object) => call('/meetups', { method: 'POST', cookie: admin, body });
  const created = await create(draft);
  assert.equal(created.status, 201);
  const seriesId = recurrenceId(created.data);
  const [first, second, third, fourth, fifth] =
    (await materializedDates(call, admin, seriesId, [0, 1, 2, 3, 4])).map(row => row.id);
  const endpoint = (id: number) => `/meetups/${id}` as const;
  const detail = async (id: number, cookie: Session = guest) => (await call(endpoint(id), { cookie })).data;
  assert.deepEqual(await Promise.all([first, second, third].map(async id => (await detail(id)).welcomeNote)),
    ['Patio door', 'Patio door', 'Patio door']);
  assert.deepEqual((await create(draft)).data, created.data);
  assert.equal((await create({ ...draft, welcomeNote: 'Different note' })).status, 409);
  assert.equal((await create({ ...draft, welcomeNote: 'x'.repeat(1001) })).status, 400);

  const change = async (id: number, suffix: string, method: string, body: object, cookie: Session = admin) => {
    const { proposalVersion, series } = await detail(id, cookie);
    const result = await call(endpoint(id) + suffix, {
      method, cookie, body: { proposalVersion, seriesRevision: required(series).revision, ...body },
    });
    assert.equal(result.status, 204, JSON.stringify(result.data));
  };
  const patch = (id: number, body: object) => change(id, '', 'PATCH', body);
  const post = async (id: number, suffix: string, cookie: Session, body: object = {}) => {
    const { proposalVersion } = await detail(id);
    const result = await call(endpoint(id) + suffix, { method: 'POST', cookie, body: { proposalVersion, ...body } });
    assert.equal(result.status, 204, JSON.stringify(result.data));
  };
  const welcome = async (id: number) => (await call(`${endpoint(id)}/welcome`, { cookie: guest })).data;
  const requestGreeting = async (id: number) => {
    await post(id, '/confirm', admin);
    await post(id, '/rsvp', guest, { answer: 'yes' });
    await post(id, '/rsvp', admin, { answer: 'yes' });
    await post(id, '/welcome/volunteer', admin, { enabled: true });
    await post(id, '/welcome/requests', guest, { buddyId: 1 });
    assert.equal((await welcome(id)).outgoing?.status, 'pending');
  };
  const invitationsBeforeNotes = await outbox();
  await patch(second, { welcomeNote: 'Side door' });
  assert.deepEqual(await outbox(), invitationsBeforeNotes, 'a one-date note edit preserves unrelated pending invitations');
  await patch(third, { scope: 'future', welcomeNote: 'Side entry' });
  assert.deepEqual(await outbox(), invitationsBeforeNotes, 'future note edits preserve invitations when there are no buddy participants');
  await patch(first, { scope: 'future', description: 'Confirmed weekly details' });
  assert.equal((await detail(second)).welcomeNote, 'Side door');
  await patch(third, { scope: 'future', welcomeNote: 'Front door' });
  assert.deepEqual(await Promise.all([first, second, third, fourth].map(async id => (await detail(id)).welcomeNote)),
    ['Patio door', 'Side door', 'Front door', 'Front door']);
  const [newDate] = await materializedDates(call, admin, seriesId, [5]);
  assert.equal((await detail(newDate.id)).welcomeNote, 'Front door');
  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query(`DELETE FROM push_jobs WHERE tag GLOB 'meetup-series-*'`));
  } finally {
    await db.onApplicationShutdown();
  }

  for (const meetup of [first, second, third, fourth, fifth]) await requestGreeting(meetup);
  await post(first, '/rsvp', other, { answer: 'yes' });
  await patch(first, { scope: 'future', welcomeNote: null });
  assert.equal((await detail(second)).welcomeNote, null);
  assert.equal((await welcome(second)).outgoing?.status, 'pending');
  const welcomeJobs = async () => (await outbox()).filter(row => row.payload.title === 'Meetup welcome update');
  const originalJobs = await welcomeJobs();
  assert.equal(originalJobs.length, 5, 'note edits do not add per-date buddy pushes');
  assert.deepEqual((await outbox()).filter(row => row.payload.tag.startsWith('meetup-series-'))
    .map(row => [row.member_id, row.category]), [[2, 'confirmed']], 'only buddy participants receive one summary');
  const reschedule = (id: number, date: string, body = {}) => change(id, '/proposal', 'POST', {
    startDate: date, endDate: date, start: date + 'T17:00:00Z', acknowledgeAvailability: true, ...body,
  });
  await reschedule(second, '2027-03-15');
  assert.equal((await welcome(second)).phase, 'hidden');
  assert.equal((await welcome(third)).outgoing?.status, 'pending');
  const previousKey = process.env.DAILY_API_KEY;
  process.env.DAILY_API_KEY = 'weekly-welcome-test';
  t.after(() => {
    if (previousKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = previousKey;
  });
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith(call.origin + '/api/')) return realFetch(url, init);
    assert.equal(String(url), 'https://api.daily.co/v1/rooms');
    assert.equal(init?.method, 'POST');
    const { name, privacy, properties } = JSON.parse(String(init.body));
    return Response.json({ name, privacy, url: `https://crew-test.daily.co/${name}`, config: properties });
  });
  await patch(third, { meetupType: 'virtual' });
  assert.equal((await welcome(third)).phase, 'hidden');
  assert.equal((await welcome(fourth)).outgoing?.status, 'pending');
  await reschedule(fourth, '2027-03-29', { scope: 'future', acknowledgeDst: true });
  assert.equal((await welcome(fourth)).phase, 'hidden');
  assert.equal((await welcome(fifth)).phase, 'hidden');
  await requestGreeting(fifth);
  await change(fourth, '', 'DELETE', { scope: 'future' });
  assert.equal((await call(`${endpoint(fifth)}/welcome`, { cookie: guest })).status, 404);
  assert.equal((await welcome(first)).outgoing?.status, 'pending');
  assert.deepEqual((await welcomeJobs()).map(row => row.payload.url), [endpoint(first)]);
});

test('meetup welcome preserves attendance privacy and resolves competing requests atomically', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00Z') });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const sessions = [];
  for (const name of ['Buddy', 'First', 'Second', 'Observer']) {
    const { cookie } = await register(call, await invite(call, admin), name.toLowerCase());
    assert.equal((await call('/me', { method: 'PATCH', cookie, body: { displayName: name } })).status, 200);
    sessions.push(cookie);
  }
  const [buddy, first, second, observer] = sessions;
  const jobs = await pushOutbox(path, [admin, buddy, first, second, observer], ['confirmed']);
  const start = '2026-11-01T20:00:00Z';
  const welcomeNote = 'Look for the <blue mug>\nUse the patio door.';
  const created = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Private coffee', startDate: '2026-11-01', endDate: '2026-11-01', durationMinutes: 60,
    start, acknowledgeAvailability: true, welcomeNote,
  } });
  assert.equal(created.status, 201);
  const meetup = `/meetups/${created.data.id}` as const;
  assert.equal((await call(meetup, { cookie: observer })).data.welcomeNote, welcomeNote);
  assert.equal(Object.hasOwn((await call('/meetups', { cookie: observer })).data[0], 'welcomeNote'), false);
  const edit = (body: object) => call(meetup, { method: 'PATCH', cookie: admin, body });
  assert.equal((await edit({ photosOpen: false })).status, 204);
  assert.equal((await edit({ welcomeNote: 'x'.repeat(1001) })).status, 400);
  assert.equal((await edit({ welcomeNote: 123, photosOpen: true })).status, 400);
  assert.equal((await call(meetup, { cookie: observer })).data.photosOpen, false);
  assert.equal((await edit({ welcomeNote: '   ', photosOpen: true })).status, 409);
  assert.equal((await edit({ welcomeNote: '   ' })).status, 204);
  const editedMeetup = (await call(meetup, { cookie: observer })).data;
  assert.equal(editedMeetup.welcomeNote, null);
  assert.equal(editedMeetup.photosOpen, false);

  const post = (suffix: string, cookie: Session, body: object, proposalVersion = 1) =>
    call(meetup + suffix, { method: 'POST', cookie, body: { ...body, proposalVersion } });
  const read = async (cookie: Session) => {
    const result = await call(`${meetup}/welcome`, { cookie });
    assert.equal(result.status, 200);
    return result.data;
  };
  const greeting = async (cookie: Session) => {
    const { outgoing } = await read(cookie);
    assert.ok(outgoing && 'person' in outgoing);
    return outgoing;
  };
  const vote = (cookie: Session, answer: string, version?: number) => post('/rsvp', cookie, { answer }, version);
  const volunteer = (cookie: Session, enabled: boolean, version?: number) => post('/welcome/volunteer', cookie, { enabled }, version);
  const ask = (cookie: Session, buddyId: number, version?: number) => post('/welcome/requests', cookie, { buddyId }, version);
  const respond = (cookie: Session, requestId: number, action: string, version?: number) =>
    post(`/welcome/requests/${requestId}`, cookie, { action }, version);
  const notices = async () => (await jobs()).filter(row => row.payload.title === 'Meetup welcome update');
  assert.equal((await call(`${meetup}/welcome`)).status, 401);
  assert.equal((await volunteer(admin, true)).status, 409);
  for (const cookie of [buddy, first, second]) assert.equal((await vote(cookie, 'yes')).status, 204);
  assert.equal((await post('/confirm', admin, {})).status, 204);
  assert.equal((await call('/me', { method: 'PATCH', cookie: buddy, body: { showMeetupAttendance: false } })).status, 200);
  assert.equal((await call('/me', { method: 'PATCH', cookie: first, body: { showMeetupAttendance: false } })).status, 200);
  assert.equal((await volunteer(observer, true)).status, 403);
  assert.equal((await volunteer(buddy, true, 2)).status, 409);
  assert.equal((await volunteer(buddy, true)).status, 204);
  assert.deepEqual((await read(observer)).volunteers, []);
  assert.equal((await read(observer)).eligible, false);
  assert.deepEqual((await read(first)).volunteers, [{ id: 2, displayName: 'Buddy' }]);
  const attendance = (await call(meetup, { cookie: observer })).data.attendees.yes;
  assert.deepEqual(attendance.filter(person => person.id === undefined), [{ displayName: 'Crew member' }, { displayName: 'Crew member' }]);
  assert.equal((await ask(buddy, 2)).status, 409);
  assert.equal((await ask(first, 2)).status, 204);
  const originalJobs = await notices();
  assert.deepEqual(originalJobs.map(row => row.member_id), [2]);
  assert.equal(originalJobs[0].payload.body, 'Open Virtue Crew to see the update.');
  assert.equal(originalJobs[0].payload.url, meetup);
  assert.doesNotMatch(JSON.stringify(originalJobs), /Private coffee|blue mug|First|Buddy/);
  assert.equal((await ask(first, 2)).status, 204);
  assert.deepEqual(await notices(), originalJobs);
  assert.equal((await respond(first, (await greeting(first)).id, 'cancel')).status, 204);
  assert.equal((await ask(first, 2)).status, 204);
  assert.deepEqual((await notices()).map(row => row.member_id), [2]);
  assert.equal((await volunteer(first, true)).status, 409);
  assert.equal((await ask(first, 4)).status, 409);
  assert.equal((await ask(second, 2)).status, 204);
  assert.deepEqual((await read(admin)).incoming, []);
  assert.equal((await read(admin)).outgoing, null);
  assert.deepEqual((await read(observer)).incoming, []);
  const incoming = (await read(buddy)).incoming;
  assert.deepEqual(incoming.map(row => row.person.displayName), ['First', 'Second']);
  assert.equal((await respond(admin, incoming[0].id, 'accept')).status, 404);
  assert.equal((await respond(first, incoming[0].id, 'accept')).status, 403);
  const accepted = await Promise.all(incoming.map(row => respond(buddy, row.id, 'accept')));
  assert.deepEqual(accepted.map(result => result.status).sort(), [204, 409]);
  const approaching = [await read(first), await read(second)];
  assert.deepEqual(approaching.map(result => result.outgoing?.status).sort(), ['accepted', 'unavailable']);
  const winner = approaching[0].outgoing?.status === 'accepted' ? first : second;
  const loser = winner === first ? second : first;
  const winnerId = winner === first ? 3 : 4;
  const requestId = (await greeting(winner)).id;
  assert.equal((await greeting(winner)).person.id, 2);
  assert.deepEqual((await read(loser)).outgoing, { status: 'unavailable' });
  assert.deepEqual((await notices()).map(row => row.member_id), [3, 4]);
  const afterAccept = await notices();
  assert.equal((await respond(buddy, requestId, 'accept')).status, 204);
  assert.deepEqual(await notices(), afterAccept);
  assert.equal((await edit({ welcomeNote })).status, 204);
  assert.deepEqual((await notices()).map(row => row.member_id), [2, 3, 4]);
  assert.equal((await edit({ meetingSpot: 'Side door' })).status, 204);
  assert.deepEqual((await notices()).map(row => row.member_id), [2, 3, 4]);
  assert.equal((await read(winner)).outgoing?.status, 'accepted');

  assert.equal((await call(`/me/blocks/${winnerId}`, { method: 'PUT', cookie: buddy, body: { ownerId: 2 } })).status, 204);
  assert.deepEqual((await read(winner)).outgoing, { status: 'unavailable' });
  assert.deepEqual((await read(buddy)).incoming, []);
  assert.deepEqual((await read(winner)).volunteers, []);
  assert.equal((await ask(winner, 2)).status, 409);
  assert.equal((await call(`/me/blocks/${winnerId}`, { method: 'DELETE', cookie: buddy, body: { ownerId: 2 } })).status, 204);
  assert.equal((await ask(winner, 2)).status, 204);
  const next = (await greeting(winner)).id;
  assert.equal((await respond(buddy, next, 'decline')).status, 204);
  assert.equal((await ask(winner, 2)).status, 409);
  assert.equal((await vote(buddy, 'maybe')).status, 204);
  assert.equal((await vote(buddy, 'yes')).status, 204);
  assert.deepEqual((await read(loser)).volunteers, []);

  // A date-only edit increments the version while keeping the confirmed time and RSVP.
  assert.equal((await volunteer(buddy, true)).status, 204);
  assert.equal((await ask(loser, 2)).status, 204);
  assert.equal((await edit({ startDate: '2026-11-01', endDate: '2026-11-02', proposalVersion: 1 })).status, 204);
  assert.deepEqual((await read(loser)).outgoing, { status: 'unavailable' });
  assert.deepEqual((await read(loser)).volunteers, []);
  assert.equal((await volunteer(buddy, true)).status, 409);
  t.mock.timers.setTime(Date.parse(start) - minute);
  assert.equal((await volunteer(buddy, true, 2)).status, 204);
  assert.equal((await ask(winner, 2, 2)).status, 204);
  assert.equal((await respond(buddy, (await greeting(winner)).id, 'accept', 2)).status, 204);
  assert.equal((await volunteer(admin, true, 2)).status, 204);
  assert.equal((await ask(loser, 1, 2)).status, 204);
  assert.equal((await notices()).find(row => row.member_id === 1)?.expires_at, Date.parse(start));
  const expiring = (await greeting(loser)).id;
  t.mock.timers.setTime(Date.parse(start));
  assert.equal((await read(loser)).phase, 'started');
  assert.deepEqual((await read(loser)).outgoing, { status: 'unavailable' });
  assert.equal((await respond(admin, expiring, 'accept', 2)).status, 409);
  assert.equal((await read(winner)).outgoing?.status, 'accepted');
  assert.ok(!(await notices()).some(row => row.member_id === 1));
  assert.equal((await respond(buddy, (await greeting(winner)).id, 'cancel', 2)).status, 204);
  assert.deepEqual((await read(winner)).outgoing, { status: 'unavailable' });
  t.mock.timers.setTime(Date.parse('2026-11-01T21:00:00Z'));
  assert.equal((await read(winner)).phase, 'hidden');
  assert.equal((await read(winner)).outgoing, null);
  assert.deepEqual(await notices(), []);
  const db = await openDatabase(path);
  try {
    assert.deepEqual(await db.run(sql => sql.query('SELECT id FROM meetup_welcome_requests')), []);
    assert.deepEqual(await db.run(sql => sql.query('SELECT member_id FROM meetup_welcome_volunteers')), []);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('meetup welcome clears obsolete pushes on RSVP, reproposal, virtual conversion, and account or meetup removal', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00Z') });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const { cookie: peer } = await register(call, await invite(call, admin), 'welcome-peer');
  const { cookie: guest } = await register(call, await invite(call, admin), 'welcome-guest');
  const jobs = await pushOutbox(path, [admin, peer, guest], ['confirmed']);
  const recipients = async () => (await jobs()).filter(row => row.payload.title === 'Meetup welcome update').map(row => row.member_id);
  const realFetch = globalThis.fetch;
  const previousKey = process.env.DAILY_API_KEY;
  process.env.DAILY_API_KEY = 'welcome-test';
  t.after(() => {
    if (previousKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = previousKey;
  });
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith(call.origin + '/api/')) return realFetch(url, init);
    assert.equal(new URL(String(url)).origin, 'https://api.daily.co');
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    assert.equal(init?.method, 'POST');
    const { name, privacy, properties } = JSON.parse(String(init?.body));
    return Response.json({ name, privacy, url: `https://crew-test.daily.co/${name}`, config: properties });
  });
  const created = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Coffee meetup', startDate: '2026-11-01', endDate: '2026-11-01', durationMinutes: 60,
    planningTimeZone: 'UTC', start: '2026-11-01T20:00:00Z', acknowledgeAvailability: true, welcomeNote: 'Patio entrance',
  } });
  assert.equal(created.status, 201);
  const meetup = `/meetups/${created.data.id}` as const;
  const read = async (cookie: Session) => (await call(`${meetup}/welcome`, { cookie })).data;
  let version = 1;
  const post = async (suffix: string, cookie: Session, body: object = {}) => assert.equal((await call(meetup + suffix, {
    method: 'POST', cookie, body: { ...body, proposalVersion: version },
  })).status, 204);
  const edit = async (body: object) => assert.equal((await call(meetup, { method: 'PATCH', cookie: admin, body })).status, 204);
  const optIn = (cookie: Session) => post('/welcome/volunteer', cookie, { enabled: true });
  const ask = (cookie: Session, buddyId: number) => post('/welcome/requests', cookie, { buddyId });
  const vote = (cookie: Session, answer: string) => post('/rsvp', cookie, { answer });
  const setActive = async (active: boolean) => assert.equal((await call('/admin/members/2', {
    method: 'PATCH', cookie: admin, body: { active },
  })).status, 200);
  await post('/confirm', admin);
  await vote(peer, 'yes');
  await optIn(admin);
  await ask(peer, 1);
  const [pending] = (await read(admin)).incoming;
  await post(`/welcome/requests/${pending.id}`, admin, { action: 'decline' });
  assert.deepEqual(await recipients(), [2]);
  await vote(peer, 'no');
  assert.deepEqual(await recipients(), []);

  await post('/proposal', admin, { start: '2026-11-01T18:00:00Z', acknowledgeAvailability: true });
  version++;
  await vote(peer, 'yes');
  await post('/confirm', admin);
  assert.deepEqual((await read(peer)).volunteers, []);
  await optIn(admin);
  await ask(peer, 1);
  assert.deepEqual(await recipients(), [1]);
  await post('/proposal', admin, { start: '2026-11-01T18:30:00Z', acknowledgeAvailability: true });
  assert.deepEqual(await recipients(), []);
  version++;
  await vote(peer, 'yes');
  await post('/confirm', admin);
  assert.deepEqual((await read(peer)).outgoing, { status: 'unavailable' });
  assert.deepEqual((await read(peer)).volunteers, []);

  await optIn(admin);
  await ask(peer, 1);
  await setActive(false);
  assert.deepEqual((await read(admin)).incoming, []);
  assert.equal((await call(`${meetup}/welcome`, { cookie: peer })).status, 401);
  assert.deepEqual(await recipients(), [1]);
  await setActive(true);
  const login = await call('/auth/login', { method: 'POST', body: { username: 'welcome-peer', password: peerPassword } });
  assert.equal(login.status, 204);
  const activePeer = login.cookie;
  assert.deepEqual((await read(activePeer)).outgoing, { status: 'unavailable' });
  await ask(activePeer, 1);
  await edit({ meetupType: 'virtual' });
  assert.equal((await read(activePeer)).phase, 'hidden');
  assert.equal((await call(meetup, { cookie: activePeer })).data.welcomeNote, 'Patio entrance');
  assert.deepEqual(await recipients(), []);
  await edit({ meetupType: 'inPerson' });
  assert.deepEqual((await read(activePeer)).volunteers, []);
  await optIn(activePeer);
  await vote(guest, 'yes');
  await ask(admin, 2);
  await ask(guest, 2);
  assert.equal((await call('/me', { method: 'DELETE', cookie: activePeer, body: { currentPassword: peerPassword } })).status, 204);
  assert.deepEqual((await read(admin)).outgoing, { status: 'unavailable' });
  assert.deepEqual((await read(guest)).outgoing, { status: 'unavailable' });
  assert.deepEqual(await recipients(), [1, 3]);
  assert.equal((await call('/me', { method: 'DELETE', cookie: guest, body: { currentPassword: peerPassword } })).status, 204);
  assert.deepEqual(await recipients(), [1]);
  assert.equal((await call(meetup, { method: 'DELETE', cookie: admin })).status, 204);
  assert.equal((await call(`${meetup}/welcome`, { cookie: admin })).status, 404);
  assert.deepEqual(await recipients(), []);
});

test('meetup push follows the invitation, votes, confirmation, and reminder lifecycle', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00.000Z') });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const yes = (await register(call, await invite(call, admin), 'push-meetup-yes')).cookie;
  const no = (await register(call, await invite(call, admin), 'push-meetup-no')).cookie;
  const silent = (await register(call, await invite(call, admin), 'push-meetup-silent')).cookie;
  const jobs = await pushOutbox(path, [admin, yes, no, silent], ['invitation', 'proposal', 'rsvp', 'confirmed', 'reminder']);
  const inCategory = async (category: string) => (await jobs()).filter(row => row.category === category);
  const recipients = async (category: string) => (await inCategory(category)).map(row => row.member_id);
  const write = <P extends string, M extends string = 'POST'>(path: P, cookie: Session, body: unknown, method?: M) => call(path, { method: method ?? 'POST' as M, cookie, body });
  const dates = { startDate: '2026-11-01', endDate: '2026-11-01' };
  const created = await write('/meetups', admin, {
    ...dates, title: 'Crew coffee', description: 'Private notes', durationMinutes: 60, planningTimeZone: 'America/New_York',
  });
  assert.equal(created.status, 201);
  const meetup = `/meetups/${created.data.id}` as const;
  assert.deepEqual(await recipients('invitation'), [2, 3, 4]);

  const first = '2026-11-01T19:00:00.000Z';
  const second = '2026-11-01T20:00:00.000Z';
  const windows = [{ start: first, end: '2026-11-01T22:00:00.000Z' }];
  assert.equal((await write('/me/availability', admin, { windows, weekly: [] }, 'PUT')).status, 204);
  assert.equal((await write('/me/availability', yes, { windows, weekly: [] }, 'PUT')).status, 204);
  const propose = (start: string, proposalVersion: number) => write(`${meetup}/proposal`, admin, { start, proposalVersion });
  const vote = (cookie: Session, answer: unknown, proposalVersion: number) => write(`${meetup}/rsvp`, cookie, { answer, proposalVersion });
  const confirm = (proposalVersion: number) => write(`${meetup}/confirm`, admin, { proposalVersion, meetingSpot: 'Library lobby' });
  assert.equal((await propose(first, 0)).status, 204);
  assert.deepEqual(await recipients('proposal'), [2, 3, 4]);
  assert.ok((await inCategory('proposal')).every(row => /Crew coffee.*2:00 PM.*America\/New_York/.test(row.payload.body)));
  assert.equal((await vote(yes, 'maybe', 1)).status, 204);
  assert.equal((await vote(no, 'no', 1)).status, 204);
  assert.equal((await vote(yes, 'maybe', 1)).status, 204);
  assert.deepEqual(await recipients('rsvp'), [1]);

  assert.equal((await propose(second, 1)).status, 204);
  assert.deepEqual(await recipients('proposal'), [2, 3, 4]);
  assert.ok((await inCategory('proposal')).every(row => /vote again/i.test(row.payload.title + ' ' + row.payload.body)));
  assert.equal((await vote(yes, 'yes', 2)).status, 204);
  assert.equal((await vote(no, 'no', 2)).status, 204);
  assert.equal((await confirm(2)).status, 204);
  assert.deepEqual(await recipients('confirmed'), [2, 4]);
  assert.ok((await inCategory('confirmed')).every(row => /Crew coffee.*3:00 PM.*America\/New_York.*Library lobby/.test(row.payload.body)));
  assert.ok((await inCategory('reminder')).every(row => /3:00 PM.*America\/New_York/.test(row.payload.body)));
  assert.deepEqual((await inCategory('reminder')).map(row => [row.member_id, row.deliver_at, row.payload.url]),
    [[1, Date.parse(second) - 3_600_000, meetup], [2, Date.parse(second) - 3_600_000, meetup]]);
  assert.doesNotMatch(JSON.stringify(await jobs()), /Private notes/);

  assert.equal((await vote(silent, 'yes', 2)).status, 204);
  assert.deepEqual((await inCategory('reminder')).map(row => [row.member_id, row.deliver_at]),
    [[1, Date.parse(second) - 3_600_000], [2, Date.parse(second) - 3_600_000], [4, Date.parse(second) - 3_600_000]]);
  assert.equal((await vote(silent, 'maybe', 2)).status, 204);
  assert.deepEqual(await recipients('reminder'), [1, 2, 4]);
  assert.equal((await vote(silent, 'no', 2)).status, 204);
  assert.deepEqual(await recipients('reminder'), [1, 2]);
  assert.equal((await vote(silent, 'maybe', 2)).status, 204);
  assert.equal((await vote(silent, null, 2)).status, 204);
  assert.deepEqual(await recipients('reminder'), [1, 2]);

  const beforeReminder = Date.now();
  t.mock.timers.setTime(Date.parse(second) - 30 * 60_000);
  assert.equal((await vote(silent, 'yes', 2)).status, 204);
  assert.deepEqual(await recipients('reminder'), [1, 2]);
  assert.equal((await vote(silent, null, 2)).status, 204);
  t.mock.timers.setTime(beforeReminder);

  assert.equal((await write(meetup, admin, { meetingSpot: 'West entrance' }, 'PATCH')).status, 204);
  assert.equal((await write(meetup, admin, { meetingAddress: '10 Park Avenue' }, 'PATCH')).status, 204);
  assert.deepEqual(await recipients('confirmed'), [2, 4]);
  assert.ok((await inCategory('confirmed')).every(row => /location/i.test(row.payload.title) && /West entrance, 10 Park Avenue/.test(row.payload.body)));
  assert.deepEqual(await recipients('reminder'), [1, 2]);

  assert.equal((await write(meetup, admin, { durationMinutes: 30, proposalVersion: 2 }, 'PATCH')).status, 204);
  assert.deepEqual(await recipients('reminder'), []);
  assert.deepEqual(await recipients('confirmed'), []);
  assert.deepEqual(await recipients('proposal'), [2, 3, 4]);
  const rescheduleNotices = await inCategory('proposal');
  assert.match(required(rescheduleNotices.find(row => row.member_id === 2)).payload.body, /Yes reply is still saved/);
  assert.ok(rescheduleNotices.filter(row => row.member_id !== 2).every(row => /vote again/i.test(row.payload.body)));
  assert.equal((await propose(first, 3)).status, 204);
  assert.equal((await vote(yes, 'maybe', 4)).status, 204);
  assert.equal((await confirm(4)).status, 204);
  assert.deepEqual((await inCategory('reminder')).map(row => [row.member_id, row.deliver_at]),
    [[1, Date.parse(first) - 3_600_000], [2, Date.parse(first) - 3_600_000]]);

  assert.equal((await write(meetup, admin, undefined, 'DELETE')).status, 204);
  assert.deepEqual(await recipients('reminder'), []);
  assert.deepEqual(await recipients('confirmed'), [2, 3, 4]);
  assert.ok((await inCategory('confirmed')).every(row => /canceled/i.test(row.payload.title) && row.payload.url === '/meetups'));

  const db = await openDatabase(path);
  try {
    await db.run(async sql => {
      await sql.query("UPDATE push_subscriptions SET categories = '[\"invitation\",\"confirmed\"]' WHERE member_id = 3");
      await sql.query("UPDATE push_subscriptions SET categories = '[\"confirmed\"]' WHERE member_id = 4");
    });
  } finally {
    await db.onApplicationShutdown();
  }
  const timed = await write('/meetups', admin, { ...dates, title: 'Timed crew coffee', durationMinutes: 60, start: first });
  assert.equal(timed.status, 201);
  const timedPath = `/meetups/${timed.data.id}`;
  const timedRecipients = async (category: string) => (await inCategory(category))
    .filter(row => row.payload.url === timedPath).map(row => row.member_id);
  assert.deepEqual(await timedRecipients('invitation'), [3]);
  assert.deepEqual(await timedRecipients('proposal'), [2]);
  assert.equal((await write(`${timedPath}/rsvp`, no, { answer: 'no', proposalVersion: 1 })).status, 204);
  assert.equal((await write(`${timedPath}/confirm`, admin, { proposalVersion: 1 })).status, 204);
  assert.equal((await write(`${timedPath}/proposal`, admin, { start: second, proposalVersion: 1 })).status, 204);
  assert.deepEqual(await timedRecipients('proposal'), [2]);
  assert.deepEqual(await timedRecipients('confirmed'), [4]);
});

test('the push migration schedules reminders for existing future plans before any device opts in', async t => {
  const now = new Date('2026-10-31T18:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-push-migration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'test.sqlite');
  const migrations = Object.values(migrationTypes);
  const old = await new DataSource({
    type: 'better-sqlite3', database: path, migrationsRun: true,
    migrations: migrations.filter(migration => Number(migration.name.slice(-13)) <= 1760000000014),
  }).initialize();
  const start = Date.parse('2026-11-01T20:00:00.000Z');
  try {
    for (const name of ['host', 'yes-guest', 'maybe-guest', 'no-guest', 'stale-guest']) {
      await old.query('INSERT INTO members(username, password_hash, display_name) VALUES (?, ?, ?)', [name, 'test-hash', name]);
    }
    for (const confirmed of [start, now.getTime() - 1, null]) {
      await old.query(`
        INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id, confirmed_start, proposal_version)
        VALUES ('Private meetup', '2026-11-01', '2026-11-01', 60, 1, ?, 2)
      `, [confirmed]);
    }
    for (const [member, version, answer] of [[2, 2, 'yes'], [3, 2, 'maybe'], [4, 2, 'no'], [5, 1, 'yes']]) {
      await old.query('INSERT INTO meetup_rsvps VALUES (1, ?, ?, ?)', [version, member, answer]);
    }
  } finally {
    await old.destroy();
  }

  const upgraded = await openDatabase(path);
  try {
    const rows = await upgraded.run(sql => sql.query<(PushRow & { subscription_id: number | null; expires_at: number })[]>(`
      SELECT subscription_id, member_id, category, deliver_at, expires_at, payload FROM push_jobs ORDER BY member_id
    `));
    assert.deepEqual(rows.map(row => [row.subscription_id, row.member_id, row.category, row.deliver_at, row.expires_at,
      JSON.parse(row.payload).memberId, JSON.parse(row.payload).url]),
    [1, 2, 3].map(member => [null, member, 'reminder', start - 3_600_000, start, member, '/meetups/1']));
  } finally {
    await upgraded.onApplicationShutdown();
  }
});

test('only current admins can read the packaged changelog', async t => {
  const { call, admin } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'changelog-reader');
  const path = '/admin/changelog';

  assert.equal((await call(path)).status, 401);
  assert.equal((await call(path, { cookie: peer })).status, 403);
  const { status, data, headers } = await call(path, { cookie: admin });
  assert.equal(status, 200);
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.deepEqual(data, require('../dist/changelog.json'));
  assert.equal(data.at(-1).version, '1.0.0');
  assert.ok(data.at(-1).changes.length > 1);

  assert.equal((await call('/admin/members/2', { cookie: admin, method: 'PATCH', body: { isAdmin: true } })).status, 200);
  assert.deepEqual((await call(path, { cookie: peer })).data, data);
  assert.equal((await call('/admin/members/2', { cookie: admin, method: 'PATCH', body: { isAdmin: false } })).status, 200);
  assert.equal((await call(path, { cookie: peer })).status, 403);

  assert.equal((await fetch(`${call.origin}/changelog.json`)).status, 404);
});

test('admin activity records only committed account and moderation changes with minimal fields', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-01T20:00:00Z') });
  const { call, admin, path } = await rootFixture(t);
  const root = (await call('/auth/login', {
    method: 'POST', body: { username: 'dylanh', password: 'root-test-password' },
  })).cookie;
  const activity = (body?: unknown, cookie: Session = admin) => call('/admin/activity/search', { method: 'POST', cookie, body });
  assert.equal((await activity({}, null)).status, 401);
  assert.deepEqual((await activity()).data, { events: [], nextCursor: null });

  const token = await invite(call, admin);
  const { status, cookie: peer } = await register(call, token, 'private-login');
  assert.equal(status, 204);
  assert.equal((await register(call, token, 'second-claim')).status, 404);
  assert.equal((await activity({}, peer)).status, 403);
  const { id: peerId } = (await call('/me', { cookie: peer })).data;
  const { id: rootId } = (await call('/me', { cookie: root })).data;
  const created = { username: 'admin-created', password: peerPassword, displayName: 'New Crew Member' };
  assert.equal((await call('/admin/members', { method: 'POST', cookie: admin, body: created })).status, 201);
  assert.equal((await call('/admin/members', { method: 'POST', cookie: admin, body: created })).status, 409);
  const createdId = required((await call('/admin/members', { cookie: admin })).data.find(member => member.username === created.username)).id;

  const profile = (body: unknown) => call('/me', { method: 'PATCH', cookie: peer, body });
  const change = (body: unknown) => call(`/admin/members/${peerId}`, { method: 'PATCH', cookie: admin, body });
  const photo = (await sharp({ create: { width: 160, height: 160, channels: 3, background: 'red' } })
    .jpeg().toBuffer()).toString('base64');
  assert.equal((await profile({ photo: null })).status, 200);
  assert.equal((await profile({ displayName: 'Élodie 100%', photo, email: 'private@example.com',
    phone: '415-555-0106', aboutMe: 'Personal introduction' })).status, 200);
  assert.equal((await profile({ photo, displayName: 'Élodie 100%' })).status, 200);
  assert.equal((await profile({ photo: 'invalid', displayName: 'Never saved' })).status, 400);
  assert.equal((await profile({ displayName: 'Maya_V2', photo: null })).status, 200);
  assert.equal((await change({ isAdmin: true })).status, 200);
  assert.equal((await activity({}, peer)).status, 200);
  assert.equal((await change({ isAdmin: true })).status, 200);
  assert.equal((await change({ isAdmin: false })).status, 200);
  assert.equal((await activity({}, peer)).status, 403);
  assert.equal((await change({ active: false, reason: 'private notes' })).status, 400);

  const createMessage = (path: ChatPath, cookie: Session, clientId: string) => call(path, { method: 'POST', cookie,
    body: { clientId, body: 'Private source text' } });
  const crew = await createMessage('/chat/crew/messages', peer, 'activity-crew');
  const dm = await createMessage('/chat/dm/1/messages', peer, 'activity-dm');
  const own = await createMessage('/chat/crew/messages', admin, 'activity-own');
  assert.deepEqual([crew.status, dm.status, own.status], [201, 201, 201]);
  const message = `/chat/crew/messages/${crew.data.id}` as const;
  assert.equal((await call(message, { method: 'DELETE', cookie: admin, body: { reason: 'abuse' } })).status, 200);
  assert.equal((await call(message, { method: 'DELETE', cookie: admin, body: { reason: 'abuse' } })).status, 200);
  assert.equal((await call(`/chat/dm/${peerId}/messages/${dm.data.id}`, { method: 'DELETE', cookie: admin })).status, 200);
  assert.equal((await call(`/chat/crew/messages/${own.data.id}`, { method: 'DELETE', cookie: admin })).status, 200);
  const meetup = await call('/meetups', { method: 'POST', cookie: peer, body: { title: 'Private meetup title',
    description: 'Private meetup description', startDate: '2026-11-02', endDate: '2026-11-02', durationMinutes: 60 } });
  assert.equal(meetup.status, 201);
  assert.equal((await call(`/meetups/${meetup.data.id}`, { method: 'DELETE', cookie: admin,
    body: { reason: 'impersonation' } })).status, 204);

  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query(`CREATE TRIGGER block_activity BEFORE INSERT ON admin_activity
      WHEN NEW.type = 'name_changed' BEGIN SELECT RAISE(ABORT, 'test failure'); END`));
    assert.equal((await profile({ displayName: 'Rolled back' })).status, 500);
    assert.equal((await call('/me', { cookie: peer })).data.displayName, 'Maya_V2');
  } finally {
    await db.onApplicationShutdown();
  }

  assert.equal((await change({ active: false, reason: 'abuse' })).status, 200);
  assert.equal((await change({ active: false })).status, 200);
  assert.equal((await change({ active: true })).status, 200);
  const beforeDeletion = await activity({ name: ' maya_v2 ' });
  assert.equal(beforeDeletion.status, 200);
  assert.equal((await activity({ name: '_' })).data.events.length, beforeDeletion.data.events.length);
  const endpoint = `/admin/members/${peerId}` as const;
  assert.equal((await call(endpoint, { method: 'DELETE', cookie: admin })).status, 403);
  assert.equal((await call(endpoint, { method: 'DELETE', cookie: root, body: { reason: 'account_request' } })).status, 204);
  assert.equal((await call(endpoint, { method: 'DELETE', cookie: root })).status, 404);

  const response = await activity();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.data.nextCursor, null);
  const { events } = response.data;
  assert.ok(events.every((event, index) => event.createdAt === new Date().toISOString() &&
    Number.isSafeInteger(event.id) && (index === 0 || event.id < events[index - 1].id)));
  assert.deepEqual(events.map(({ id, createdAt, ...event }) => event), [
    { type: 'deleted', accountId: peerId, actorId: rootId, reason: 'account_request' },
    { type: 'reactivated', accountId: peerId, actorId: 1, reason: 'other' },
    { type: 'deactivated', accountId: peerId, actorId: 1, reason: 'abuse' },
    { type: 'meetup_removed', accountId: peerId, actorId: 1, reason: 'impersonation' },
    { type: 'message_removed', accountId: peerId, actorId: 1, reason: 'abuse' },
    { type: 'admin_revoked', accountId: peerId, actorId: 1 },
    { type: 'admin_granted', accountId: peerId, actorId: 1 },
    { type: 'photo_changed', accountId: peerId },
    { type: 'name_changed', accountId: peerId, previousName: 'Élodie 100%', displayName: 'Maya_V2' },
    { type: 'photo_changed', accountId: peerId },
    { type: 'name_changed', accountId: peerId, previousName: 'Crew member', displayName: 'Élodie 100%' },
    { type: 'registered', accountId: createdId, actorId: 1, displayName: 'New Crew Member' },
    { type: 'registered', accountId: peerId, displayName: 'Crew member' },
  ]);
  const search = await activity({ name: 'E\u0301LODIE 100%' });
  assert.deepEqual(search.data.events, events.filter(event => event.accountId === peerId));
  assert.deepEqual((await activity({ name: 'private-login' })).data.events, []);
  assert.deepEqual((await activity({ name: '%' })).data.events, search.data.events);
  assert.equal((await activity({ name: ['e', 'm'] })).status, 400);
  assert.equal((await activity({ before: 'invalid' })).status, 400);
});

test('admin activity paginates equal timestamps and expires entries after 90 days', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: new Date('2026-11-01T20:00:00Z') });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const activity = (body?: unknown, cookie = admin) => call('/admin/activity/search', { method: 'POST', cookie, body });
  const { cookie } = await register(call, await invite(call, admin), 'activity-pagination');
  assert.equal((await activity()).status, 200);
  for (let index = 0; index < 55; index++) {
    assert.equal((await call('/me', { method: 'PATCH', cookie, body: { displayName: `Activity ${index}` } })).status, 200);
  }
  const first = (await activity({ name: 'Activity 0' })).data;
  assert.ok(first.nextCursor);
  const second = (await activity({ name: 'Activity 0', before: first.nextCursor })).data;
  assert.equal(second.nextCursor, null);
  const events = [...first.events, ...second.events];
  assert.deepEqual(events.map(event => event.displayName),
    [...Array.from({ length: 55 }, (_, index) => `Activity ${54 - index}`), 'Crew member']);

  const db = await new DataSource({ type: 'better-sqlite3', database: path }).initialize();
  try {
    await db.query('UPDATE admin_activity SET created_at = ?', [Date.now() - 90 * 24 * 60 * 60 * 1000 + 1]);
    assert.equal((await activity()).data.events[0].id, events[0].id);
    t.mock.timers.tick(1);
    assert.deepEqual((await activity()).data, { events: [], nextCursor: null });
    assert.equal((await call('/me', { method: 'PATCH', cookie, body: { displayName: 'Fresh name' } })).status, 200);
    t.mock.timers.tick(60 * 60 * 1000);
    const fresh = (await activity()).data.events;
    assert.deepEqual(fresh.map(event => event.displayName), ['Fresh name']);
    assert.deepEqual(await db.query('SELECT id FROM admin_activity'), [{ id: fresh[0].id }]);
  } finally {
    await db.destroy();
  }
});

test('the member changelog requires an active session and serves the same release history', async t => {
  const { call, admin } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'release-reader');
  assert.equal((await call('/changelog')).status, 401);

  const { status, data, headers } = await call('/changelog', { cookie: peer });
  assert.equal(status, 200);
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.deepEqual(data, (await call('/admin/changelog', { cookie: admin })).data);

  assert.equal((await call('/admin/members/2', { cookie: admin, method: 'PATCH', body: { active: false } })).status, 200);
  assert.equal((await call('/changelog', { cookie: peer })).status, 401);
});

test('the root username is reserved even without operator provisioning', async t => {
  const db = await openDatabase(':memory:');
  try {
    await assert.rejects(bootstrapAdmin(db, ' DyLaNh ', peerPassword), /reserved/i);
  } finally {
    await db.onApplicationShutdown();
  }
  const { call, admin } = await fixture(t);
  const token = await invite(call, admin);
  assert.equal((await register(call, token, ' DyLaNh ')).status, 409);
  assert.equal((await register(call, token, 'regular-member')).status, 204);
});

test('the operator verifier provisions root on populated and recreated databases and rotates root sessions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-root-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'test.sqlite');
  const verifierPath = join(directory, 'root.verifier');
  const root = { username: 'DyLaNh', password: 'root-test-password' };
  const rotated = { ...root, password: 'rotated-test-password' };
  const verifier = await hashPassword(root.password);
  await writeFile(verifierPath, verifier + '\n');
  const db = await openDatabase(path);
  try {
    await bootstrapAdmin(db, adminCredentials.username, adminCredentials.password);
  } finally {
    await db.onApplicationShutdown();
  }
  let rootSession: Session;
  let adminSession: Session;
  let rootId: number | undefined;
  const login = (call: Call, body: unknown) => call('/auth/login', { method: 'POST', body });

  await t.test('provisions a separate administrator using only the operator password', async sub => {
    const call = await start(sub, path, undefined, verifierPath);
    const auth = await login(call, { ...root, deviceTimeZone: 'Asia/Tokyo' });
    assert.equal(auth.status, 204);
    rootSession = auth.cookie;
    assert.equal((await call('/me', { cookie: rootSession })).data.homeTimeZone, 'Asia/Tokyo');
    const admin = await login(call, { ...adminCredentials, deviceTimeZone: 'America/New_York' });
    assert.equal(admin.status, 204);
    adminSession = admin.cookie;
    assert.equal((await call('/me', { cookie: adminSession })).data.homeTimeZone, 'America/New_York');
    const { data: members } = await call('/admin/members', { cookie: rootSession });
    const provisioned = members.find(member => member.username === 'dylanh');
    assert.ok(provisioned);
    assert.equal(provisioned.isAdmin, true);
    assert.equal(provisioned.isOperator, true);
    assert.equal(provisioned.operatorManaged, true);
    assert.equal(members.find(member => member.id !== provisioned.id)?.isOperator, false);
    assert.equal((await call('/me', { cookie: rootSession })).data.isOperator, true);
    assert.equal((await call('/me', { cookie: adminSession })).data.isOperator, false);
    assert.equal((await call('/me', { method: 'PATCH', cookie: rootSession, body: { aboutMe: 'Operator profile' } })).data.isOperator, true);
    rootId = provisioned.id;
    for (const body of [{ active: false }, { active: true }, { isAdmin: false }]) {
      assert.equal((await call(`/admin/members/${rootId}`, { method: 'PATCH', cookie: adminSession, body })).status, 403);
    }
    assert.equal((await call('/admin/links', {
      method: 'POST', cookie: adminSession, body: { kind: 'reset', memberId: rootId },
    })).status, 403);
    assert.equal((await login(call, { ...root, password: adminCredentials.password })).status, 401);
  });

  await t.test('preserves the same identity and session on restart', async sub => {
    const call = await start(sub, path, undefined, verifierPath);
    const me = await call('/me', { cookie: rootSession });
    assert.equal(me.status, 200);
    assert.equal(me.data.id, rootId);
    assert.equal(me.data.homeTimeZone, 'Asia/Tokyo');
    const db = await openDatabase(path);
    try {
      const [member] = await db.run(sql => sql.query('SELECT * FROM members WHERE id = ?', [rootId]));
      assert.equal(JSON.stringify(member).includes(verifier), false);
      assert.equal(await verifyPassword(root.password, member.password_hash), false);
      await assert.rejects(db.run(sql => sql.query('UPDATE members SET password_hash = ? WHERE id = ?', [verifier, rootId])), /CHECK constraint/);
    } finally {
      await db.onApplicationShutdown();
    }
  });

  await t.test('rotation revokes root sessions and preserves ordinary admin sessions', async sub => {
    const stale = await start(sub, path, undefined, verifierPath);
    await writeFile(verifierPath, await hashPassword(rotated.password));
    const call = await start(sub, path, undefined, verifierPath);
    assert.equal((await call('/me', { cookie: rootSession })).status, 401);
    assert.equal((await call('/me', { cookie: adminSession })).status, 200);
    assert.equal((await login(call, root)).status, 401);
    const auth = await login(call, rotated);
    assert.equal(auth.status, 204);
    assert.equal((await call('/me', { cookie: auth.cookie })).data.id, rootId);
    assert.equal((await login(stale, root)).status, 401);
    assert.equal((await stale('/me', { cookie: auth.cookie })).status, 401);
  });

  await t.test('provisions root from the same file after DB recreation', async sub => {
    await rm(path);
    const call = await start(sub, path, undefined, verifierPath);
    const auth = await login(call, rotated);
    assert.equal(auth.status, 204);
    const { data: members } = await call('/admin/members', { cookie: auth.cookie });
    assert.deepEqual(members.map(member => member.username), ['dylanh']);
  });
});

test('legacy accounts using the reserved name are never adopted', async t => {
  const { call, admin, path } = await fixture(t);
  const db = await openDatabase(path);
  const reset = newToken();
  const session = newToken();
  const hash = await hashPassword(peerPassword);
  const expires = Date.now() + 60_000;
  try {
    await db.run(async sql => {
      await sql.query('INSERT INTO members(id, username, password_hash, display_name) VALUES (2, ?, ?, ?)', ['DYLANH', hash, 'Legacy member']);
      await sql.query('INSERT INTO sessions VALUES (?, 2, ?)', [tokenHash(session), expires]);
      await sql.query(`INSERT INTO access_links(token_hash, kind, target_id, created_by, created_at, expires_at)
        VALUES (?, 'reset', 2, 1, ?, ?)`, [tokenHash(reset), Date.now(), expires]);
    });
    const verifierPath = join(dirname(path), 'root.verifier');
    await writeFile(verifierPath, await hashPassword('operator-test-password'));
    await assert.rejects(createApp(path, verifierPath), /already exists/i);
    assert.equal((await call('/auth/login', { method: 'POST', body: { username: 'dylanh', password: peerPassword } })).status, 401);
    assert.equal((await call('/crew/feedback', { cookie: admin })).status, 404);
    assert.equal((await call('/me', { cookie: `virtue_session=${session}` })).status, 401);
    assert.equal((await call(`/links/${reset}`)).status, 404);
    assert.equal((await call('/auth/reset', { method: 'POST', body: { token: reset, password: peerPassword } })).status, 404);
    const { data: members } = await call('/admin/members', { cookie: admin });
    assert.equal(required(members.find(member => member.id === 2)).isAdmin, false);
    const [member] = await db.run(sql => sql.query('SELECT password_hash FROM members WHERE id = 2'));
    assert.equal(member.password_hash, hash);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('verifier CLI emits a password verifier and startup rejects an unusable file', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-verifier-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'root.verifier');
  await assert.rejects(createApp(':memory:', file), /root admin verifier/i);
  await writeFile(file, 'invalid');
  await assert.rejects(createApp(':memory:', file), /root admin verifier/i);
  const verifier = execFileSync(process.execPath, [require.resolve('../dist/admin.js'), '--root-verifier'], {
    input: peerPassword + '\n', encoding: 'utf8',
  }).trim();
  assert.equal(await verifyPassword(peerPassword, verifier), true);
});

test('Android app links serve only configured release certificates', async t => {
  const previous = process.env.ANDROID_APP_SHA256_FINGERPRINTS;
  t.after(() => {
    if (previous === undefined) delete process.env.ANDROID_APP_SHA256_FINGERPRINTS;
    else process.env.ANDROID_APP_SHA256_FINGERPRINTS = previous;
  });
  const path = '/.well-known/assetlinks.json';
  delete process.env.ANDROID_APP_SHA256_FINGERPRINTS;
  const unconfigured = await start(t, ':memory:');
  assert.equal((await fetch(unconfigured.origin + path)).status, 404);

  const first = Array(32).fill('ab').join(':');
  const second = Array(32).fill('CD').join(':');
  for (const invalid of [first.slice(3), `${first}:ab`, first.replace('ab', 'zz'), first.replace('ab', '\uFB00'), first.replaceAll(':', ''), `${first},`]) {
    process.env.ANDROID_APP_SHA256_FINGERPRINTS = invalid;
    await assert.rejects(async () => {
      const app = await createApp(':memory:');
      await app.close();
    }, /ANDROID_APP_SHA256_FINGERPRINTS/);
  }
  process.env.ANDROID_APP_SHA256_FINGERPRINTS = ` ${first}, ${second} `;
  const configured = await start(t, ':memory:');
  const response = await fetch(configured.origin + path, { redirect: 'error' });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/);
  assert.deepEqual(await response.json(), [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: 'com.virtuecrew.app', sha256_cert_fingerprints: [first.toUpperCase(), second] },
  }]);
});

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
  assert.equal((await call('/admin/members', {
    method: 'POST', cookie: admin, body: { ...body, displayName: 'Manual User' },
  })).status, 201);
  const users = async () => (await call('/admin/members', { cookie: admin })).data;
  assert.equal(required((await users()).find(user => user.username === 'crew-admin')).lastLoginAt, new Date(now).toISOString());
  assert.equal(required((await users()).find(user => user.username === body.username)).lastLoginAt, null);
  t.mock.timers.tick(1000);
  assert.equal((await call('/auth/login', { method: 'POST', body: { ...body, password: 'incorrect-password' } })).status, 401);
  assert.equal(required((await users()).find(user => user.username === body.username)).lastLoginAt, null);
  const login = await call('/auth/login', { method: 'POST', body });
  assert.equal(login.status, 204);
  const user = (await users()).find(user => user.username === body.username);
  assert.ok(user);
  assert.equal(user.lastLoginAt, new Date(now + 1000).toISOString());
  t.mock.timers.tick(1000);
  await call('/me', { cookie: login.cookie });
  assert.equal(required((await users()).find(item => item.id === user.id)).lastLoginAt, user.lastLoginAt);
  assert.equal((await call(`/admin/members/${user.id}`, { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal(required((await users()).find(item => item.id === user.id)).active, false);
  const peer = await register(call, await invite(call, admin), 'invited-user');
  assert.equal(peer.status, 204);
  assert.equal(required((await users()).find(item => item.username === 'invited-user')).lastLoginAt, new Date(now + 2000).toISOString());
  const peerId = required((await users()).find(item => item.username === 'invited-user')).id;
  const reactivate = (cookie: Session) => call(`/admin/members/${user.id}`, {
    method: 'PATCH', cookie, body: { active: true },
  });
  assert.equal((await reactivate(peer.cookie)).status, 403);
  const restored = await reactivate(admin);
  assert.equal(restored.status, 200);
  assert.equal(restored.data.active, true);
  assert.equal(restored.data.isAdmin, false);
  const link = await call('/admin/links', { method: 'POST', cookie: admin, body: { kind: 'reset', memberId: peerId } });
  t.mock.timers.tick(1000);
  assert.equal((await call('/auth/reset', { method: 'POST', body: { token: link.data.token, password: 'replacement-password' } })).status, 204);
  assert.equal(required((await users()).find(item => item.id === peerId)).lastLoginAt, new Date(now + 3000).toISOString());
});

test('existing sessions record explicit app activity without counting passive requests', async t => {
  const now = Date.parse('2026-11-29T12:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, admin, path } = await fixture(t);
  const username = 'active-member';
  const { cookie } = await register(call, await invite(call, admin), username);
  assert.ok(cookie);
  const members = async () => (await call('/admin/members', { cookie: admin })).data;
  const member = async () => required((await members()).find(row => row.username === username));
  const { id: memberId } = await member();
  const markActive = ({ headers, ...options }: Omit<RequestOptions<'POST'>, 'method'> = {}) =>
    call('/auth/activity', { method: 'POST', ...options, headers: { 'X-Activity-Member-Id': String(memberId), ...headers } });

  const db = await openDatabase(path);
  try {
    // A session that predates the migration has a sign-in time only.
    await db.run(tx => tx.query('UPDATE members SET last_active_at = NULL WHERE username = ?', [username]));
  } finally {
    await db.onApplicationShutdown();
  }
  assert.equal((await member()).lastActiveAt, new Date(now).toISOString());
  t.mock.timers.tick(3_600_000);
  assert.equal((await markActive({ cookie })).status, 204);
  const firstActivity = new Date(now + 3_600_000).toISOString();
  assert.equal((await member()).lastActiveAt, firstActivity);
  assert.equal((await member()).lastLoginAt, new Date(now).toISOString());

  t.mock.timers.tick(59_999);
  assert.equal((await markActive({ cookie })).status, 204);
  assert.equal((await member()).lastActiveAt, firstActivity);
  t.mock.timers.tick(1);

  assert.equal((await call('/me', { cookie })).status, 200);
  assert.equal((await call('/chat/threads', { cookie })).status, 200);
  const socket = chatSocket(t, call, cookie, { Origin: call.origin });
  const ready = socketOnce(socket, 'connect', { signal: AbortSignal.timeout(3000) });
  socket.connect();
  await ready;
  await call.chatNotices.publish([null, null, 0]);
  assert.equal((await markActive()).status, 401);
  assert.equal((await markActive({ cookie, headers: { Origin: 'https://other.example' } })).status, 403);
  const operator = required((await members()).find(row => row.username === 'crew-admin'));
  assert.equal((await markActive({ cookie, headers: { 'X-Activity-Member-Id': String(operator.id) } })).status, 409);
  assert.equal((await member()).lastActiveAt, firstActivity);

  assert.equal((await markActive({ cookie, body: { memberId: operator.id, lastActiveAt: 0 } })).status, 204);
  const latestActivity = new Date(now + 3_660_000).toISOString();
  assert.equal((await member()).lastActiveAt, latestActivity);
  assert.equal(required((await members()).find(row => row.id === operator.id)).lastActiveAt, new Date(now).toISOString());

  assert.equal((await call('/auth/logout', { method: 'POST', cookie })).status, 204);
  t.mock.timers.tick(60_000);
  assert.equal((await markActive({ cookie })).status, 401);
  assert.equal((await member()).lastActiveAt, latestActivity);
});

test('admin users list reports current saved schedule status without exposing availability', async t => {
  const now = new Date('2026-11-01T12:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, admin } = await fixture(t);
  const peer = await register(call, await invite(call, admin), 'no-schedule');
  assert.equal(peer.status, 204);
  assert.equal((await call('/admin/members', { cookie: peer.cookie })).status, 403);

  async function checkSchedule(scheduleSet: boolean) {
    const response = await call('/admin/members', { cookie: admin });
    assert.equal(response.status, 200);
    const users = response.data as unknown as { username: string; scheduleSet: boolean; hasSobrietyDate: boolean; hasPhone: boolean; hasEmail: boolean }[];
    assert.deepEqual(users.map(user => [user.username, user.scheduleSet, user.hasSobrietyDate, user.hasPhone, user.hasEmail]), [
      ['crew-admin', scheduleSet, false, false, false], ['no-schedule', false, false, false, false],
    ]);
    const user = required(users[0]);
    assert.ok(!('weekly_availability' in user) && !('weekly' in user) && !('windows' in user));
    assert.ok(!('sobrietyDate' in user) && !('phone' in user) && !('email' in user));
  }

  async function saveSchedule(windows: UtcWindow[], weekly: unknown[] = []) {
    assert.equal((await call('/me/availability', { method: 'PUT', cookie: admin, body: { windows, weekly } })).status, 204);
  }

  await checkSchedule(false);
  await saveSchedule([{ start: '2026-11-01T11:00:00Z', end: now.toISOString() }]);
  await checkSchedule(false);
  await saveSchedule([{ start: '2026-11-01T13:00:00Z', end: '2026-11-01T14:00:00Z' }]);
  await checkSchedule(true);
  t.mock.timers.tick(90 * minute);
  await checkSchedule(true);
  t.mock.timers.tick(30 * minute);
  await checkSchedule(false);
  await saveSchedule([], [{ days: [0], start: '08:00', end: '10:00', exceptions: [
    { date: '2026-11-01', start: null, end: null },
  ] }]);
  await checkSchedule(true);
  await saveSchedule([]);
  await checkSchedule(false);

  assert.equal((await call('/me', { method: 'PATCH', cookie: peer.cookie, body: {
    sobrietyDate: '2024-01-02', phone: '415-555-0106', email: 'private@example.com',
  } })).status, 200);
  const contactStatus = required(((await call('/admin/members', { cookie: admin })).data as unknown as { username: string; hasSobrietyDate: boolean; hasPhone: boolean; hasEmail: boolean }[]).find(user => user.username === 'no-schedule'));
  assert.deepEqual([contactStatus.hasSobrietyDate, contactStatus.hasPhone, contactStatus.hasEmail], [true, true, true]);
  assert.ok(!('sobrietyDate' in contactStatus) && !('phone' in contactStatus) && !('email' in contactStatus));
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer.cookie, body: {
    sobrietyDate: null, phone: '', email: '',
  } })).status, 200);
  const clearedStatus = required(((await call('/admin/members', { cookie: admin })).data as unknown as { username: string; hasSobrietyDate: boolean; hasPhone: boolean; hasEmail: boolean }[]).find(user => user.username === 'no-schedule'));
  assert.deepEqual([clearedStatus.hasSobrietyDate, clearedStatus.hasPhone, clearedStatus.hasEmail], [false, false, false]);
});

test('admins can create ordinary members without an invitation or session', async t => {
  const { call, admin } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'crew-peer')).cookie;
  const beforeLinks = (await call('/admin/links', { cookie: admin })).data;
  const body = { username: 'manual-user', password: 'manual-test-password' };
  const valid = { ...body, displayName: '  Manual Member  ' };
  const create = (cookie?: Session, payload: unknown = valid) => call('/admin/members', { method: 'POST', cookie, body: payload });
  assert.equal((await create()).status, 401);
  assert.equal((await create(peer)).status, 403);
  for (const displayName of [undefined, ' \t ', 'a'.repeat(81), 42]) {
    const rejected = await create(admin, { ...valid, displayName });
    assert.equal(rejected.status, 400);
    assert.match(errorMessage(rejected.data), /^Display name/);
  }
  assert.equal((await create(admin, { ...valid, username: 'bad name' })).status, 400);
  assert.equal((await create(admin, { ...valid, password: 'short' })).status, 400);
  assert.equal((await create(admin, { ...valid, isAdmin: true })).status, 400);
  assert.equal((await create(admin, { ...valid, username: 'DyLaNh' })).status, 409);
  const result = await create(admin);
  assert.equal(result.status, 201);
  assert.equal(result.cookie, undefined);
  assert.equal(result.data.username, 'manual-user');
  assert.equal((await create(admin, { ...valid, username: 'MANUAL-USER' })).status, 409);
  assert.deepEqual((await call('/admin/links', { cookie: admin })).data, beforeLinks);
  assert.equal((await call('/me', { cookie: admin })).status, 200);
  const login = await call('/auth/login', { method: 'POST', body: { ...body, deviceTimeZone: 'Asia/Tokyo' } });
  assert.equal(login.status, 204);
  const member = (await call('/me', { cookie: login.cookie })).data;
  assert.equal(member.username, body.username);
  assert.equal(member.displayName, 'Manual Member');
  assert.equal(member.homeTimeZone, 'Asia/Tokyo');
  assert.equal(member.isAdmin, false);
  const { data: crew } = await call('/crew', { cookie: peer });
  assert.deepEqual(crew.find(person => person.id === member.id), {
    id: member.id, displayName: 'Manual Member', phone: null, email: null, availableToChat: false, photoUrl: null,
    mentionHandle: 'manual-member',
  });
  assert.equal((await call('/admin/members', { cookie: login.cookie })).status, 403);
});

async function rootFixture(t: TestContext, password = 'root-test-password') {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-reset-'));
  const path = join(directory, 'test.sqlite');
  const verifierPath = join(directory, 'root.verifier');
  const verifier = await hashPassword(password);
  await writeFile(verifierPath, verifier);
  const db = await openDatabase(path);
  try { await bootstrapAdmin(db, adminCredentials.username, adminCredentials.password); }
  finally { await db.onApplicationShutdown(); }
  const call = await start(t, path, directory, verifierPath);
  const admin = (await call('/auth/login', { method: 'POST', body: adminCredentials })).cookie;
  return { call, admin, path, verifierPath, verifier };
}

test('only admins can schedule setup for an active member and only the member can start it', async t => {
  const { call, admin } = await fixture(t);
  const credentials = { username: 'setup-peer', password: peerPassword };
  const created = await call('/admin/members', {
    method: 'POST', cookie: admin, body: { ...credentials, displayName: 'Setup Peer' },
  });
  assert.equal(created.status, 201);
  const login = await call('/auth/login', { method: 'POST', body: credentials });
  assert.equal(login.status, 204);
  const me = (method = 'GET', body?: unknown) => call('/me', { method, body, cookie: login.cookie });
  const { id } = (await me()).data;
  const schedule = (cookie?: Session) => call(`/admin/members/${id}/setup`, { method: 'POST', cookie });

  assert.equal((await schedule(admin)).status, 204);
  assert.equal((await schedule()).status, 401);
  assert.equal((await schedule(login.cookie)).status, 403);
  assert.equal((await me('PATCH', { setupStep: 0, aboutMe: 'Still here' })).status, 200);
  assert.equal((await me()).data.setupOnNextOpen, true);
  assert.equal((await me()).data.setupStep, 0);

  const start = () => call('/me/setup/start', { method: 'POST', cookie: login.cookie });
  assert.equal((await call('/me/setup/start', { method: 'POST' })).status, 401);
  const { status, data } = await start();
  assert.equal(status, 200);
  assert.equal(data.setupOnNextOpen, false);
  assert.equal(data.setupStep, 1);
  assert.equal(data.aboutMe, 'Still here');
  assert.equal((await me('PATCH', { setupStep: 1, setupAtCrewCode: true })).data.setupAtCrewCode, true);
  assert.equal((await schedule(admin)).status, 204);
  assert.equal((await start()).data.setupAtCrewCode, false);
  assert.equal((await me('PATCH', { setupStep: 5 })).status, 200);
  assert.equal((await start()).data.setupStep, 5);
  const notifications = await me('PATCH', { setupStep: 8 });
  assert.equal(notifications.status, 200);
  assert.equal(notifications.data.setupAtCrewCode, false);
  assert.equal((await start()).data.setupStep, 8);
  assert.equal((await me('PATCH', { setupStep: 0 })).data.setupStep, 0);

  assert.equal((await call(`/admin/members/${id}`, { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await schedule(admin)).status, 409);
});

test('members can delete only their own account with their current password', async t => {
  const { call, admin, path } = await rootFixture(t);
  const { cookie: root } = await call('/auth/login', { method: 'POST', body: { username: 'dylanh', password: 'root-test-password' } });
  const { cookie: member } = await register(call, await invite(call, admin), 'self-delete');
  const secondSession = (await call('/auth/login', { method: 'POST', body: { username: 'self-delete', password: peerPassword } })).cookie;
  const remove = (cookie: Session, currentPassword: string) => call('/me', { method: 'DELETE', cookie, body: { currentPassword } });
  assert.equal((await remove(undefined, peerPassword)).status, 401);
  assert.equal((await remove(root, 'root-test-password')).status, 403);
  assert.equal((await call('/me', { method: 'DELETE', cookie: member, body: { currentPassword: peerPassword, id: 1 } })).status, 400);
  assert.equal((await remove(member, 'wrong')).status, 403);
  assert.equal((await call('/me', { cookie: member })).status, 200);
  const me = await call('/me', { cookie: member });
  const memberId = me.data.id;
  const db = await openDatabase(path);
  try {
    await db.run(async tx => {
      await tx.query(`INSERT INTO member_availability(member_id, start, end) VALUES (?, 1, 2)`, [memberId]);
      await tx.query(`INSERT INTO chat_messages(sender_id, client_id, member_low, member_high, body, created_at)
        VALUES (?, 'self-crew', NULL, NULL, 'Self crew', 1), (?, 'self-dm', ?, ?, 'Other DM', 1)`,
      [memberId, 1, 1, memberId]);
      await tx.query(`CREATE TRIGGER block_self_deletion BEFORE DELETE ON members WHEN OLD.id = ${memberId}
        BEGIN SELECT RAISE(ABORT, 'test rollback'); END`);
    });
    assert.equal((await remove(member, 'wrong')).status, 403);
    const before = await db.run(tx => tx.query<{ count: number }[]>("SELECT count(*) AS count FROM chat_messages WHERE client_id IN ('self-crew', 'self-dm')"));
    assert.equal(before[0].count, 2);
    assert.equal((await remove(member, peerPassword)).status, 500);
    assert.equal((await call('/me', { cookie: member })).status, 200);
    const retained = await db.run(tx => tx.query<{ count: number }[]>('SELECT count(*) AS count FROM member_availability WHERE member_id = ?', [memberId]));
    assert.equal(retained[0].count, 1);
    await db.run(tx => tx.query('DROP TRIGGER block_self_deletion'));
  } finally { await db.onApplicationShutdown(); }
  const deleted = await remove(member, peerPassword);
  assert.equal(deleted.status, 204);
  assert.match(deleted.headers.get('set-cookie') ?? '', /Max-Age=0|Expires=/);
  assert.equal((await call('/me', { cookie: member })).status, 401);
  assert.equal((await call('/me', { cookie: secondSession })).status, 401);
  assert.equal((await call('/auth/login', { method: 'POST', body: { username: 'self-delete', password: peerPassword } })).status, 401);
  assert.equal((await call('/me', { cookie: admin })).status, 200);
  const reopened = await openDatabase(path);
  try {
    const messages = await reopened.run(tx => tx.query<{ body: string }[]>("SELECT body FROM chat_messages WHERE client_id IN ('self-crew', 'self-dm')"));
    assert.deepEqual(messages, []);
  } finally { await reopened.onApplicationShutdown(); }
});

test('ordinary administrators can delete their own account', async t => {
  const { call, admin } = await rootFixture(t);
  assert.equal((await call('/me', { method: 'DELETE', cookie: admin, body: { currentPassword: adminCredentials.password } })).status, 204);
  assert.equal((await call('/me', { cookie: admin })).status, 401);
  assert.equal((await call('/auth/login', { method: 'POST', body: { username: 'dylanh', password: 'root-test-password' } })).status, 204);
});

test('permanent member deletion is root-only and removes linked data atomically', async t => {
  const { call, admin, path } = await rootFixture(t);
  const { cookie: root } = await call('/auth/login', {
    method: 'POST', body: { username: 'dylanh', password: 'root-test-password' },
  });
  const { cookie: alex } = await register(call, await invite(call, admin), 'alexr');
  assert.equal((await call('/me', { method: 'PATCH', cookie: alex, body: { displayName: 'Alex' } })).status, 200);
  const { cookie: inactive } = await register(call, await invite(call, root), 'inactive-peer');
  const { data: members } = await call('/admin/members', { cookie: root });
  const memberId = (username: string) => required(members.find(member => member.username === username)).id;
  const [alexId, adminId, rootId, inactiveId] = ['alexr', 'crew-admin', 'dylanh', 'inactive-peer'].map(memberId);
  const remove = (cookie?: Session, id: number | string = alexId, headers?: Record<string, string>) => call(`/admin/members/${id}`, { method: 'DELETE', cookie, headers });

  assert.equal((await remove()).status, 401);
  assert.equal((await remove(alex)).status, 403);
  assert.equal((await remove(admin)).status, 403);
  assert.equal((await remove(root, rootId)).status, 403);
  assert.equal((await remove(root, 999)).status, 404);
  assert.equal((await remove(root, 'invalid')).status, 400);
  assert.equal((await remove(root, alexId, { Origin: 'https://foreign.example' })).status, 403);
  assert.equal((await call(`/admin/members/${inactiveId}`, {
    method: 'PATCH', cookie: admin, body: { active: false },
  })).status, 200);

  const db = await openDatabase(path);
  try {
    const read = (sql: string) => db.run(connection => connection.query<{ id: number; member_id: number; body: string; field: string; token_hash: string; used_by: number | null }[]>(sql));
    await db.run(sql => sql.transaction(async tx => {
      for (const member of [alexId, adminId]) {
        await tx.query("INSERT INTO member_photos(member_id, version, jpeg) VALUES (?, 'v1', X'FF')", [member]);
        await tx.query('INSERT INTO member_availability(member_id, start, end) VALUES (?, 1, 2)', [member]);
      }
      await tx.query(`INSERT INTO meetups(id, title, start_date, end_date, duration_minutes, organizer_id)
        VALUES (1, 'Hosted by Alex', '2026-12-01', '2026-12-01', 60, ?),
               (2, 'Hosted by admin', '2026-12-01', '2026-12-01', 60, ?)`, [alexId, adminId]);
      await tx.query(`INSERT INTO meetup_rsvps(meetup_id, proposal_version, member_id, answer)
        VALUES (1, 1, ?, 'yes'), (2, 1, ?, 'yes'), (2, 1, ?, 'maybe')`, [adminId, alexId, rootId]);
      await tx.query(`INSERT INTO member_contact_grants(owner_id, field, member_id)
        VALUES (?, 'phone', ?), (?, 'phone', ?), (?, 'email', ?)`,
      [alexId, adminId, adminId, alexId, adminId, rootId]);
      await tx.query(`INSERT INTO chat_messages(sender_id, client_id, member_low, member_high, body, created_at)
        VALUES (?, 'group-a', NULL, NULL, 'Alex group', 1), (?, 'group-b', NULL, NULL, 'Admin group', 1),
               (?, 'dm-a', ?, ?, 'To Alex', 1), (?, 'dm-b', ?, ?, 'From Alex', 1),
               (?, 'dm-c', ?, ?, 'Unrelated DM', 1)`,
      [alexId, adminId, adminId, adminId, alexId, alexId, adminId, alexId, adminId, adminId, rootId]);
      await tx.query(`INSERT INTO access_links(token_hash, kind, target_id, created_by, created_at, expires_at)
        VALUES ('keep', 'invite', NULL, ?, 1, 2), ('alex-invite', 'invite', NULL, ?, 1, 2),
               ('alex-reset', 'reset', ?, ?, 1, 2)`, [adminId, alexId, alexId, adminId]);
      await tx.query(`CREATE TRIGGER block_alex_deletion BEFORE DELETE ON members WHEN OLD.id = ${alexId}
        BEGIN SELECT RAISE(ABORT, 'test deletion rollback'); END`);
    }));
    const tables = ['members', 'member_photos', 'member_availability', 'meetups', 'meetup_rsvps', 'chat_messages',
      'member_contact_grants', 'access_links', 'sessions'];
    const snapshot = () => Promise.all(tables.map(table => read('SELECT * FROM ' + table)));
    const crew = '/chat/crew/messages';
    const mention = await call(crew, { method: 'POST', cookie: admin, body: { body: 'Hi @alex', clientId: 'mention-alex' } });
    assert.equal(mention.status, 201);
    assert.deepEqual(mention.data.mentions, [{ start: 3, end: 8, memberId: alexId }]);
    const before = await snapshot();
    assert.equal((await remove(root)).status, 500);
    assert.deepEqual(await snapshot(), before);
    await read('DROP TRIGGER block_alex_deletion');

    assert.equal((await remove(root)).status, 204);
    assert.equal((await call('/me', { cookie: alex })).status, 401);
    assert.equal((await call('/auth/login', { method: 'POST', body: { username: 'alexr', password: peerPassword } })).status, 401);
    assert.equal((await call(`/crew/${alexId}`, { cookie: root })).status, 404);
    assert.equal((await call(`/chat/dm/${alexId}/messages`, { cookie: admin })).status, 404);
    assert.deepEqual(await snapshot(), [
      before[0].filter(row => row.id !== alexId),
      before[1].filter(row => row.member_id === adminId),
      before[2].filter(row => row.member_id === adminId),
      before[3].filter(row => row.id === 2),
      before[4].filter(row => row.member_id === rootId),
      before[5].filter(row => ['Admin group', 'Unrelated DM', 'Hi @alex'].includes(row.body)),
      before[6].filter(row => row.field === 'email'),
      before[7].filter(row => row.token_hash === 'keep' || row.used_by === inactiveId),
      before[8].filter(row => row.member_id !== alexId),
    ]);
    assert.deepEqual(await read('PRAGMA foreign_key_check'), []);
    assert.deepEqual((await call(`${crew}?from=${mention.data.id}`, { cookie: admin })).data, [mention.data]);
    const afterDeletion = await call(crew, { method: 'POST', cookie: admin, body: { body: 'Hi @alex', clientId: 'deleted-alex' } });
    assert.deepEqual(afterDeletion.data.mentions, []);
    const removedLinkId = required(before[7].find(link => link.token_hash === 'alex-reset')).id;
    const replacementLink = await invite(call, admin);
    assert.equal((await call(`/admin/links/${removedLinkId}`, { cookie: admin, method: 'DELETE' })).status, 404);
    assert.equal((await call(`/links/${replacementLink}`)).status, 200);
    assert.equal((await remove(root, inactiveId)).status, 204);
    assert.equal((await call('/me', { cookie: inactive })).status, 401);
    assert.deepEqual((await call('/admin/members', { cookie: root })).data.map(member => member.username),
      ['crew-admin', 'dylanh']);
    const { cookie: newMember } = await register(call, await invite(call, root), 'new-member');
    assert.ok((await call('/me', { cookie: newMember })).data.id > inactiveId);
    assert.equal((await remove(root, inactiveId)).status, 404);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('upgrading the admin ID sequences preserves accounts and linked records', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-member-id-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, 'test.sqlite');
  const migrations = Object.values(migrationTypes);
  const legacy = await new DataSource({
    type: 'better-sqlite3',
    database,
    migrationsRun: true,
    migrations: migrations.filter(migration => Number(migration.name.slice(-13)) <= 1760000000012),
  }).initialize();
  const tables = ['members', 'sessions', 'access_links', 'member_availability', 'member_photos', 'meetups',
    'meetup_rsvps', 'member_contact_grants', 'chat_messages'];
  const snapshot = (db: InstanceType<typeof DataSource> | EntityManager) => Promise.all(tables.map(table => db.query<Record<string, unknown>[]>('SELECT * FROM ' + table)));
  let before;
  try {
    await legacy.query(`INSERT INTO members(id, username, password_hash, display_name, is_admin, root_credential_id)
      VALUES (1, 'dylanh', '', 'Root', 1, 'operator'), (10, 'AlexR', 'peer-hash', 'Alex', 0, NULL)`);
    await legacy.query("UPDATE members SET phone_audience = 'selected', about_me = 'About Alex' WHERE id = 10");
    await legacy.query("INSERT INTO sessions VALUES ('alex-session', 10, 100)");
    await legacy.query(`INSERT INTO access_links(token_hash, kind, target_id, created_by, created_at, expires_at)
      VALUES ('alex-link', 'reset', 10, 1, 1, 100)`);
    await legacy.query('INSERT INTO member_availability(member_id, start, end) VALUES (10, 1, 2)');
    await legacy.query("INSERT INTO member_photos(member_id, jpeg, version) VALUES (10, X'FF', 'v1')");
    await legacy.query(`INSERT INTO meetups(id, title, start_date, end_date, duration_minutes, organizer_id)
      VALUES (30, 'Alex meetup', '2026-12-01', '2026-12-01', 60, 10)`);
    await legacy.query("INSERT INTO meetup_rsvps VALUES (30, 0, 1, 'yes')");
    await legacy.query("INSERT INTO member_contact_grants VALUES (10, 'phone', 1)");
    await legacy.query(`INSERT INTO chat_messages(sender_id, client_id, member_low, member_high, body, created_at)
      VALUES (10, 'alex-message', 1, 10, 'Private conversation', 1)`);
    // SQLite quotes names when a table was previously renamed.
    await legacy.query('ALTER TABLE members RENAME TO prior_members');
    await legacy.query('ALTER TABLE prior_members RENAME TO members');
    before = await snapshot(legacy);
  } finally {
    await legacy.destroy();
  }

  const upgraded = await openDatabase(database);
  try {
    await upgraded.run(async db => {
      const [legacyMembers, sessions, links, availability, photos, meetups, rsvps, grants, legacyMessages] = before;
      const expectedMembers = legacyMembers.map(member => ({
        ...member, setup_required: 0, setup_step: 0, setup_skipped_free_time: 0, setup_name_pending: 0,
        setup_on_next_open: 0, setup_at_crew_code: 0, last_active_at: null, mention_handle: member.id === 1 ? 'root' : 'alex',
        notification_prompt_at: null, home_time_zone: legacyTimeZone, chat_read_baseline: 1,
        accepted_terms_version: null, terms_accepted_at: null, google_sub: null,
        sobriety_date: null, show_sobriety_date: 1, celebrate_sobriety_milestones: 1, show_meetup_attendance: 1,
      }));
      const expectedMessages = legacyMessages.map(message => ({
        ...message, edited_at: null, deleted_at: null, deleted_by_name: null, original_body_hash: null, kind: 'message',
        mentions_json: '[]', photo_hash: null, reaction_revision: 0, reply_to_id: null, shared_meetup_id: null, announcement: 0,
        sobriety_milestone_day: null, shared_spontaneous_id: null, shared_meetup_photo_id: null, shared_photo_meetup_id: null,
      }));
      const expectedMeetups = meetups.map(meetup => ({
        ...meetup, planning_time_zone: legacyTimeZone, meetup_type: 'inPerson', daily_room_name: null, daily_room_url: null,
        series_id: null, series_ordinal: null, series_adjusted: 0,
        photos_open: 0, welcome_note: null, created_at: null, meeting_address: null,
      }));
      assert.deepEqual(await snapshot(db),
        [expectedMembers, sessions, links, availability, photos, expectedMeetups,
          rsvps.map(rsvp => ({ ...rsvp, chat_notice_due_at: null, accepted_at: null })), grants, expectedMessages]);
      assert.deepEqual(await db.query('PRAGMA foreign_keys'), [{ foreign_keys: 1 }]);
      assert.deepEqual(await db.query('PRAGMA foreign_key_check'), []);
      await assert.rejects(db.query("INSERT INTO members(username, password_hash, display_name) VALUES ('alexr', '', 'Duplicate')"),
        /UNIQUE constraint/);
      const [next] = await db.query(`INSERT INTO members(username, password_hash, display_name)
        VALUES ('new-member', '', 'New') RETURNING id`);
      assert.ok(next.id > 10);
      assert.deepEqual(await db.query('SELECT chat_read_baseline FROM members WHERE id = ?', [next.id]), [{ chat_read_baseline: 1 }]);
      await db.query('DELETE FROM members WHERE id = ?', [next.id]);
      const [later] = await db.query(`INSERT INTO members(username, password_hash, display_name)
        VALUES ('later-member', '', 'Later') RETURNING id`);
      assert.ok(later.id > next.id);
    });
  } finally {
    await upgraded.onApplicationShutdown();
  }
  const rollback = await new DataSource({ type: 'better-sqlite3', database, migrations }).initialize();
  try {
    const sequences = () => rollback.query("SELECT * FROM sqlite_sequence WHERE name IN ('members', 'access_links') ORDER BY name");
    const beforeRollback = await sequences();
    await undoMigrationsFrom(rollback, 1760000000013);
    assert.deepEqual(await rollback.query('SELECT * FROM chat_messages'), before.at(-1));
    assert.deepEqual(await sequences(), beforeRollback);
    await rollback.runMigrations();
    assert.deepEqual(await sequences(), beforeRollback);
  } finally {
    await rollback.destroy();
  }
});

test('upgrading chat and released databases applies only their missing migrations', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-branch-upgrade-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const chat = 'ChatMessageActions1760000000015';
  const setup = 'MemberSetupOnNextOpen1760000000015';
  const push = 'PushNotifications1760000000015';
  const crewCode = 'MemberSetupCrewCode1760000000016';
  const notificationSetup = 'MemberNotificationSetup1760000000016';
  const joinNotices = 'ChatJoinNotices1760000000017';
  const activity = 'AdminActivity1760000000018';
  const virtualMeetups = 'VirtualMeetups1760000000019';
  const mentions = 'ChatMentions1760000000019';
  const lastActive = 'MemberLastActive1760000000019';
  const photos = 'ChatPhotos1760000000020';
  const reactions = 'ChatReactions1760000000020';
  const released = [setup, chat, push, crewCode, notificationSetup];
  const activityRelease = [...released, joinNotices, activity];
  const masterMigrations = [...activityRelease, mentions, lastActive, photos, reactions, 'NotificationReminders1760000000021'];
  const legacyReminders = 'MemberReminders1760000000019';
  const reminders = 'MemberReminders1760000000022';
  const recent = [...masterMigrations, reminders];
  const scheduleTimeZones = 'ScheduleTimeZones1760000000023';
  const scheduleRelease = [...recent, scheduleTimeZones];
  const chatRepliesRelease = [...scheduleRelease, 'ChatReplies1760000000024'];
  const chatDetails = 'ChatConversationDetails1760000000024';
  const checkinZones = 'DeviceCheckinTimeZones1760000000025';
  const preview = [...scheduleRelease, chatDetails];
  const deviceCheckinRelease = [...chatRepliesRelease, checkinZones];
  const masterRelease = [...chatRepliesRelease, chatDetails, checkinZones];
  const featurePreview = [...activityRelease, virtualMeetups];
  const boundariesRelease = [...featurePreview, ...masterRelease.slice(activityRelease.length), 'MemberBoundaries1760000000026'];
  const nativePush = 'NativePush1760000000026';
  const deviceTiming = 'DeviceNotificationTiming1760000000027';
  const chatPolls = 'ChatPolls1760000000028';
  const timingRelease = [...boundariesRelease, deviceTiming];
  const androidPreview = [...boundariesRelease.slice(0, -1), nativePush];
  const chatAnnouncements = 'ChatAnnouncements1760000000028';
  const pollVisibility = 'ChatPollResultVisibility1760000000029';
  const announcementRelease = [...timingRelease, chatAnnouncements];
  const androidTiming = [...boundariesRelease, nativePush, deviceTiming];
  const androidRelease = [...androidTiming, chatAnnouncements];
  const pollsRelease = [...timingRelease, chatPolls];
  const pollVisibilityRelease = [...pollsRelease, pollVisibility];
  const pollsAndAnnouncementsRelease = [...pollsRelease, chatAnnouncements, pollVisibility];
  const combinedRelease = [...androidTiming, chatPolls, chatAnnouncements, pollVisibility];
  const sobrietyRelease = [...combinedRelease, 'SobrietyMilestones1760000000030'];
  const privacyRelease = [...sobrietyRelease, 'MeetupAttendancePrivacy1760000000031'];
  const availabilityRelease = [...privacyRelease, 'MemberAvailabilityExceptions1760000000032'];
  const attendanceRelease = [...availabilityRelease, 'ChatAttendanceNotices1760000000033'];
  const activityIdeas = 'ActivityIdeas1760000000034';
  const meetupFeedback = 'MeetupFeedback1760000000034';
  const photoMigration = 'MeetupPhotos1760000000034';
  const photoReports = 'MeetupPhotoReports1760000000035';
  const spontaneousInvitations = 'SpontaneousInvitations1760000000034';
  const meetupSeries = 'MeetupSeries1760000000034';
  const meetupWelcome = 'MeetupWelcome1760000000035';
  const connectionReminders = 'ConnectionReminders1760000000036';
  const seriesWelcomeNote = 'MeetupSeriesWelcomeNote1760000000036';
  const chatQuickInvites = 'ChatQuickInvites1760000000036';
  const activityIdeasRelease = [...attendanceRelease, activityIdeas];
  const feedbackRelease = [...activityIdeasRelease, meetupFeedback];
  const quickInviteRelease = [...feedbackRelease, spontaneousInvitations];
  const quickInviteWelcomeRelease = [...quickInviteRelease, meetupWelcome];
  const welcomeRelease = [...feedbackRelease, meetupWelcome];
  const photoPreview = [...attendanceRelease, photoMigration];
  const photoReportsPreview = [...photoPreview, photoReports];
  const integratedPreview = [...photoReportsPreview, activityIdeas, meetupFeedback];
  const welcomePhotoPreview = [...integratedPreview, meetupWelcome];
  const featureRelease = [...feedbackRelease, photoMigration, photoReports, meetupWelcome, connectionReminders];
  const seriesRelease = [...feedbackRelease, meetupSeries, meetupWelcome, seriesWelcomeNote];
  const seriesAndConnectionRelease = [...feedbackRelease, meetupSeries, meetupWelcome, connectionReminders, seriesWelcomeNote];
  const preVirtualQuickInvites = [...quickInviteRelease, meetupSeries, meetupWelcome, connectionReminders, seriesWelcomeNote, chatQuickInvites];
  const featureHead = [...feedbackRelease, photoMigration, meetupSeries, photoReports, meetupWelcome, connectionReminders, seriesWelcomeNote];
  const masterFinalMigrations = ['VirtualQuickInvites1760000000037', 'HomeActivity1760000000038',
    'MemberTerms1760000000039', 'SoberDateReminders1760000000040'];
  const masterBeforeDailyTips = [...preVirtualQuickInvites, ...masterFinalMigrations];
  const dailyTips = 'ChatDailyTips1760000000041';
  const masterHead = [...masterBeforeDailyTips, dailyTips];
  const mergedBeforePhotoCards = [...quickInviteRelease, photoMigration, meetupSeries, photoReports,
    meetupWelcome, connectionReminders, seriesWelcomeNote, chatQuickInvites, ...masterFinalMigrations];
  const photoCards = 'ChatMeetupPhotos1760000000041';
  const photoHead = [...mergedBeforePhotoCards, photoCards];
  const beforeLocationAddress = [...photoHead, dailyTips];
  const beforeQuickInviteAddress = [...beforeLocationAddress, 'MeetupLocationAddress1760000000042'];
  const quickInviteAddress = 'QuickInviteLocationAddress1760000000043';
  const beforeGoogleIdentity = [...beforeQuickInviteAddress, quickInviteAddress];
  const googlePreview = [...beforeQuickInviteAddress, 'MemberGoogleIdentity1760000000043'];
  const beforeSeriesFrequency = [...beforeGoogleIdentity, 'MemberGoogleIdentity1760000000043'];
  const seriesFrequency = 'MeetupSeriesFrequency1760000000044';
  const beforeDailyRoundups = [...beforeSeriesFrequency, seriesFrequency];
  const dailyRoundups = 'ChatDailyRoundups1760000000045';
  const beforeLazySeries = [...beforeDailyRoundups, dailyRoundups];
  const beforeRoundupEditions = [...beforeLazySeries, 'LazyMeetupSeries1760000000046'];
  const beforeRoundupSnapshots = [...beforeRoundupEditions, 'ChatRoundupEditions1760000000047'];
  const beforeHomeChanges = [...beforeRoundupSnapshots, 'ChatRoundupSnapshots1760000000048'];
  const beforeRoundupUpcoming = [...beforeHomeChanges, 'HomeMeetupChangeDetails1760000000049'];
  const beforeClosedChat = [...beforeRoundupUpcoming, 'ChatRoundupUpcoming1760000000050'];
  const current = [...beforeClosedChat, 'ChatClosedConversations1760000000051'];
  const migrations = Object.values(migrationTypes);
  for (const [caseIndex, applied] of [[chat], [setup], [setup, chat, crewCode], [setup, push, crewCode, notificationSetup],
    released, [...released, joinNotices], [...released, joinNotices, activity], [...released, joinNotices, activity, mentions],
    [...released, joinNotices, activity, mentions, photos], [...released, joinNotices, activity, reactions],
    [...released, joinNotices, activity, mentions, photos, reactions], [...released, joinNotices, activity, lastActive], masterMigrations.slice(0, -1), masterMigrations,
    recent, scheduleRelease, chatRepliesRelease, preview, deviceCheckinRelease, masterRelease, featurePreview,
    boundariesRelease, timingRelease, announcementRelease, androidPreview, androidTiming, androidRelease,
    pollsRelease, pollVisibilityRelease, pollsAndAnnouncementsRelease, combinedRelease, sobrietyRelease,
    privacyRelease, availabilityRelease, attendanceRelease,
    activityIdeasRelease, [...attendanceRelease, meetupFeedback], [...attendanceRelease, meetupSeries],
    feedbackRelease, [...feedbackRelease, meetupSeries], welcomeRelease, [...feedbackRelease, connectionReminders],
    [...feedbackRelease, meetupSeries, meetupWelcome], [...welcomeRelease, connectionReminders], seriesRelease, seriesAndConnectionRelease,
    [...attendanceRelease, spontaneousInvitations], quickInviteRelease, quickInviteWelcomeRelease,
    [...quickInviteWelcomeRelease, chatQuickInvites], preVirtualQuickInvites, masterBeforeDailyTips, masterHead,
    photoPreview, photoReportsPreview, integratedPreview, welcomePhotoPreview, featureRelease, featureHead, mergedBeforePhotoCards, photoHead,
    beforeLocationAddress, beforeQuickInviteAddress, beforeGoogleIdentity, googlePreview, beforeSeriesFrequency, beforeDailyRoundups,
    beforeLazySeries, beforeRoundupEditions, beforeRoundupSnapshots, beforeHomeChanges, beforeRoundupUpcoming,
    beforeClosedChat, current, [...activityRelease, legacyReminders]].entries()) {
    const missing = current.filter(name => !applied.includes(name));
    const hasDailyTips = applied.includes(dailyTips);
    const hasDailyRoundups = applied.includes(dailyRoundups);
    const hasLegacyReminders = applied.includes(legacyReminders);
    const hasMeetupSeries = applied.includes(meetupSeries);
    const hasWelcome = applied.includes(meetupWelcome);
    const hostReplied = applied === beforeSeriesFrequency || applied.includes(seriesFrequency);
    const implicitSeriesHost = hasMeetupSeries && !hostReplied;
    const hasConnectionReminders = applied.includes(connectionReminders);
    const hasPreviewOrder = applied === integratedPreview || applied === welcomePhotoPreview;
    const initial = hasPreviewOrder ? photoReportsPreview : applied;
    class PreviewMemberReminders extends migrationTypes.MemberReminders1760000000022 { name = legacyReminders; }
    const database = join(directory, caseIndex + '-' + applied.at(-1) + '.sqlite');
    const branch = await new DataSource({
      type: 'better-sqlite3', database, migrationsRun: true,
      migrations: [
        ...migrations.filter(migration => !current.includes(migration.name) || initial.includes(migration.name)),
        ...(hasLegacyReminders ? [PreviewMemberReminders] : []),
      ],
    }).initialize();
    try {
      await branch.query("INSERT INTO members(id, username, password_hash, display_name) VALUES (1, 'member', '', 'Member')");
      await branch.query("INSERT INTO chat_messages(sender_id, client_id, body, created_at) VALUES (1, 'send', 'Message', 1)");
      if (applied.includes(chat)) await branch.query("UPDATE chat_messages SET body = '', deleted_at = 2, deleted_by_name = 'Member'");
      if (hasDailyTips) {
        await branch.query("INSERT INTO chat_daily_tips VALUES (2, '2026-12-05', 1796488200000)");
        await branch.query("UPDATE sqlite_sequence SET seq = 2 WHERE name = 'chat_messages'");
        await branch.query(`INSERT INTO chat_messages(sender_id, client_id, body, created_at, reply_to_id)
          VALUES (1, 'tip-reply', 'Saved tip reply', 1796488200001, 2)`);
      }
      if (hasDailyRoundups) {
        await branch.query(`INSERT INTO chat_daily_roundups(id, roundup_date, created_at, timed_sources, idea_id)
          VALUES (4, '2026-12-06', 1796572800000, '[]', NULL)`);
        await branch.query("UPDATE sqlite_sequence SET seq = 4 WHERE name = 'chat_messages'");
      }
      if (applied === beforeHomeChanges) {
        await branch.query(`INSERT INTO home_meetup_changes (organizer_id, canceled_title, changed_at)
          VALUES (1, 'Saved cancellation', ?)`, [Date.now()]);
        await branch.query('INSERT INTO home_meetup_change_recipients VALUES (1, 1)');
      }
      if (applied.includes(setup)) await branch.query('UPDATE members SET setup_on_next_open = 1');
      if (applied.includes(crewCode)) await branch.query('UPDATE members SET setup_at_crew_code = 1');
      if (applied.includes(push)) await branch.query("INSERT INTO push_identity VALUES (1, 'saved-public-key', 'saved-private-key')");
      if (applied.includes(notificationSetup)) await branch.query('UPDATE members SET setup_step = 8');
      if (applied.includes(lastActive)) await branch.query('UPDATE members SET last_active_at = 123');
      if (applied.includes(scheduleTimeZones)) await branch.query("UPDATE members SET home_time_zone = 'America/Chicago'");
      if (hasMeetupSeries) {
        await branch.query(`INSERT INTO meetup_series(organizer_id, creation_key, creation_hash, title, meeting_spot,
          meetup_type, planning_time_zone, duration_minutes, first_date, anchor_wall, next_ordinal)
          VALUES (1, 'saved-key', 'saved-hash', 'Saved weekly meetup', 'Café, 123 Old Road', 'inPerson', 'Asia/Tokyo', 30, '2026-11-02', 900, 3)`);
      }
      await branch.query(`
        INSERT INTO meetups(id, title, start_date, end_date, duration_minutes, organizer_id, meeting_spot${hasMeetupSeries ? ', series_id, series_ordinal' : ''})
        VALUES (1, 'Existing meetup', '2026-11-02', '2026-11-02', 30, 1, 'Café, 123 Old Road'${hasMeetupSeries ? ', 1, 0' : ''})
      `);
      if (applied.includes(virtualMeetups)) {
        await branch.query(`
          UPDATE meetups SET meetup_type = 'virtual', daily_room_name = 'saved-room',
            daily_room_url = 'https://crew-test.daily.co/saved-room' WHERE id = 1
        `);
      }
      if (applied.includes(scheduleTimeZones)) await branch.query("UPDATE meetups SET planning_time_zone = 'Asia/Tokyo'");
      if (applied.includes(seriesWelcomeNote)) {
        await branch.query("UPDATE meetup_series SET welcome_note = 'Saved series note' WHERE id = 1");
      }
      if (hasLegacyReminders) await branch.query("INSERT INTO member_reminders(id, member_id, kind) VALUES (42, 1, 'schedule')");
      if (applied.includes(photoMigration)) {
        await branch.query('UPDATE meetups SET photos_open = 1 WHERE id = 1');
        await branch.query(`INSERT INTO meetup_photos(id, meetup_id, uploader_id, bytes, created_at, client_id, request_hash)
          VALUES (1, 1, 1, X'0102', 1, 'preview-photo', 'live-hash')`);
        await branch.query(`INSERT INTO meetup_photos(id, meetup_id, uploader_id, created_at, removed_at, client_id, request_hash)
          VALUES (2, 1, 1, 1, 2, 'removed-photo', 'removed-hash')`);
      }
      if (applied.includes(photoReports)) {
        await branch.query(`INSERT INTO message_reports(id, reporter_id, sender_id, source_type, source_id, meetup_id,
          meetup_title, reporter_name, sender_name, is_direct, body, jpeg, reason, sent_at, submitted_at)
          VALUES (1, 1, 1, 'meetup_photo', 2, 1, 'Existing meetup', 'Reporter', 'Member', 0, '', X'0304', 'Saved report', 1, ?)`,
        [Date.now()]);
      }
      // The photo preview recorded both photo migrations before the idea and feedback release.
      if (hasPreviewOrder) {
        branch.migrations.push(new migrationTypes.ActivityIdeas1760000000034(), new migrationTypes.MeetupFeedback1760000000034());
        if (hasWelcome) branch.migrations.push(new migrationTypes.MeetupWelcome1760000000035());
        await branch.runMigrations();
      }
      if (applied.includes(activityIdeas)) {
        await branch.query(`INSERT INTO activity_ideas(id, author_id, title, created_at, expires_at, closed_at, closed_reason, meetup_id)
          VALUES (1, 1, 'Saved idea', 1, 3, 2, 'converted', 1)`);
        await branch.query('INSERT INTO activity_idea_interests VALUES (1, 1)');
      }
      if (applied.includes(meetupFeedback)) {
        await branch.query(`INSERT INTO meetup_feedback VALUES (1, 1, 'Saved feedback', '', 1, 2)`);
      }
      if (hasWelcome || hasConnectionReminders) {
        await branch.query("INSERT INTO members(id, username, password_hash, display_name) VALUES (2, 'guest', '', 'Guest')");
      }
      if (applied.includes(spontaneousInvitations)) {
        await branch.query(`INSERT INTO spontaneous_invitations(organizer_id, client_id, title, location, starts_at, created_at)
          VALUES (1, 'saved-invite', 'Saved quick invite', 'Cafe', 2, 1)`);
        if (applied.includes(quickInviteAddress)) {
          await branch.query("UPDATE spontaneous_invitations SET location_address = '10 Park Avenue' WHERE id = 1");
        }
      }
      if (applied.includes(photoCards)) {
        await branch.query('UPDATE chat_messages SET shared_meetup_photo_id = 1, shared_photo_meetup_id = 1 WHERE id = 1');
        await branch.query(`INSERT INTO message_reports(reporter_id, sender_id, source_type, source_id, reporter_name, sender_name,
          is_direct, body, jpeg, reason, sent_at, submitted_at, shared_meetup_photo_id)
          VALUES (1, 1, 'message', 1, 'Reporter', 'Member', 0, 'Shared a meetup photo', X'0102', 'Chat report', 1, ?, 1)`, [Date.now()]);
      } else if (applied.includes(chatQuickInvites)) {
        await branch.query('UPDATE chat_messages SET shared_spontaneous_id = 1 WHERE id = 1');
      }
      if (applied === masterBeforeDailyTips || applied === masterHead) {
        await branch.query(`INSERT INTO message_reports(reporter_id, sender_id, source_message_id, reporter_name, sender_name,
          is_direct, body, jpeg, reason, sent_at, submitted_at)
          VALUES (1, 1, 1, 'Reporter', 'Member', 0, 'Saved message', X'0506', 'Saved message report', 1, ?)`, [Date.now()]);
      }
      if (hasConnectionReminders) {
        await branch.query("INSERT INTO connection_reminders VALUES (1, 1, 2, 123, 'Saved reminder', 0), (2, 2, 1, 1234, 'Processed reminder', 1)");
      }
      if (hasWelcome) {
        if (hostReplied) await branch.query("INSERT INTO meetup_rsvps(meetup_id, member_id, proposal_version, answer) VALUES (1, 1, 0, 'yes')");
        await branch.query(`INSERT INTO push_jobs(member_id, category, tag, payload, deliver_at, expires_at, available_at)
          VALUES (1, 'reminder', 'meetup-1', '{}', 40, 50, 40)`);
        await branch.query("UPDATE meetups SET welcome_note = 'Saved directions' WHERE id = 1");
        await branch.query('INSERT INTO meetup_welcome_volunteers VALUES (1, 1, 1)');
        await branch.query("INSERT INTO meetup_welcome_requests VALUES (1, 1, 2, 1, 1, 'accepted')");
      } else if (applied === feedbackRelease || applied === integratedPreview) {
        assert.deepEqual(await branch.query("SELECT name FROM pragma_table_info('meetups') WHERE name = 'welcome_note'"), []);
      }
    } finally {
      await branch.destroy();
    }
    const upgraded = await openDatabase(database);
    try {
      await upgraded.run(async db => {
        assert.deepEqual(await db.query('SELECT name FROM migrations WHERE timestamp >= 1760000000015 ORDER BY id'),
          [...applied, ...missing].map(name => ({ name })));
        if (applied === beforeHomeChanges) {
          assert.deepEqual(await db.query(`SELECT c.canceled_title, c.changes_json, r.member_id FROM home_meetup_changes c
            JOIN home_meetup_change_recipients r ON r.change_id = c.id`),
          [{ canceled_title: 'Saved cancellation', changes_json: null, member_id: 1 }]);
        }
        assert.deepEqual(await db.query('SELECT setup_on_next_open, setup_at_crew_code, setup_step FROM members WHERE id = 1'), [{
          setup_on_next_open: Number(applied.includes(setup)), setup_at_crew_code: Number(applied.includes(crewCode)),
          setup_step: applied.includes(notificationSetup) ? 8 : 0,
        }]);
        assert.deepEqual(await db.query('SELECT public_key FROM push_identity'),
          applied.includes(push) ? [{ public_key: 'saved-public-key' }] : []);
        assert.deepEqual(await db.query('SELECT notification_prompt_at FROM members WHERE id = 1'), [{ notification_prompt_at: null }]);
        assert.deepEqual(await db.query('SELECT sobriety_date, show_sobriety_date, celebrate_sobriety_milestones FROM members WHERE id = 1'),
          [{ sobriety_date: null, show_sobriety_date: 1, celebrate_sobriety_milestones: 1 }]);
        assert.deepEqual(await db.query('SELECT id FROM push_checkin_schedule'), []);
        assert.deepEqual(await db.query('SELECT session_hash FROM push_checkin_slots'), []);
        assert.deepEqual(await db.query('SELECT home_time_zone FROM members WHERE id = 1'),
          [{ home_time_zone: applied.includes(scheduleTimeZones) ? 'America/Chicago' : 'America/Los_Angeles' }]);
        assert.deepEqual(await db.query('SELECT meetup_type, daily_room_name, daily_room_url, planning_time_zone, welcome_note FROM meetups'), [{
          meetup_type: applied.includes(virtualMeetups) ? 'virtual' : 'inPerson',
          daily_room_name: applied.includes(virtualMeetups) ? 'saved-room' : null,
          daily_room_url: applied.includes(virtualMeetups) ? 'https://crew-test.daily.co/saved-room' : null,
          planning_time_zone: applied.includes(scheduleTimeZones) ? 'Asia/Tokyo' : 'America/Los_Angeles',
          welcome_note: hasWelcome ? 'Saved directions' : null,
        }]);
        assert.deepEqual(await db.query('SELECT id, member_id, kind FROM member_reminders'),
          hasLegacyReminders ? [{ id: 42, member_id: 1, kind: 'schedule' }] : []);
        assert.deepEqual(await db.query('SELECT body, deleted_at, deleted_by_name, kind FROM chat_messages WHERE id = 1'), [applied.includes(chat)
          ? { body: '', deleted_at: 2, deleted_by_name: 'Member', kind: 'message' }
          : { body: 'Message', deleted_at: null, deleted_by_name: null, kind: 'message' }]);
        assert.deepEqual(await db.query('SELECT id, tip_date, created_at FROM chat_daily_tips'),
          hasDailyTips ? [{ id: 2, tip_date: '2026-12-05', created_at: 1796488200000 }] : []);
        assert.deepEqual(await db.query('SELECT id, roundup_date, created_at, timed_sources, idea_id, edition, snapshot FROM chat_daily_roundups'),
          hasDailyRoundups ? [{ id: 4, roundup_date: '2026-12-06', created_at: 1796572800000, timed_sources: '[]',
            idea_id: null, edition: 'morning', snapshot: null }] : []);
        assert.deepEqual(await db.query('SELECT id, body, reply_to_id FROM chat_messages WHERE id <> 1'),
          hasDailyTips ? [{ id: 3, body: 'Saved tip reply', reply_to_id: 2 }] : []);
        assert.deepEqual(await db.query("SELECT seq FROM sqlite_sequence WHERE name = 'chat_messages'"),
          [{ seq: hasDailyRoundups ? 4 : hasDailyTips ? 3 : 1 }]);
        const sharedPhoto = applied.includes(photoCards) ? 1 : null;
        assert.deepEqual(await db.query(`SELECT mentions_json, photo_hash, reaction_revision, reply_to_id, shared_meetup_id,
          shared_spontaneous_id, shared_meetup_photo_id, shared_photo_meetup_id FROM chat_messages WHERE id = 1`), [
          { mentions_json: '[]', photo_hash: null, reaction_revision: 0, reply_to_id: null, shared_meetup_id: null,
            shared_spontaneous_id: !sharedPhoto && applied.includes(chatQuickInvites) ? 1 : null,
            shared_meetup_photo_id: sharedPhoto, shared_photo_meetup_id: sharedPhoto },
        ]);
        assert.deepEqual(await db.query('SELECT chat_read_baseline FROM members WHERE id = 1'), [{ chat_read_baseline: applied.includes(chatDetails) ? 0 : 1 }]);
        assert.deepEqual(await db.query('SELECT last_active_at FROM members WHERE id = 1'),
          [{ last_active_at: applied.includes(lastActive) ? 123 : null }]);
        assert.deepEqual(await db.query('SELECT id FROM admin_activity'), []);
        assert.deepEqual(await db.query('SELECT photos_open FROM meetups'), [{ photos_open: Number(applied.includes(photoMigration)) }]);
        assert.deepEqual(await db.query('SELECT id, meetup_id, uploader_id, bytes, removed_at, request_hash FROM meetup_photos ORDER BY id'),
          applied.includes(photoMigration) ? [
            { id: 1, meetup_id: 1, uploader_id: 1, bytes: Buffer.from([1, 2]), removed_at: null, request_hash: 'live-hash' },
            { id: 2, meetup_id: 1, uploader_id: 1, bytes: null, removed_at: 2, request_hash: 'removed-hash' },
          ] : []);
        assert.deepEqual(await db.query(`SELECT source_type, source_id, meetup_id, jpeg, reason, shared_meetup_photo_id
          FROM message_reports ORDER BY id`), [
          ...(applied.includes(photoReports) ? [
            { source_type: 'meetup_photo', source_id: 2, meetup_id: 1, jpeg: Buffer.from([3, 4]), reason: 'Saved report', shared_meetup_photo_id: null },
          ] : []),
          ...(sharedPhoto ? [
            { source_type: 'message', source_id: 1, meetup_id: null, jpeg: Buffer.from([1, 2]), reason: 'Chat report', shared_meetup_photo_id: 1 },
          ] : []),
          ...(applied === masterBeforeDailyTips || applied === masterHead ? [
            { source_type: 'message', source_id: 1, meetup_id: null, jpeg: Buffer.from([5, 6]), reason: 'Saved message report', shared_meetup_photo_id: null },
          ] : []),
        ]);
        assert.deepEqual(await db.query('SELECT id, author_id, title, closed_reason, meetup_id FROM activity_ideas'),
          applied.includes(activityIdeas) ? [{ id: 1, author_id: 1, title: 'Saved idea', closed_reason: 'converted', meetup_id: 1 }] : []);
        assert.deepEqual(await db.query('SELECT * FROM activity_idea_interests'),
          applied.includes(activityIdeas) ? [{ idea_id: 1, member_id: 1 }] : []);
        assert.deepEqual(await db.query('SELECT * FROM meetup_feedback'), applied.includes(meetupFeedback) ? [
          { meetup_id: 1, author_id: 1, worked_well: 'Saved feedback', could_improve: '', created_at: 1, updated_at: 2 },
        ] : []);
        assert.deepEqual(await db.query("SELECT tag FROM push_jobs WHERE tag = 'meetup-1'"),
          hasWelcome && !implicitSeriesHost ? [{ tag: 'meetup-1' }] : []);
        assert.deepEqual(await db.query('SELECT * FROM meetup_welcome_volunteers'), hasWelcome && !implicitSeriesHost ? [
          { meetup_id: 1, member_id: 1, proposal_version: 1 },
        ] : []);
        assert.deepEqual(await db.query('SELECT * FROM meetup_welcome_requests'), hasWelcome ? [
          { id: 1, meetup_id: 1, requester_id: 2, buddy_id: 1, proposal_version: 1, status: implicitSeriesHost ? 'unavailable' : 'accepted' },
        ] : []);
        assert.deepEqual(await db.query('SELECT * FROM connection_reminders ORDER BY id'), hasConnectionReminders ? [
          { id: 1, owner_id: 1, peer_id: 2, due_at: 123, note: 'Saved reminder', processed: 0 },
          { id: 2, owner_id: 2, peer_id: 1, due_at: 1234, note: 'Processed reminder', processed: 1 },
        ] : []);
        assert.deepEqual(await db.query('SELECT title, location, location_address, meetup_type, expires_at FROM spontaneous_invitations'),
          applied.includes(spontaneousInvitations) ? [{ title: 'Saved quick invite', location: 'Cafe',
            location_address: applied.includes(quickInviteAddress) ? '10 Park Avenue' : null, meetup_type: 'inPerson', expires_at: 2 }] : []);
        assert.deepEqual(await db.query('SELECT id, title, welcome_note, frequency, next_ordinal FROM meetup_series'), hasMeetupSeries ? [{
          id: 1, title: 'Saved weekly meetup', welcome_note: applied.includes(seriesWelcomeNote) ? 'Saved series note' : null,
          frequency: 'weekly', next_ordinal: 3,
        }] : []);
        assert.deepEqual(await db.query('SELECT series_id, series_ordinal FROM meetups'),
          [hasMeetupSeries ? { series_id: 1, series_ordinal: 0 } : { series_id: null, series_ordinal: null }]);
        const location = { meeting_spot: 'Café, 123 Old Road', meeting_address: null };
        assert.deepEqual(await db.query('SELECT meeting_spot, meeting_address FROM meetups'), [location]);
        assert.deepEqual(await db.query('SELECT meeting_spot, meeting_address FROM meetup_series'), hasMeetupSeries ? [location] : []);
        assert.deepEqual(await db.query('PRAGMA foreign_key_check'), []);
      });
    } finally {
      await upgraded.onApplicationShutdown();
    }
    if (applied === beforeRoundupEditions) {
      const rollback = await new DataSource({ type: 'better-sqlite3', database, migrations }).initialize();
      try {
        await rollback.query(`INSERT INTO chat_daily_roundups(id, roundup_date, created_at, timed_sources, edition)
          VALUES (5, '2026-12-06', 1796601600000, '[]', 'afternoon')`);
        await rollback.query("UPDATE sqlite_sequence SET seq = 5 WHERE name = 'chat_messages'");
        await undoMigrationsFrom(rollback, 1760000000047);
        const morning = { id: 4, roundup_date: '2026-12-06', created_at: 1796572800000, timed_sources: '[]', idea_id: null };
        assert.deepEqual(await rollback.query('SELECT * FROM chat_daily_roundups'), [morning]);
        assert.deepEqual(await rollback.query(`INSERT INTO chat_daily_roundups(id, roundup_date, created_at, timed_sources)
          VALUES (6, '2026-12-06', 1796572800000, '[]') ON CONFLICT(roundup_date) DO NOTHING RETURNING id`), []);
        assert.deepEqual(await rollback.query("SELECT seq FROM sqlite_sequence WHERE name = 'chat_messages'"), [{ seq: 5 }]);
      } finally {
        await rollback.destroy();
      }
    }
    if (applied === beforeRoundupUpcoming) {
      const rollback = await new DataSource({ type: 'better-sqlite3', database, migrations }).initialize();
      try {
        const triggers = await rollback.query<{ name: string }[]>(
          "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'chat_roundup_remove_upcoming_%' ORDER BY name");
        assert.deepEqual(triggers.map(t => t.name), [
          'chat_roundup_remove_upcoming_meetups',
          'chat_roundup_remove_upcoming_spontaneous_invitations',
        ]);
        await undoMigrationsFrom(rollback, 1760000000050);
        const remaining = await rollback.query<{ name: string }[]>(
          "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'chat_roundup_remove_upcoming_%'");
        assert.deepEqual(remaining, []);
      } finally {
        await rollback.destroy();
      }
    }
    if (applied === beforeClosedChat) {
      const rollback = await new DataSource({ type: 'better-sqlite3', database, migrations }).initialize();
      try {
        assert.deepEqual(await rollback.query('SELECT * FROM chat_closed_conversations'), []);
        await undoMigrationsFrom(rollback, 1760000000051);
        assert.deepEqual(await rollback.query("SELECT name FROM sqlite_master WHERE name LIKE 'chat_closed_conversations%'"), []);
      } finally {
        await rollback.destroy();
      }
    }
  }
});

test('the announcements migration preserves legacy messages, conversation cursors and mutes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-announcements-migration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, 'crew.sqlite');
  const migrations = Object.values(migrationTypes).filter(migration => Number(migration.name.slice(-13)) < 1760000000028);
  const previous = await new DataSource({ type: 'better-sqlite3', database, migrationsRun: true, migrations }).initialize();
  try {
    await previous.query(`INSERT INTO members(id, username, password_hash, display_name)
      VALUES (1, 'reader', '', 'Reader'), (2, 'sender', '', 'Sender')`);
    await previous.query(`INSERT INTO chat_messages(id, sender_id, client_id, body, created_at, member_low, member_high)
      VALUES (1, 2, 'crew', 'Crew message', 1, NULL, NULL), (2, 2, 'dm', 'Private message', 2, 1, 2)`);
    await previous.query('INSERT INTO chat_read_cursors(member_id, peer_id, last_read_id) VALUES (1, 1, 1), (1, 2, 2)');
    await previous.query('INSERT INTO chat_mutes(member_id, peer_id) VALUES (1, 1), (1, 2)');
  } finally {
    await previous.destroy();
  }
  const upgraded = await openDatabase(database);
  try {
    await upgraded.run(async db => {
      assert.deepEqual(await db.query('SELECT body, member_low, member_high, announcement FROM chat_messages ORDER BY id'), [
        { body: 'Crew message', member_low: null, member_high: null, announcement: 0 },
        { body: 'Private message', member_low: 1, member_high: 2, announcement: 0 },
      ]);
      assert.deepEqual(await db.query('SELECT member_id, peer_id, last_read_id FROM chat_read_cursors ORDER BY peer_id'), [
        { member_id: 1, peer_id: 1, last_read_id: 1 }, { member_id: 1, peer_id: 2, last_read_id: 2 },
      ]);
      assert.deepEqual(await db.query('SELECT member_id, peer_id FROM chat_mutes ORDER BY peer_id'), [
        { member_id: 1, peer_id: 1 }, { member_id: 1, peer_id: 2 },
      ]);
      await db.query(`
        INSERT INTO chat_read_cursors(member_id, peer_id, last_read_id) VALUES (1, 1, 3)
        ON CONFLICT(member_id, peer_id) DO UPDATE SET last_read_id = excluded.last_read_id
        WHERE excluded.last_read_id > chat_read_cursors.last_read_id RETURNING last_read_id
      `);
      assert.deepEqual(await db.query('SELECT last_read_id FROM chat_read_cursors WHERE peer_id = 1'), [{ last_read_id: 3 }]);
      await db.query('INSERT INTO chat_mutes(member_id, peer_id) VALUES (1, 1) ON CONFLICT(member_id, peer_id) DO NOTHING');
      await db.query('DELETE FROM members WHERE id = 2');
      assert.deepEqual(await db.query('SELECT peer_id FROM chat_read_cursors'), [{ peer_id: 1 }]);
      assert.deepEqual(await db.query('SELECT peer_id FROM chat_mutes'), [{ peer_id: 1 }]);
      assert.deepEqual(await db.query('PRAGMA foreign_key_check'), []);
    });
  } finally {
    await upgraded.onApplicationShutdown();
  }
});

test('nontransactional announcements revert removes announcement attachments with foreign keys off', async t => {
  const db = await new DataSource({
    type: 'better-sqlite3', database: ':memory:', migrationsRun: true,
    migrations: Object.values(migrationTypes).filter(migration => Number(migration.name.slice(-13)) <= 1760000000028),
  }).initialize();
  t.after(() => db.destroy());
  await db.query("INSERT INTO members(id, username, password_hash, display_name) VALUES (1, 'admin', '', 'Admin')");
  await db.query(`INSERT INTO chat_messages(id, sender_id, client_id, body, created_at, announcement)
    VALUES (1, 1, 'crew', 'Keep', 1, 0), (2, 1, 'announcement', 'Remove', 2, 1)`);
  await db.query("INSERT INTO chat_photos(message_id, jpeg) VALUES (1, x'01'), (2, x'02')");
  await db.query("INSERT INTO chat_reactions(message_id, member_id, emoji) VALUES (1, 1, '👍'), (2, 1, '👍')");
  await db.query(`INSERT INTO chat_polls(message_id, options_json) VALUES (1, '["Yes","No"]'), (2, '["Yes","No"]')`);
  await db.query('INSERT INTO chat_poll_votes(message_id, member_id, option_id) VALUES (1, 1, 1), (2, 1, 2)');
  await db.query('INSERT INTO announcement_read_cursors(member_id, last_read_id) VALUES (1, 2)');
  await db.query('INSERT INTO announcement_mutes(member_id) VALUES (1)');
  await db.query('PRAGMA foreign_keys = OFF');
  assert.deepEqual(await db.query('PRAGMA foreign_keys'), [{ foreign_keys: 0 }]);
  await db.undoLastMigration({ transaction: 'none' });
  assert.deepEqual(await db.query('SELECT id FROM chat_messages'), [{ id: 1 }]);
  assert.deepEqual(await db.query('SELECT message_id FROM chat_photos ORDER BY message_id'), [{ message_id: 1 }]);
  assert.deepEqual(await db.query('SELECT message_id FROM chat_reactions ORDER BY message_id'), [{ message_id: 1 }]);
  assert.deepEqual(await db.query('SELECT message_id FROM chat_polls'), [{ message_id: 1 }]);
  assert.deepEqual(await db.query('SELECT message_id FROM chat_poll_votes'), [{ message_id: 1 }]);
  assert.deepEqual(await db.query("SELECT name FROM sqlite_schema WHERE name IN ('announcement_read_cursors', 'announcement_mutes')"), []);
  assert.deepEqual(await db.query('PRAGMA foreign_key_check'), []);
});

test('the zone migration preserves released reminders, weekly rules, meetup dates, and UTC instants', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-zone-migration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, 'crew.sqlite');
  const legacy = await new DataSource({
    type: 'better-sqlite3', database, migrationsRun: true,
    migrations: Object.values(migrationTypes).filter(migration => Number(migration.name.slice(-13)) <= 1760000000022),
  }).initialize();
  const rule = JSON.stringify([{ days: [1], start: '09:00', end: '12:00', exceptions: [] }]);
  const confirmed = Date.parse('2026-07-07T06:30:00Z'); // July 6, 11:30 PM Pacific.
  try {
    await legacy.query("INSERT INTO members(id, username, password_hash, display_name, weekly_availability) VALUES (1, 'member', '', 'Member', ?)", [rule]);
    await legacy.query("INSERT INTO member_reminders(id, member_id, kind) VALUES (42, 1, 'schedule'), (43, 1, 'notifications')");
    await legacy.query(`INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id, confirmed_start)
      VALUES ('Legacy meetup', '2026-07-06', '2026-07-07', 30, 1, ?)`, [confirmed]);
    await legacy.query('INSERT INTO member_availability(member_id, start, end) VALUES (1, ?, ?)', [confirmed, confirmed + minute]);
  } finally {
    await legacy.destroy();
  }
  const upgraded = await openDatabase(database);
  try {
    await upgraded.run(async db => {
      assert.deepEqual(await db.query('SELECT home_time_zone, weekly_availability FROM members'),
        [{ home_time_zone: 'America/Los_Angeles', weekly_availability: rule }]);
      assert.deepEqual(await db.query('SELECT id, member_id, kind FROM member_reminders ORDER BY id'),
        [{ id: 42, member_id: 1, kind: 'schedule' }, { id: 43, member_id: 1, kind: 'notifications' }]);
      assert.deepEqual(await db.query(
        "INSERT INTO members(username, password_hash, display_name) VALUES ('new-member', '', 'New Member') RETURNING home_time_zone",
      ), [{ home_time_zone: null }]);
      const [event] = await db.query('SELECT * FROM meetups');
      assert.equal(event.planning_time_zone, 'America/Los_Angeles');
      assert.equal(event.start_date, '2026-07-06');
      assert.equal(event.end_date, '2026-07-07');
      assert.equal(event.confirmed_start, confirmed);
      assert.deepEqual(await db.query('SELECT start, end FROM member_availability'), [{ start: confirmed, end: confirmed + minute }]);
    });
  } finally {
    await upgraded.onApplicationShutdown();
  }
});

test('upgrading setup name state marks only unfinished invite placeholders', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-setup-name-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, 'test.sqlite');
  const migrations = Object.values(migrationTypes);
  const legacy = await new DataSource({
    type: 'better-sqlite3',
    database,
    migrationsRun: true,
    migrations: migrations.filter(migration => Number(migration.name.slice(-13)) <= 1760000000013),
  }).initialize();
  try {
    await legacy.query(`
      INSERT INTO members(id, username, password_hash, display_name, setup_required, setup_step, has_edited_profile)
      VALUES (1, 'admin-provided', '', 'Crew member', 1, 2, 0),
        (2, 'pending-invite', '', 'Crew member', 1, 2, 0),
        (3, 'chosen-fallback', '', 'Crew member', 1, 2, 1),
        (4, 'advanced-invite', '', 'Crew member', 1, 3, 0)
    `);
    await legacy.query(`
      INSERT INTO access_links(token_hash, kind, created_by, created_at, expires_at, used_at, used_by)
      VALUES ('invite-two', 'invite', 1, 1, 100, 2, 2),
        ('invite-three', 'invite', 1, 1, 100, 2, 3),
        ('invite-four', 'invite', 1, 1, 100, 2, 4)
    `);
  } finally {
    await legacy.destroy();
  }
  const upgraded = await openDatabase(database);
  try {
    const members = await upgraded.run(db => db.query<{ setup_name_pending: number; mention_handle: string | null }[]>(
      'SELECT setup_name_pending, mention_handle FROM members ORDER BY id',
    ));
    assert.deepEqual(members.map(member => member.setup_name_pending), [0, 1, 0, 0]);
    assert.deepEqual(members.map(member => member.mention_handle), ['crew-member', null, 'crew-member-2', 'crew-member-3']);
  } finally {
    await upgraded.onApplicationShutdown();
  }
});

test('only the configured root can reset using its existing operator password', async t => {
  const { call, admin, path, verifierPath, verifier } = await rootFixture(t);
  const rootPassword = 'root-test-password';
  const root = (await call('/auth/login', { method: 'POST', body: { username: 'dylanh', password: rootPassword } })).cookie;
  const peer = (await register(call, await invite(call, admin), 'crew-peer')).cookie;
  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query("INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id) VALUES ('Test', '2026-01-01', '2026-01-02', 60, 1)"));
    await db.run(sql => sql.query('INSERT INTO member_availability(member_id, start, end) VALUES (1, 1, 2)'));
  } finally { await db.onApplicationShutdown(); }
  const body = { currentPassword: rootPassword };
  const reset = (cookie?: Session, payload: unknown = body, headers = {}) => call('/admin/database/reset', { method: 'POST', cookie, body: payload, headers });
  assert.equal((await reset()).status, 401);
  assert.equal((await reset(peer)).status, 403);
  assert.equal((await reset(admin)).status, 403);
  assert.equal((await reset(root, body, { Origin: 'https://foreign.example' })).status, 403);
  assert.equal((await reset(root, { ...body, newPassword: 'stale-browser-password' })).status, 400);
  assert.equal((await reset(root, { currentPassword: 'wrong-password' })).status, 403);
  assert.equal((await call('/me', { cookie: root })).status, 200);
  const result = await reset(root);
  assert.equal(result.status, 204);
  assert.match(result.headers.get('set-cookie') ?? '', /virtue_session=;/);
  for (const cookie of [root, admin, peer]) assert.equal((await call('/me', { cookie })).status, 401);
  assert.equal((await call('/auth/login', { method: 'POST', body: adminCredentials })).status, 401);
  const login = await call('/auth/login', { method: 'POST', body: { username: 'dylanh', password: rootPassword } });
  assert.equal(login.status, 204);
  assert.deepEqual((await call('/admin/members', { cookie: login.cookie })).data.map(m => [m.username, m.isAdmin, m.active]), [['dylanh', true, true]]);
  assert.deepEqual((await call('/admin/links', { cookie: login.cookie })).data, []);
  assert.deepEqual((await call('/meetups', { cookie: login.cookie })).data, []);
  const check = await openDatabase(path);
  try {
    assert.equal((await check.run(sql => sql.query('SELECT COUNT(*) AS count FROM member_availability')))[0].count, 0);
  } finally { await check.onApplicationShutdown(); }
  await t.test('same verifier works after restart', async sub => {
    const restarted = await start(sub, path, undefined, verifierPath);
    assert.equal((await restarted('/auth/login', { method: 'POST', body: { username: 'dylanh', password: rootPassword } })).status, 204);
  });
  assert.equal(await require('node:fs/promises').readFile(verifierPath, 'utf8'), verifier);
});

test('a database reset rolls back if the root account cannot be provisioned', async t => {
  const { call, path } = await rootFixture(t);
  const root = (await call('/auth/login', { method: 'POST', body: { username: 'dylanh', password: 'root-test-password' } })).cookie;
  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query("CREATE TRIGGER reject_root BEFORE INSERT ON members BEGIN SELECT RAISE(ABORT, 'test failure'); END"));
    assert.equal((await call('/admin/database/reset', { method: 'POST', cookie: root, body: { currentPassword: 'root-test-password' } })).status, 500);
    assert.equal((await call('/me', { cookie: root })).status, 200);
    assert.equal((await call('/admin/members', { cookie: root })).data.length, 2);
  } finally { await db.onApplicationShutdown(); }
});

test('a successful own profile save persists even when the submitted values match the defaults', async t => {
  const { call, admin } = await fixture(t);
  const login = 'profile-peer';
  const { cookie } = await register(call, await invite(call, admin), login);
  const me = async (session = cookie) => (await call('/me', { cookie: session })).data;
  const save = (body: unknown) => call('/me', { method: 'PATCH', cookie, body });

  assert.equal((await save({ phone: 'invalid' })).status, 400);
  assert.equal((await call('/me/availability', { method: 'PUT', cookie, body: { windows: [], weekly: [] } })).status, 204);
  assert.equal((await me()).hasEditedProfile, false);
  assert.equal((await save({ displayName: login })).data.hasEditedProfile, true);
  assert.equal((await me(admin)).hasEditedProfile, false);

  await call('/auth/logout', { method: 'POST', cookie });
  const signedIn = await call('/auth/login', { method: 'POST', body: { username: login, password: peerPassword } });
  assert.equal((await me(signedIn.cookie)).hasEditedProfile, true);
});

test('invite recipients are required, trimmed, and kept in admin history', async t => {
  const { call, admin } = await fixture(t);
  const create = (recipientName: unknown) => call('/admin/links', {
    method: 'POST', cookie: admin, body: { kind: 'invite', recipientName },
  });
  for (const recipientName of [undefined, ' \t ', 'a'.repeat(81), 42]) {
    const response = await create(recipientName);
    assert.equal(response.status, 400);
    assert.match(errorMessage(response.data), /^Recipient name/);
  }

  const response = await create('  Maya Chen  ');
  assert.equal(response.status, 201);
  assert.equal(response.data.recipientName, 'Maya Chen');
  const history = await call('/admin/links', { cookie: admin });
  assert.deepEqual(history.data.map(link => link.recipientName), ['Maya Chen']);
});

test('registration ignores a legacy display name', async t => {
  const { call, admin } = await fixture(t);
  const response = await register(call, await invite(call, admin), 'private-login', 'Legacy Name');
  assert.equal(response.status, 204);
  const { data: member } = await call('/me', { cookie: response.cookie });
  assert.equal(member.displayName, 'Crew member');
  assert.equal(member.hasEditedProfile, false);
  assert.equal(member.setupNamePending, true);
  const save = (body: unknown) => call('/me', { method: 'PATCH', cookie: response.cookie, body });
  assert.equal((await save({ aboutMe: 'Still choosing a name' })).data.setupNamePending, true);
  assert.equal((await save({ setupStep: 1, setupAtCrewCode: 'yes' })).status, 400);
  const crewCode = await save({ setupStep: 1, setupAtCrewCode: true });
  assert.equal(crewCode.status, 200);
  assert.equal(crewCode.data.setupStep, 1);
  assert.equal(crewCode.data.setupAtCrewCode, true);
  assert.equal(crewCode.data.setupNamePending, true);
  assert.equal((await save({ setupStep: 2 })).data.setupAtCrewCode, false);
  for (const setupStep of [3, 0]) {
    assert.equal((await save({ setupStep })).status, 400);
  }
  const chosen = await save({ displayName: 'Crew member', setupStep: 3 });
  assert.equal(chosen.status, 200);
  assert.equal(chosen.data.displayName, 'Crew member');
  assert.equal(chosen.data.setupNamePending, false);
  assert.equal((await save({ setupStep: 9 })).status, 400);
  assert.equal((await save({ setupStep: 8 })).data.setupStep, 8);
  assert.equal((await save({ setupStep: 7 })).data.setupStep, 8);
  assert.equal((await save({ setupStep: 0 })).status, 200);

  const duplicate = await call('/admin/members', { method: 'POST', cookie: admin, body: {
    username: 'admin-named', password: peerPassword, displayName: 'Crew member',
  } });
  assert.equal(duplicate.status, 409);
  assert.equal(errorMessage(duplicate.data), 'That display name is already in use.');
  assert.equal((await call('/admin/members', { method: 'POST', cookie: admin, body: {
    username: 'admin-named', password: peerPassword, displayName: 'Admin named',
  } })).status, 201);
  const created = await call('/auth/login', { method: 'POST', body: { username: 'admin-named', password: peerPassword } });
  assert.equal((await call('/me', { cookie: created.cookie })).data.setupNamePending, false);
});

test('display name claims are unique across case and Unicode spelling', async t => {
  const { call, admin } = await fixture(t);
  const first = required((await register(call, await invite(call, admin), 'first-name-claim')).cookie);
  const second = required((await register(call, await invite(call, admin), 'second-name-claim')).cookie);
  const save = (cookie: string, displayName: string) => call('/me', {
    method: 'PATCH', cookie, body: { displayName, setupStep: 3 },
  });
  const claims = await Promise.all([
    save(first, '  Élodie  '),
    save(second, 'E\u0301LODIE'),
  ]);
  assert.deepEqual(claims.map(claim => claim.status).sort(), [200, 409]);
  const [winner, other] = claims[0].status === 200 ? [first, second] : [second, first];
  assert.equal(errorMessage(claims.find(claim => claim.status === 409)?.data), 'That display name is already in use.');
  assert.equal((await call('/me', { cookie: other })).data.setupNamePending, true);
  const updated = await save(winner, 'élodie');
  assert.equal(updated.data.displayName, 'élodie');
  assert.equal((await call(`/admin/members/${updated.data.id}`, {
    method: 'PATCH', cookie: admin, body: { active: false },
  })).status, 200);
  assert.equal((await save(other, 'Élodie')).status, 409);
  assert.equal((await save(other, 'Other name')).status, 200);
});

test('invite claims are atomic and directory responses respect profile sharing', async t => {
  const { call, admin, path } = await fixture(t);
  const token = await invite(call, admin);
  assert.deepEqual((await call(`/links/${token}`)).data, { kind: 'invite' });
  const claims = await Promise.all([
    register(call, token, 'first-peer'),
    register(call, token, 'second-peer'),
  ]);
  assert.deepEqual(claims.map(claim => claim.status).sort(), [204, 404]);
  const peer = required(claims.find(claim => claim.status === 204)).cookie;
  const { data: me } = await call('/me', { cookie: peer });
  assert.deepEqual(me, {
    id: 2,
    acceptedTermsVersion: termsVersion,
    displayName: 'Crew member',
    photoUrl: null,
    username: me.username,
    hasPassword: true,
    googleLinked: false,
    operatorManaged: false,
    phone: '',
    email: '',
    aboutMe: '',
    sharePhone: false,
    shareEmail: false,
    phoneAudience: 'onlyMe',
    emailAudience: 'onlyMe',
    phoneMemberIds: [],
    emailMemberIds: [],
    shareChat: false,
    sobrietyDate: null,
    showMeetupAttendance: true,
    showSobrietyDate: true,
    celebrateSobrietyMilestones: true,
    homeTimeZone: legacyTimeZone,
    areas: [],
    isAdmin: false,
    isOperator: false,
    hasEditedProfile: false,
    setupStep: 1,
    setupAtCrewCode: false,
    setupRequired: true,
    setupOnNextOpen: false,
    setupSkippedFreeTime: false,
    setupNamePending: true,
  });
  assert.equal((await call('/admin/members', { cookie: peer })).status, 403);
  assert.equal((await call(`/links/${token}`)).status, 404);
  const { data: history } = await call('/admin/links', { cookie: admin });
  assert.equal(history[0].status, 'used');
  assert.equal(history[0].createdBy, adminCredentials.username);
  assert.equal(history[0].recipientName, 'Invited crew member');
  assert.equal(history[0].usedBy, 'Crew member');
  assert.equal(Date.parse(history[0].expiresAt) - Date.parse(history[0].createdAt), 7 * 24 * 60 * 60 * 1000);
  assert.equal('token' in history[0], false);

  const { data: crew } = await call('/crew', { cookie: admin });
  assert.deepEqual(crew.find(person => person.id === me.id), {
    id: me.id, displayName: 'Crew member', phone: null, email: null, availableToChat: false, photoUrl: null, mentionHandle: null,
  });

  const profileUpdate = await call('/me', {
    method: 'PATCH',
    cookie: peer,
    body: { displayName: 'Crew Peer', phone: '(415) 555-0106', sharePhone: false, areas: ['Eastside'] },
  });
  assert.equal(profileUpdate.status, 200);
  assert.equal(profileUpdate.data.phone, '415-555-0106');
  assert.deepEqual(profileUpdate.data.areas, ['Eastside']);
  const { data: privateCrew } = await call('/crew', { cookie: admin });
  assert.deepEqual(privateCrew.find(member => member.id === 2), {
    id: 2, displayName: 'Crew Peer', phone: null, email: null, availableToChat: false, photoUrl: null, mentionHandle: 'crew-peer',
  });
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { sharePhone: true } })).status, 200);
  const { data: sharedCrew } = await call('/crew', { cookie: admin });
  assert.equal(required(sharedCrew.find(member => member.id === 2)).phone, '415-555-0106');

  for (const phone of ['4155550106', '415 555 0106', '415.555.0106', '1-415-555-0106', '+1 (415) 555-0106']) {
    const saved = await call('/me', { method: 'PATCH', cookie: peer, body: { phone } });
    assert.equal(saved.status, 200, phone);
    assert.equal(saved.data.phone, '415-555-0106');
    assert.equal((await call('/me', { cookie: peer })).data.phone, '415-555-0106');
  }
  for (const phone of ['415555010', '24155550106', '+44 20 7946 0958', '415abc5550106', '+4155550106']) {
    assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { phone } })).status, 400, phone);
  }
  const db = await openDatabase(path);
  try {
    assert.equal((await db.run(manager => manager.query('SELECT phone FROM members WHERE id = 2')))[0].phone, '+14155550106');
    await db.run(manager => manager.query('UPDATE members SET phone = ? WHERE id = 2', ['+442079460958']));
    assert.equal((await call('/me', { cookie: peer })).data.phone, '');
    assert.equal(required((await call('/crew', { cookie: admin })).data.find(member => member.id === 2)).phone, null);
    assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { displayName: 'Crew Peer' } })).status, 200);
    assert.equal((await db.run(manager => manager.query('SELECT phone FROM members WHERE id = 2')))[0].phone, '+442079460958');
  } finally {
    await db.onApplicationShutdown();
  }
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { phone: '' } })).data.phone, '');
  assert.equal(required((await call('/crew', { cookie: admin })).data.find(member => member.id === 2)).phone, null);

  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { isAdmin: true } })).status, 400);
});

test('invites expire after seven days while password resets remain valid for 24 hours', async t => {
  const now = Date.parse('2026-11-01T12:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, admin } = await fixture(t);
  const inviteToken = await invite(call, admin);
  const inviteLink = await call('/admin/links', { cookie: admin });
  assert.equal(Date.parse(inviteLink.data[0].expiresAt) - Date.parse(inviteLink.data[0].createdAt), 7 * 24 * 60 * 60 * 1000);
  t.mock.timers.tick(7 * 24 * 60 * 60 * 1000 - 1);
  assert.equal((await call(`/links/${inviteToken}`)).status, 200);
  t.mock.timers.tick(1);
  assert.equal((await call(`/links/${inviteToken}`)).status, 404);

  await register(call, await invite(call, admin), 'reset-member');
  const member = required((await call('/admin/members', { cookie: admin })).data.find(user => user.username === 'reset-member'));
  const reset = await call('/admin/links', {
    method: 'POST', cookie: admin, body: { kind: 'reset', memberId: member.id },
  });
  assert.equal(reset.status, 201);
  const resetRecord = required((await call('/admin/links', { cookie: admin })).data.find(link => link.kind === 'reset'));
  assert.equal(Date.parse(resetRecord.expiresAt) - Date.parse(resetRecord.createdAt), 24 * 60 * 60 * 1000);
});

test('members control whether Crew can see their optional email', async t => {
  const { call, admin } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'email-member');
  const save = (body: unknown) => call('/me', { method: 'PATCH', cookie: peer, body });
  const read = () => call('/me', { cookie: peer });
  const directoryMember = async () => (await call('/crew', { cookie: admin })).data.find(member => member.id === 2);
  const email = 'Crew.Member+meetup@Example.COM';

  assert.equal((await read()).data.email, '');
  assert.equal((await read()).data.shareEmail, false);
  assert.equal(required((await directoryMember())).email, null);
  const saved = await save({ email: `  ${email}  `, phone: '415-555-0106' });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.email, email);
  assert.equal((await read()).data.email, email);
  assert.equal(required((await directoryMember())).email, null);
  assert.equal(required((await directoryMember())).phone, null);
  assert.equal((await save({ shareEmail: true, sharePhone: true })).status, 200);
  assert.equal(required((await directoryMember())).email, email);
  assert.equal((await call('/crew')).status, 401);
  assert.equal((await call('/me', { cookie: admin })).data.email, '');

  const adminMember = (await call('/admin/members', { cookie: admin })).data.find(member => member.id === 2);
  assert.ok(adminMember);
  assert.equal(Object.hasOwn(adminMember, 'email'), false);
  assert.equal(Object.hasOwn(adminMember, 'shareEmail'), false);
  assert.equal(JSON.stringify(adminMember).includes(email), false);

  assert.equal((await save({ shareEmail: false })).data.shareEmail, false);
  assert.equal((await read()).data.email, email);
  assert.equal(required((await directoryMember())).email, null);
  assert.equal(required((await directoryMember())).phone, '415-555-0106');
  const renamed = await save({ displayName: 'Email Member', sharePhone: false });
  assert.equal(renamed.data.email, email);
  assert.equal(renamed.data.shareEmail, false);
  assert.equal((await save({ shareEmail: 'true' })).status, 400);
  assert.equal((await read()).data.shareEmail, false);
  assert.equal((await save({ shareEmail: true })).data.shareEmail, true);
  assert.equal(required((await directoryMember())).email, email);
  assert.equal(required((await directoryMember())).phone, null);

  const maxEmail = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`;
  assert.equal(maxEmail.length, 254);
  assert.equal((await save({ email: maxEmail })).data.email, maxEmail);
  for (const email of [null, 123, 'missing-at.example.com', 'two addresses@example.com', 'user@@example.com', `${maxEmail}d`]) {
    assert.equal((await save({ email })).status, 400, JSON.stringify(email));
  }
  assert.equal((await read()).data.email, maxEmail);
  assert.equal((await save({ email: '   ' })).data.email, '');
  assert.equal((await read()).data.email, '');
  assert.equal(required((await directoryMember())).email, null);
});

test('the directory and crew profiles honor individual contact grants and revocations', async t => {
  const { call, admin } = await fixture(t);
  const { cookie: owner } = await register(call, await invite(call, admin), 'contact-owner');
  const { cookie: phoneViewer } = await register(call, await invite(call, admin), 'phone-viewer');
  const { cookie: emailViewer } = await register(call, await invite(call, admin), 'email-viewer');
  const phone = '415-555-0106';
  const email = 'member@example.com';
  const save = (body: unknown) => call('/me', { method: 'PATCH', cookie: owner, body });
  const read = () => call('/me', { cookie: owner });
  const contact = (profile: { phone: string | null; email: string | null }) => [profile.phone, profile.email];
  const checkCrew = async (cookie: Session, expected: unknown) => {
    const list = await call('/crew', { cookie });
    const detail = await call('/crew/2', { cookie });
    assert.equal(list.status, 200);
    assert.equal(detail.status, 200);
    for (const profile of [list.data.find(member => member.id === 2), detail.data]) {
      assert.deepEqual(contact(required(profile)), expected);
      for (const field of ['phoneAudience', 'emailAudience', 'phoneMemberIds', 'emailMemberIds', 'sharePhone', 'shareEmail']) {
        assert.equal(Object.hasOwn(required(profile), field), false);
      }
    }
  };

  assert.equal((await save({ phone, email, sharePhone: true, shareEmail: true })).status, 200);
  await checkCrew(admin, [phone, email]);
  const saved = await save({ phoneAudience: 'selected', phoneMemberIds: [3, 3], emailAudience: 'selected', emailMemberIds: [4] });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.phoneMemberIds, [3]);
  assert.deepEqual(saved.data.emailMemberIds, [4]);
  assert.equal(saved.data.phoneAudience, 'selected');
  assert.equal(saved.data.emailAudience, 'selected');
  assert.deepEqual(contact((await read()).data), [phone, email]);
  await checkCrew(owner, [phone, email]);
  await checkCrew(phoneViewer, [phone, null]);
  await checkCrew(emailViewer, [null, email]);
  await checkCrew(admin, [null, null]);
  const adminMember = (await call('/admin/members', { cookie: admin })).data.find(member => member.id === 2);
  assert.ok(adminMember);
  assert.equal(Object.hasOwn(adminMember, 'phoneMemberIds'), false);
  assert.equal(Object.hasOwn(adminMember, 'emailAudience'), false);

  for (const body of [
    { phoneAudience: 'public' }, { phoneAudience: null }, { phoneMemberIds: {} },
    { phoneMemberIds: ['3'] }, { phoneMemberIds: [3.5] }, { phoneMemberIds: [0] },
    { phoneMemberIds: [2] }, { phoneMemberIds: [999] },
    { phoneAudience: 'onlyMe', phoneMemberIds: [3] },
    { emailAudience: 'everyone', emailMemberIds: [4] },
    { phoneMemberIds: [], emailAudience: 'invalid' },
  ]) {
    assert.equal((await save(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await save({ displayName: 'Owner Update', sharePhone: false, shareEmail: false })).status, 200);
  await checkCrew(phoneViewer, [phone, null]);
  await checkCrew(emailViewer, [null, email]);

  assert.equal((await save({ phoneMemberIds: [] })).status, 200);
  await checkCrew(phoneViewer, [null, null]);
  assert.equal((await save({ emailAudience: 'onlyMe' })).status, 200);
  assert.deepEqual((await read()).data.emailMemberIds, [4]);
  await checkCrew(emailViewer, [null, null]);
  await checkCrew(owner, [phone, email]);
  assert.equal((await save({ shareEmail: true })).data.emailAudience, 'everyone');
  await checkCrew(admin, [null, email]);
  assert.equal((await save({ emailAudience: 'selected' })).status, 200);
  await checkCrew(emailViewer, [null, email]);
  await checkCrew(admin, [null, null]);
  assert.equal((await save({ shareEmail: true })).status, 200);

  assert.equal((await save({ phoneMemberIds: [3] })).status, 200);
  assert.equal((await call('/admin/members/3', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.deepEqual((await read()).data.phoneMemberIds, []);
  assert.equal((await save({ displayName: 'Renamed Owner' })).status, 200);
  assert.equal((await save({ phoneMemberIds: [3] })).status, 400);
  assert.equal((await call('/admin/members/3', { method: 'PATCH', cookie: admin, body: { active: true } })).status, 200);
  const relogin = await call('/auth/login', { method: 'POST', body: { username: 'phone-viewer', password: peerPassword } });
  assert.equal(relogin.status, 204);
  await checkCrew(relogin.cookie, [null, email]);
});

test('crew profile contact toggles change only the signed-in owner’s grant for that member and field', async t => {
  const { call, admin } = await fixture(t);
  const { cookie: owner } = await register(call, await invite(call, admin), 'toggle-owner');
  const { cookie: peer } = await register(call, await invite(call, admin), 'toggle-peer');
  const phone = '415-555-0106';
  const email = 'share@example.com';
  const save = (body: unknown) => call('/me', { method: 'PATCH', cookie: owner, body });
  const detail = (memberId: number, cookie = owner) => call(`/crew/${memberId}`, { cookie });
  const sharing = (person: ResponseOf<MemberController['crewMember']>) =>
    'contactSharing' in person ? person.contactSharing : undefined;
  const toggle = (memberId: number, field: string, shared: boolean | string, cookie: Session = owner, ownerId = 2) =>
    call(`/me/contact-grants/${memberId}/${field}`, { method: 'PUT', cookie, body: { shared, ownerId } });

  assert.equal((await save({ displayName: 'Toggle Owner', phone, email, phoneAudience: 'selected', emailAudience: 'onlyMe' })).status, 200);
  assert.deepEqual(sharing((await detail(3)).data), { phone: false });
  assert.equal(Object.hasOwn((await detail(2)).data, 'contactSharing'), false);
  assert.ok((await call('/crew', { cookie: owner })).data.every(person => !Object.hasOwn(person, 'contactSharing')));
  assert.equal((await toggle(3, 'phone', true, null)).status, 401);
  assert.equal((await toggle(3, 'phone', true, peer)).status, 409);
  assert.equal((await toggle(2, 'phone', true)).status, 400);
  assert.equal((await toggle(99, 'phone', true)).status, 404);
  assert.equal((await toggle(3, 'address', true)).status, 400);
  assert.equal((await toggle(3, 'phone', 'true')).status, 400);
  assert.equal((await toggle(3, 'email', true)).status, 409);

  assert.equal((await save({ emailAudience: 'selected', emailMemberIds: [3] })).status, 200);
  const granted = await Promise.all([toggle(1, 'phone', true), toggle(3, 'phone', true)]);
  assert.ok(granted.every(result => result.status === 200));
  assert.deepEqual((await toggle(3, 'phone', true)).data.phoneMemberIds, [1, 3]);
  assert.deepEqual(sharing((await detail(3)).data), { phone: true, email: true });
  const peerView = (await detail(2, peer)).data;
  assert.deepEqual([peerView.phone, peerView.email, sharing(peerView)], [phone, email, undefined]);

  for (let i = 0; i < 2; i++) {
    const revoked = await toggle(3, 'phone', false);
    assert.equal(revoked.status, 200);
    assert.deepEqual(revoked.data.phoneMemberIds, [1]);
    assert.deepEqual(revoked.data.emailMemberIds, [3]);
  }
  assert.equal((await detail(2, peer)).data.phone, null);
  assert.equal((await detail(2, peer)).data.email, email);
  assert.equal((await detail(2, admin)).data.phone, phone);

  const stale = await save({ phoneMemberIds: [1, 3], phoneExpectedMemberIds: [1, 3], setupStep: 7 });
  assert.equal(stale.status, 409);
  const current = (await call('/me', { cookie: owner })).data;
  assert.deepEqual(current.phoneMemberIds, [1]);
  assert.notEqual(current.setupStep, 7);
  const saved = await save({ phoneMemberIds: [3], phoneExpectedMemberIds: [1], setupStep: 7 });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.phoneMemberIds, [3]);
  assert.equal(saved.data.setupStep, 7);
});

test('crew profiles show introductions and only currently shared details for active members', async t => {
  const { call, admin } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'profile-member');
  const save = (body: unknown) => call('/me', { method: 'PATCH', cookie: peer, body });
  const read = () => call('/crew/2', { cookie: admin });
  const aboutMe = 'I enjoy trying new coffee shops.\n\nSee you at a meetup!';
  const phone = '415-555-0106';
  const email = 'Member+crew@Example.COM';

  const saved = await save({ displayName: 'Crew Member', aboutMe: `\n${aboutMe}  `, phone, email, sharePhone: true, shareEmail: true, areas: ['Eastside'] });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.aboutMe, aboutMe);
  assert.equal((await call('/me', { cookie: peer })).data.aboutMe, aboutMe);

  assert.equal((await call('/crew/2')).status, 401);
  assert.equal((await call('/crew/feedback')).status, 401);
  assert.equal((await call('/crew/feedback', { cookie: admin })).status, 404);
  assert.equal((await call('/crew/999', { cookie: admin })).status, 404);
  const profile = await read();
  assert.equal(profile.status, 200);
  assert.equal(profile.headers.get('cache-control'), 'no-store');
  assert.deepEqual(profile.data, {
    id: 2, displayName: 'Crew Member', photoUrl: null, phone, email, aboutMe, availableToChat: false,
  });
  const { data: directory } = await call('/crew', { cookie: admin });
  assert.equal(Object.hasOwn(required(directory.find(member => member.id === 2)), 'aboutMe'), false);

  const start = new Date(Date.now() - 60_000).toISOString();
  const end = new Date(Date.now() + 60_000).toISOString();
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: peer, body: { windows: [{ start, end }], weekly: [] } })).status, 204);
  assert.equal((await read()).data.availableToChat, false);
  assert.equal((await save({ shareChat: true })).status, 200);
  assert.equal((await read()).data.availableToChat, true);
  assert.equal((await save({ sharePhone: false, shareEmail: false, shareChat: false })).status, 200);
  assert.deepEqual((await read()).data, { ...profile.data, phone: null, email: null });

  for (const invalid of [null, 123, 'x'.repeat(10_001)]) {
    assert.equal((await save({ aboutMe: invalid })).status, 400);
  }
  const longAboutMe = 'x'.repeat(10_000);
  assert.equal((await read()).data.aboutMe, aboutMe);
  assert.equal((await save({ aboutMe: longAboutMe })).status, 200);
  assert.equal((await read()).data.aboutMe, longAboutMe);
  assert.equal((await save({ aboutMe: 'x'.repeat(10_001) })).status, 400);
  assert.equal((await read()).data.aboutMe, longAboutMe);
  assert.equal((await save({ aboutMe: ' \n\t ' })).data.aboutMe, '');
  assert.equal((await read()).data.aboutMe, '');

  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await read()).status, 404);
  assert.equal((await call('/crew/1', { cookie: peer })).status, 401);
});

test('sobriety profile defaults, validation and visibility are independent of chat celebrations', async t => {
  const { call, admin } = await fixture(t);
  const { cookie } = await register(call, await invite(call, admin), 'sober-member');
  const save = (body: unknown) => call('/me', { method: 'PATCH', cookie, body });
  const read = () => call('/crew/2', { cookie: admin });
  const mine = () => call('/me', { cookie });
  const initial = (await mine()).data;
  assert.deepEqual([initial.sobrietyDate, initial.showSobrietyDate, initial.celebrateSobrietyMilestones], [null, true, true]);
  assert.equal(Object.hasOwn((await read()).data, 'sobrietyDate'), false);
  for (const invalid of ['2023-02-29', '2024-2-09', ' 2024-02-09', '2024-02-09T00:00:00Z', '9999-01-01', 20240209]) {
    assert.equal((await save({ sobrietyDate: invalid })).status, 400);
  }
  assert.equal((await save({ showSobrietyDate: 1 })).status, 400);
  assert.equal((await save({ celebrateSobrietyMilestones: 'false' })).status, 400);
  t.mock.method(Date, 'now', () => Date.parse('2025-03-01T04:00:00Z'));
  assert.equal((await save({ homeTimeZone: 'America/Los_Angeles', sobrietyDate: '2025-03-01' })).status, 400);
  assert.equal((await save({ homeTimeZone: 'Asia/Tokyo', sobrietyDate: '2025-03-01' })).status, 200);
  assert.equal((await read()).data.sobrietyDate, '2025-03-01');
  assert.equal((await save({ sobrietyDate: '2024-02-29', showSobrietyDate: false })).status, 200);
  assert.equal((await mine()).data.sobrietyDate, '2024-02-29');
  assert.equal((await mine()).data.celebrateSobrietyMilestones, true);
  assert.equal(Object.hasOwn((await read()).data, 'sobrietyDate'), false);
  assert.equal((await save({ showSobrietyDate: true, celebrateSobrietyMilestones: false })).status, 200);
  assert.equal((await read()).data.sobrietyDate, '2024-02-29');
  assert.equal(Object.hasOwn((await read()).data, 'celebrateSobrietyMilestones'), false);
  assert.equal((await save({ sobrietyDate: null })).status, 200);
  assert.equal((await mine()).data.sobrietyDate, null);
  assert.equal((await mine()).data.celebrateSobrietyMilestones, false);
  assert.equal(Object.hasOwn((await read()).data, 'sobrietyDate'), false);
});

test('sobriety ticks celebrate civil anniversaries once and deliver reactable automated chat', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-03-15T20:00Z'));
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const { cookie } = await register(call, await invite(call, admin), 'milestone-member');
  const crew = '/chat/crew/messages' as const;
  const save = (body: unknown) => call('/me', { method: 'PATCH', cookie, body });
  const tick = (at: string, client = call) => client.chatNotices.celebrateSobriety(Date.parse(at));
  const celebrations = async (client = call) => (await client(crew, { cookie: admin })).data.filter(row => row.kind && row.kind !== 'member-joined');
  assert.equal((await save({ displayName: 'Jordan', setupStep: 0 })).status, 200);
  assert.equal((await save({ sobrietyDate: '2023-01-31', homeTimeZone: 'America/Los_Angeles', showSobrietyDate: false })).status, 200);
  const crewOnly = await call('/auth/login', { method: 'POST', body: { username: 'milestone-member', password: peerPassword } });
  await pushOutbox(path, [crewOnly.cookie], ['crew']);
  const jobs = await pushOutbox(path, [cookie, admin], ['mention']);
  await t.test('delivers the milestone to an open chat', async sub => {
    const socket = chatSocket(sub, call, admin);
    const signal = AbortSignal.timeout(5000);
    const connected = socketOnce(socket, 'connect', { signal });
    socket.connect();
    await connected;
    const notice = socketOnce(socket, 'chat:changed', { signal });
    await tick('2023-02-08T01:00:00Z');
    await notice;
  });
  assert.deepEqual((await celebrations()).map(messageBody), [
    '🎉 **1 week of sobriety!**\n\nCongratulations, @jordan! One day at a time, and a whole crew cheering you on. 💛',
  ]);
  const [first] = await celebrations();
  assert.ok('mentions' in first);
  const { crew: preview } = (await call('/chat/conversations', { cookie: admin })).data;
  assert.equal(preview.lastMessage, messageBody(first));
  assert.equal(preview.lastMessageHasCelebrationMarkdown, true);
  const mentionStart = messageBody(first).indexOf('@jordan');
  const mention = { start: mentionStart, end: mentionStart + '@jordan'.length, memberId: 2 };
  assert.deepEqual(first.mentions, [mention]);
  assert.deepEqual((await jobs()).map(job => [job.member_id, job.category, job.payload.tag]),
    [[2, 'mention', `mention-${first.id}`]]);
  await tick('2023-02-08T02:00:00Z');
  assert.equal((await jobs()).length, 1);
  assert.equal((await call('/chat/crew/mute', { method: 'PUT', cookie, body: { ownerId: 2, muted: true } })).status, 204);
  for (const at of ['2023-02-14T20:00Z', '2023-02-21T20:00Z', '2023-02-28T20:00Z', '2023-03-30T20:00Z',
    '2023-03-31T20:00Z', '2023-04-30T20:00Z', '2023-12-31T20:00Z', '2024-01-31T20:00Z', '2025-01-31T20:00Z']) {
    await tick(at);
  }
  assert.deepEqual((await celebrations()).map(row => messageBody(row).match(/\*\*(.*?) of sobriety!\*\*/)?.[1]),
    ['1 week', '2 weeks', '3 weeks', '1 month', '2 months', '3 months', '11 months', '1 year', '2 years']);
  assert.deepEqual(await jobs(), []);
  const rollbackDb = await openDatabase(path);
  try {
    const [{ mentions_json }] = await rollbackDb.run(db => db.query<{ mentions_json: string }[]>(
      'SELECT mentions_json FROM chat_messages WHERE id = ?', [first.id],
    ));
    assert.deepEqual(JSON.parse(mentions_json), {
      hash: createHash('sha256').update(messageBody(first)).digest('hex'), spans: [mention],
    });
    await assert.rejects(rollbackDb.run(db => db.query(
      'UPDATE chat_messages SET body = ?, edited_at = ? WHERE id = ?', ['Forged celebration', Date.now(), first.id],
    )), /Automated celebrations cannot be edited/);
  } finally {
    await rollbackDb.onApplicationShutdown();
  }
  const target = `${crew}/${first.id}` as const;
  assert.equal((await call('/chat/crew/read', { cookie: admin })).data.firstUnreadId, first.id);
  const reacted = await call(`${target}/reactions/${encodeURIComponent('🎉')}`, { method: 'PUT', cookie: admin });
  assert.equal(reacted.status, 200);
  assert.equal(reacted.data.kind, 'sobriety-celebration');
  assert.deepEqual(reacted.data.reactions?.map(group => group.emoji), ['🎉']);
  const reply = await call(crew, { method: 'POST', cookie: admin, body: { body: 'Congratulations!', clientId: 'congrats', replyToId: first.id } });
  assert.equal(reply.status, 201);
  assert.equal(reply.data.replyTo && !reply.data.replyTo.deleted && reply.data.replyTo.displayName, 'Crew celebration');
  assert.equal(reply.data.replyTo && !reply.data.replyTo.deleted && reply.data.replyTo.excerpt,
    messageBody(first).replaceAll('**', ''));
  for (const actor of [cookie, admin]) {
    assert.equal((await call(target, { method: 'PATCH', cookie: actor, body: { body: 'Edited text' } })).status, 403);
  }
  assert.equal((await call(crew, { method: 'POST', cookie, body: { body: 'Fake', clientId: 'fake', kind: 'sobriety-celebration' } })).status, 400);
  assert.equal((await call(crew, { method: 'POST', cookie, body: { body: 'Fake', clientId: 'sobriety:2023-02-07' } })).status, 400);
  assert.equal((await save({ sobrietyDate: '2024-02-29', celebrateSobrietyMilestones: false })).status, 200);
  await tick('2025-02-28T20:00Z');
  assert.equal((await celebrations()).length, 9);
  assert.equal((await save({ celebrateSobrietyMilestones: true })).status, 200);
  await tick('2025-03-01T20:00Z');
  assert.equal((await celebrations()).length, 9);
  await tick('2025-02-28T20:00Z');
  assert.match(messageBody((await celebrations()).at(-1)!), /\*\*1 year of sobriety!\*\*/);
  assert.equal((await save({ sobrietyDate: '2025-02-21' })).status, 200);
  await t.test('dedupes across app instances, changed dates and deletion', async sub => {
    const reopened = await start(sub, path, undefined, undefined, true);
    const latest = required((await celebrations(reopened)).at(-1));
    const removed = await call(`${crew}/${latest.id}`, { method: 'DELETE', cookie: admin, body: { reason: 'other' } });
    assert.equal(removed.status, 200);
    assert.equal(removed.data.kind, 'system');
    assert.equal(removed.data.senderId, 0);
    assert.equal(removed.data.displayName, 'Crew message');
    await Promise.all([tick('2025-02-28T20:00Z'), tick('2025-02-28T20:00Z', reopened)]);
    assert.equal((await save({ sobrietyDate: '2024-02-29' })).status, 200);
    await tick('2025-02-28T20:00Z', reopened);
    const posts = await celebrations(reopened);
    assert.equal(posts.length, 10);
    assert.equal(messageBody(required(posts.at(-1))), '');
    assert.equal((await save({ sobrietyDate: '2025-02-28' })).status, 200);
    await Promise.all([tick('2025-03-07T20:00Z'), tick('2025-03-07T20:00Z', reopened)]);
    assert.equal((await celebrations(reopened)).length, 11);
  });
  assert.equal((await save({ sobrietyDate: null })).status, 200);
  await tick('2026-02-28T20:00Z');
  assert.equal((await celebrations()).length, 11);
  assert.equal((await save({ sobrietyDate: '2024-02-29' })).status, 200);
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: false, reason: 'other' } })).status, 200);
  await tick('2026-02-28T20:00Z');
  assert.equal((await celebrations()).length, 11);
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: true, reason: 'other' } })).status, 200);
  const signIn = await call('/auth/login', { method: 'POST', body: { username: 'milestone-member', password: peerPassword } });
  assert.equal(signIn.status, 204);
  assert.equal((await call('/me', { method: 'PATCH', cookie: signIn.cookie, body: { sobrietyDate: '2024-03-01' } })).status, 200);
  await tick('2024-03-29T20:00Z');
  assert.match(messageBody(required((await celebrations()).at(-1))), /\*\*4 weeks of sobriety!\*\*/);
  assert.equal((await call('/me', { method: 'DELETE', cookie: signIn.cookie, body: { currentPassword: peerPassword } })).status, 204);
  assert.equal((await celebrations()).length, 0);
});

test('legacy automated celebrations keep literal previews when a display name resembles Markdown', async t => {
  const { call, admin, path } = await fixture(t);
  const legacyBody = '🎉 **https://example.invalid** @member-1 is celebrating 1 month of sobriety today.';
  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query(`
      INSERT INTO chat_messages(sender_id, client_id, body, created_at, sobriety_milestone_day)
      VALUES (1, 'sobriety:2026-02-28', ?, ?, '2026-02-28')
    `, [legacyBody, Date.now()]));
  } finally {
    await db.onApplicationShutdown();
  }
  const { data } = await call('/chat/conversations', { cookie: admin });
  assert.equal(data.crew.lastMessage, legacyBody);
  assert.equal(data.crew.lastMessageIsCelebration, true);
  assert.equal(data.crew.lastMessageHasCelebrationMarkdown, undefined);
  const [legacy] = (await call('/chat/crew/messages', { cookie: admin })).data;
  assert.ok('mentions' in legacy);
  assert.equal(legacy.kind, 'sobriety-celebration');
  assert.deepEqual(legacy.mentions, []);
});

test('sobriety celebrations continue on monthly anniversaries after the first year', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-03-15T20:00Z'));
  const { call, admin } = await fixture(t, { pausePush: true });
  const { cookie } = await register(call, await invite(call, admin), 'monthly-milestone-member');
  assert.equal((await call('/me', { method: 'PATCH', cookie, body: {
    displayName: 'Jordan', setupStep: 0, sobrietyDate: '2023-01-31', homeTimeZone: 'America/Los_Angeles', showSobrietyDate: false,
  } })).status, 200);

  for (const at of ['2024-02-28T20:00Z', '2024-02-29T20:00Z', '2024-03-01T02:00Z',
    '2024-03-31T06:59Z', '2024-03-31T07:00Z', '2025-02-27T20:00Z', '2025-03-01T02:00Z']) {
    await call.chatNotices.celebrateSobriety(Date.parse(at));
  }
  const { data } = await call('/chat/crew/messages', { cookie: admin });
  assert.deepEqual(data.filter(row => row.kind === 'sobriety-celebration').map(row => [
    new Date(row.createdAt).toISOString(), messageBody(row).match(/\*\*(.*?) of sobriety!\*\*/)?.[1],
  ]), [
    ['2024-02-29T20:00:00.000Z', '13 months'],
    ['2024-03-31T07:00:00.000Z', '14 months'],
    ['2025-03-01T02:00:00.000Z', '25 months'],
  ]);
});

test('profile photos are bounded, private, and saved with the profile', async t => {
  const { call, admin } = await fixture(t);
  const { cookie } = await register(call, await invite(call, admin), 'photo-peer');
  const patch = (body: unknown) => call('/me', { method: 'PATCH', cookie, body });
  const photo = (bytes: Buffer) => bytes.toString('base64');
  const colored = (width: number, height: number, background: string) =>
    sharp({ create: { width, height, channels: 3, background } }).jpeg();
  const original = await colored(160, 160, 'red').withExif({ IFD0: { Artist: 'Private author' } }).toBuffer();
  const saved = await patch({ displayName: 'Photo Peer', photo: photo(original), email: 'private@example.com', shareEmail: false });
  assert.equal(saved.status, 200);
  assert.match(saved.data.photoUrl ?? '', /^\/api\/crew\/2\/photo\/[a-f0-9]+$/);
  const path = required(saved.data.photoUrl).slice('/api'.length);
  assert.equal((await call(path)).status, 401);
  const image = await call(path, { cookie: admin });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('cache-control'), 'no-store');
  const metadata = await sharp(imageBytes(image.data)).metadata();
  assert.equal(metadata.format, 'jpeg');
  assert.equal(metadata.width, 160);
  assert.equal(metadata.height, 160);
  assert.equal(metadata.exif, undefined);
  const { data: crew } = await call('/crew', { cookie: admin });
  assert.equal(required(crew.find(member => member.id === 2)).photoUrl, saved.data.photoUrl);
  assert.equal(required(crew.find(member => member.id === 2)).email, null);
  assert.ok(JSON.stringify(crew).length < 512);
  assert.equal((await patch({ displayName: 'Edited' })).data.photoUrl, saved.data.photoUrl);
  const email = 'updated-private@example.com';
  const updatedEmail = await patch({ email });
  assert.equal(updatedEmail.status, 200);
  assert.equal(updatedEmail.data.email, email);
  assert.equal(updatedEmail.data.photoUrl, saved.data.photoUrl);
  const wrongDimensions = await colored(160, 100, 'red').toBuffer();
  const png = await colored(160, 160, 'red').png().toBuffer();
  const truncated = Buffer.concat([original.subarray(0, -80), original.subarray(-2)]);
  for (const bad of [42, '%%%=', photo(png), photo(wrongDimensions), photo(truncated), photo(Buffer.alloc(64 * 1024))]) {
    assert.equal((await patch({ displayName: 'Must not save', photo: bad })).status, 400);
  }
  assert.equal((await patch({ phone: 'invalid', photo: null })).status, 400);
  const { data: unchanged } = await call('/me', { cookie });
  assert.equal(unchanged.displayName, 'Edited');
  assert.equal(unchanged.photoUrl, saved.data.photoUrl);

  const replacement = await patch({ photo: photo(await colored(160, 160, 'blue').toBuffer()) });
  assert.equal(replacement.status, 200);
  assert.notEqual(replacement.data.photoUrl, saved.data.photoUrl);
  assert.equal(replacement.data.email, email);
  assert.equal(replacement.data.shareEmail, false);
  assert.equal((await call(path, { cookie: admin })).status, 404);
  const newPath = required(replacement.data.photoUrl).slice('/api'.length);
  assert.equal((await call(newPath, { cookie: admin })).status, 200);
  assert.equal((await patch({ photo: null })).data.photoUrl, null);
  assert.equal((await call(newPath, { cookie: admin })).status, 404);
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
  assert.equal((await call(`/links/${oldToken}`)).status, 404);
  assert.deepEqual((await call(`/links/${newToken}`)).data, { kind: 'reset' });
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
  assert.equal(links[0].createdBy, 'Crew member');
  assert.equal((await call(`/admin/links/${links[0].id}`, { method: 'DELETE', cookie: admin })).status, 204);
  assert.equal((await call(`/links/${peerInvite}`)).status, 404);
  assert.equal((await call('/admin/links', { cookie: admin })).data[0].status, 'revoked');
  const toRevoke = (await reset()).data.token;
  assert.equal((await call(`/links/${toRevoke}`)).status, 200);
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await call(`/links/${toRevoke}`)).status, 404);
  assert.equal((await call('/me', { cookie: replacement.cookie })).status, 401);
  assert.equal((await call('/auth/login', { method: 'POST', body: { username: 'crew-peer', password: replacementPassword } })).status, 401);
  assert.equal((await call('/crew', { cookie: admin })).data.length, 1);

  const reactivate = (body: unknown) => call('/admin/members/2', { method: 'PATCH', cookie: admin, body });
  for (const body of [{ active: 'true' }, { active: null }, { active: true, isAdmin: false }]) {
    assert.equal((await reactivate(body)).status, 400);
  }
  assert.equal((await call('/crew', { cookie: admin })).data.length, 1);
  const restored = await reactivate({ active: true });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.active, true);
  assert.equal(restored.data.isAdmin, true);
  assert.equal((await call('/crew', { cookie: admin })).data.some(member => member.id === 2), true);
  assert.equal((await call(`/links/${toRevoke}`)).status, 404);
  assert.equal((await call('/me', { cookie: replacement.cookie })).status, 401);
  const signedBackIn = await call('/auth/login', {
    method: 'POST', body: { username: 'crew-peer', password: replacementPassword },
  });
  assert.equal(signedBackIn.status, 204);
  assert.equal((await call('/admin/members', { cookie: signedBackIn.cookie })).status, 200);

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
    assert.equal((await call(`/links/${token}`)).status, 404);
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
  const create = (meetingSpot: unknown) => call('/meetups', {
    method: 'POST', cookie: admin,
    body: { title: 'Fall back', startDate: '2026-11-01', endDate: '2026-11-01', durationMinutes: 60, meetingSpot },
  });
  for (const invalid of [15, 'x'.repeat(201)]) assert.equal((await create(invalid)).status, 400);
  const { status, data: event } = await create('  Library lobby  ');
  assert.equal(status, 201);
  const path = `/meetups/${event.id}` as const;
  const save = (cookie: Session, windows: readonly UtcWindow[]) => call('/me/availability', {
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
  assert.deepEqual((await call('/me/availability', { cookie: admin })).data, { windows: organizerWindows, weekly: [], homeTimeZone: legacyTimeZone });
  assert.deepEqual((await call('/me/availability', { cookie: guest })).data, { windows: [], weekly: [], homeTimeZone: legacyTimeZone });
  assert.equal('windows' in organizer, false);
  assert.equal(organizer.responded, 2);
  assert.equal(organizer.total, 3);
  assert.equal(emptyGuest.meetingSpot, 'Library lobby');
  assert.deepEqual(organizer.suggestions, [
    { start: '2026-11-01T07:49:00.000Z', end: '2026-11-01T08:49:00.000Z', count: 2, includesMe: true },
  ]);
  assert.deepEqual(emptyGuest.suggestions, []);
  assert.equal((await save(peer, [])).status, 204);
  assert.equal((await call(path, { cookie: admin })).data.responded, 1);
  assert.equal((await save(peer, guestWindows)).status, 204);

  const propose = (cookie: Session, start: string) => call(path + '/proposal', {
    method: 'POST', cookie, body: { start, proposalVersion: 0 },
  });
  const confirm = (cookie: Session, proposalVersion: number) => call(path + '/confirm', {
    method: 'POST', cookie, body: { proposalVersion },
  });
  const chosen = '2026-11-01T07:49:00.000Z';
  assert.equal((await propose(peer, chosen)).status, 403);
  assert.equal((await propose(admin, '2026-11-02T06:00:00.000Z')).status, 400);
  assert.equal((await propose(admin, '2026-11-02T07:01:00.000Z')).status, 400);
  assert.equal((await propose(admin, chosen)).status, 204);
  assert.equal((await confirm(peer, 1)).status, 403);
  assert.equal((await confirm(admin, 1)).status, 204);
  assert.equal((await confirm(admin, 1)).status, 409);
  assert.equal((await save(peer, [])).status, 204);
  const confirmed = (await call(path, { cookie: guest })).data;
  assert.equal(confirmed.confirmedStart, chosen);
  assert.equal(confirmed.meetingSpot, 'Library lobby');
  assert.equal((await call('/meetups', { cookie: guest })).data[0].confirmedStart, chosen);
});

test('virtual meetup confirmation and join use one private room per proposal', async t => {
  const startTime = Date.parse('2026-11-01T19:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: startTime - 30 * minute });
  const previousKey = process.env.DAILY_API_KEY;
  delete process.env.DAILY_API_KEY;
  t.after(() => {
    if (previousKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = previousKey;
  });
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-daily-'));
  const path = join(directory, 'test.sqlite');
  const verifierPath = join(directory, 'root.verifier');
  const hash = await hashPassword('test');
  await writeFile(verifierPath, hash);
  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query(`
      INSERT INTO members(username, display_name, password_hash, is_admin)
      VALUES ('daily-host', 'Daily Host', ?, 0), ('daily-admin', 'Daily Admin', ?, 1),
             ('daily-peer', 'Daily Peer', ?, 0)
    `, [hash, hash, hash]));
  } finally {
    await db.onApplicationShutdown();
  }
  const call = await start(t, path, directory, verifierPath, true);
  const login = async (username: string) =>
    required((await call('/auth/login', { method: 'POST', body: { username, password: 'test' } })).cookie);
  const [host, admin, peer, root] = await Promise.all(['daily-host', 'daily-admin', 'daily-peer', 'dylanh'].map(login));
  const realFetch = globalThis.fetch;
  let failCreate = true;
  let loseCreateResponse = true;
  let unsafeRoomUrl = false;
  let failToken = false;
  let failDelete = false;
  const rooms = new Map<string, { name: string; privacy: string; url: string; config: Record<string, unknown> }>();
  const deleted: string[] = [];
  const tokens: Record<string, unknown>[] = [];
  let creations = 0;
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith(call.origin + '/api/')) return realFetch(url, init);
    const target = new URL(String(url));
    assert.equal(target.origin, 'https://api.daily.co');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer mocked-key');
    assert.ok(init?.signal);
    if (target.pathname === '/v1/rooms' && init.method === 'POST') {
      creations++;
      if (failCreate) return new Response(null, { status: 503 });
      const { name, privacy, properties } = JSON.parse(String(init.body));
      if (rooms.has(name)) return new Response(null, { status: 400 });
      const room = { name, privacy, url: `https://crew-test.daily.co/${name}`, config: properties };
      rooms.set(name, room);
      if (loseCreateResponse) throw new Error('Response lost after Daily created the room');
      return Response.json(room);
    }
    if (target.pathname === '/v1/meeting-tokens' && init.method === 'POST') {
      tokens.push(JSON.parse(String(init.body)).properties);
      return failToken ? Response.json({ token: [] }) : Response.json({ token: 'mocked.meeting.token' });
    }
    const name = target.pathname.replace('/v1/rooms/', '');
    if (init.method === 'DELETE') {
      deleted.push(name);
      if (failDelete) return new Response(null, { status: 503 });
      const present = rooms.delete(name);
      return new Response(null, { status: present ? 200 : 404 });
    }
    const room = rooms.get(name);
    if (!room) return new Response(null, { status: 404 });
    return Response.json(unsafeRoomUrl ? { ...room, url: `https://crew-test.daily.co.example.test/${name}` } : room);
  });

  const write = <P extends string>(endpoint: P, cookie: Session, body?: unknown) =>
    call(endpoint, { method: 'POST', cookie, body });
  const form = { title: 'Virtual crew chat', startDate: '2026-11-01', endDate: '2026-11-01', durationMinutes: 30 };
  const legacy = await write('/meetups', host, form);
  assert.equal(legacy.status, 201);
  const legacyPath = `/meetups/${legacy.data.id}` as const;
  const legacyDetail = (await call(legacyPath, { cookie: peer })).data;
  assert.equal(legacyDetail.meetingSpot, null);
  assert.equal(legacyDetail.meetupType, 'inPerson');
  assert.equal((await write(`${legacyPath}/join`, host)).status, 409);
  assert.equal((await write('/meetups', host, { ...form, meetupType: 'other' })).status, 400);
  // The proposed UTC instant falls on November 2 in the meetup's planning zone.
  const created = await write('/meetups', host, { ...form, startDate: '2026-11-02', endDate: '2026-11-02',
    planningTimeZone: 'Asia/Tokyo', meetupType: 'virtual', meetingSpot: 'Old physical location', meetingAddress: '10 Park Avenue' });
  assert.equal(created.status, 201);
  const meetup = `/meetups/${created.data.id}` as const;
  const read = (cookie: Session = host) => call(meetup, { cookie });
  const summary = async () => required((await call('/meetups', { cookie: peer })).data.find(row => row.id === created.data.id));
  const propose = (start: number, proposalVersion: number) =>
    write(`${meetup}/proposal`, host, { start: new Date(start).toISOString(), proposalVersion });
  const confirm = (proposalVersion: number, cookie: Session = host) =>
    write(`${meetup}/confirm`, cookie, { proposalVersion });
  const joinCall = (cookie?: Session, body?: unknown) => write(`${meetup}/join`, cookie, body);
  assert.equal((await read()).data.meetingSpot, null);
  assert.equal((await read()).data.meetingAddress, null);
  assert.equal((await read()).data.planningTimeZone, 'Asia/Tokyo');
  assert.equal((await call('/meetups', { cookie: host })).data.length, 2);
  assert.equal((await joinCall()).status, 401);
  assert.equal((await joinCall(host)).status, 409);
  assert.equal((await call('/me/availability', {
    method: 'PUT', cookie: host, body: { weekly: [], windows: [
      { start: new Date(startTime).toISOString(), end: new Date(startTime + 210 * minute).toISOString() },
    ] },
  })).status, 204);
  assert.equal((await propose(startTime, 0)).status, 204);
  assert.equal((await write(`${meetup}/rsvp`, peer, { proposalVersion: 1, answer: 'yes' })).status, 204);
  assert.equal((await confirm(1, admin)).status, 403);
  const missing = await confirm(1);
  assert.equal(missing.status, 503);
  assert.match(errorMessage(missing.data), /not configured/i);
  process.env.DAILY_API_KEY = 'mocked-key';
  assert.equal((await confirm(1)).status, 503);
  assert.equal((await read(peer)).data.rsvp, 'yes');
  assert.equal((await read()).data.confirmedStart, null);
  assert.equal((await summary()).hasVideoCall, false);
  failCreate = false;
  assert.equal((await confirm(1)).status, 503);
  loseCreateResponse = false;
  unsafeRoomUrl = true;
  assert.equal((await confirm(1)).status, 503);
  assert.equal((await read()).data.confirmedStart, null);
  unsafeRoomUrl = false;
  const concurrent = await Promise.all([confirm(1), confirm(1)]);
  assert.ok(concurrent.some(result => result.status === 204));
  assert.equal(creations, 4);
  assert.equal(rooms.size, 1);
  const ready = await summary();
  assert.equal(ready.hasVideoCall, true);
  assert.doesNotMatch(JSON.stringify(ready), /daily\.co|daily_room/);
  const room = required([...rooms.values()][0]);
  assert.equal(room.privacy, 'private');
  assert.equal(room.config.enable_knocking, false);
  assert.equal(room.config.nbf, (startTime - 15 * minute) / 1000);
  assert.equal(room.config.exp, (startTime + 90 * minute) / 1000);
  assert.equal(room.config.eject_at_room_exp, true);
  assert.equal((await joinCall(host)).status, 409);
  assert.equal(tokens.length, 0);
  const editLegacy = (body: unknown) => call(legacyPath, { method: 'PATCH', cookie: host, body });
  assert.equal((await editLegacy({ meetingAddress: '10 Park Avenue' })).status, 204);
  assert.equal((await write(`${legacyPath}/proposal`, host, { start: new Date(startTime).toISOString(), proposalVersion: 0 })).status, 204);
  assert.equal((await write(`${legacyPath}/rsvp`, peer, { answer: 'yes', proposalVersion: 1 })).status, 204);
  assert.equal((await write(`${legacyPath}/confirm`, host, { proposalVersion: 1 })).status, 204);
  const legacyRead = async () => (await call(legacyPath, { cookie: peer })).data;
  const beforeConversion = await legacyRead();
  loseCreateResponse = true;
  assert.equal((await editLegacy({ meetupType: 'virtual', title: 'Updated title' })).status, 503);
  assert.deepEqual(await legacyRead(), beforeConversion);
  assert.equal(rooms.size, 1);
  loseCreateResponse = false;
  assert.equal((await editLegacy({ meetupType: 'virtual', title: 'Updated title' })).status, 204);
  const converted = await legacyRead();
  assert.equal(converted.meetingAddress, null);
  assert.deepEqual([converted.meetupType, converted.title, converted.confirmedStart, converted.rsvp, converted.proposalVersion],
    ['virtual', 'Updated title', beforeConversion.confirmedStart, 'yes', 1]);
  assert.equal((await editLegacy({ meetupType: 'inPerson', meetingSpot: 'Coffee shop' })).status, 204);
  assert.equal(rooms.size, 1);
  assert.equal((await legacyRead()).confirmedStart, beforeConversion.confirmedStart);
  assert.equal((await legacyRead()).rsvp, 'yes');
  deleted.length = 0;
  const opensAt = startTime - 15 * minute;
  t.mock.timers.setTime(opensAt);
  assert.equal((await joinCall(undefined)).status, 401);
  failToken = true;
  assert.equal((await joinCall(host)).status, 503);
  failToken = false;
  const organizer = await joinCall(host);
  const member = await joinCall(admin, { is_owner: true, room_name: 'another-room' });
  const ordinaryMember = await joinCall(peer);
  assert.equal((await call('/admin/members/3', { cookie: admin, method: 'PATCH', body: { active: false } })).status, 200);
  assert.equal((await joinCall(peer)).status, 401);
  for (const response of [organizer, member, ordinaryMember]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(response.data, { url: room.url + '?t=mocked.meeting.token' });
  }
  assert.deepEqual(tokens.slice(-3).map(token => token.is_owner), [true, false, false]);
  assert.deepEqual(tokens.slice(-3).map(token => token.permissions), [undefined, { canAdmin: false }, { canAdmin: false }]);
  assert.deepEqual(tokens.slice(-3).map(token => token.user_name), ['Daily Host', 'Daily Admin', 'Daily Peer']);
  for (const token of tokens) {
    assert.equal(token.room_name, room.name);
    assert.ok(Number(token.exp) > opensAt / 1000 && Number(token.exp) <= opensAt / 1000 + 300);
  }
  for (const response of [await read(), await call('/meetups', { cookie: admin })]) {
    assert.doesNotMatch(JSON.stringify(response.data), /daily\.co|mocked\.meeting\.token|daily_room|mocked-key/);
    assert.match(JSON.stringify(response.data), /"meetupType":"virtual"/);
  }
  t.mock.timers.setTime(startTime + 90 * minute);
  assert.equal((await joinCall(host)).status, 409);

  assert.equal((await write(`${meetup}/proposal`, host, {
    start: new Date(startTime + 130 * minute).toISOString(), durationMinutes: 45, proposalVersion: 1,
  })).status, 204);
  assert.deepEqual(deleted, [room.name]);
  assert.equal((await read()).data.planningTimeZone, 'Asia/Tokyo');
  assert.equal((await joinCall(host)).status, 409);
  assert.equal((await confirm(2)).status, 204);
  const replacement = required([...rooms.values()][0]);
  assert.notEqual(replacement.name, room.name);
  assert.equal((await call(meetup, { method: 'PATCH', cookie: host, body: { meetupType: 'inPerson' } })).status, 204);
  assert.equal((await read()).data.confirmedStart, new Date(startTime + 130 * minute).toISOString());
  assert.equal((await joinCall(host)).status, 409);
  assert.deepEqual(deleted, [room.name, replacement.name]);
  assert.equal((await propose(startTime + 145 * minute, 2)).status, 204);
  assert.equal((await call(meetup, { method: 'PATCH', cookie: host, body: { meetupType: 'virtual' } })).status, 204);
  assert.equal((await confirm(3)).status, 204);
  const canceled = required([...rooms.values()][0]);
  const log = t.mock.method(console, 'warn', () => {});
  failDelete = true;
  assert.equal((await call(meetup, { method: 'DELETE', cookie: host })).status, 204);
  assert.equal((await joinCall(host)).status, 404);
  assert.deepEqual(deleted, [room.name, replacement.name, canceled.name]);
  assert.equal(log.mock.callCount(), 1);

  failDelete = false;
  async function createConfirmed(cookie: string) {
    const next = await write('/meetups', cookie, { ...form, meetupType: 'virtual' });
    assert.equal(next.status, 201);
    const nextPath = `/meetups/${next.data.id}` as const;
    const start = new Date(startTime + 150 * minute).toISOString();
    const end = new Date(startTime + 200 * minute).toISOString();
    assert.equal((await call('/me/availability', {
      method: 'PUT', cookie, body: { weekly: [], windows: [{ start, end }] },
    })).status, 204);
    assert.equal((await write(`${nextPath}/proposal`, cookie, { start, proposalVersion: 0 })).status, 204);
    assert.equal((await write(`${nextPath}/confirm`, cookie, { proposalVersion: 1 })).status, 204);
    return { nextPath, room: required([...rooms.values()].at(-1)) };
  }
  const organized = await createConfirmed(host);
  assert.equal((await call('/admin/members/1', {
    method: 'DELETE', cookie: root, body: { reason: 'impersonation' },
  })).status, 204);
  assert.equal((await write(`${organized.nextPath}/join`, admin)).status, 404);
  assert.equal(deleted.at(-1), organized.room.name);
  assert.equal((await call('/admin/members/3', { cookie: admin, method: 'PATCH', body: { active: true } })).status, 200);
  const self = await login('daily-peer');
  const selfOrganized = await createConfirmed(self);
  const quickFields = { title: 'Quick video call', meetupType: 'virtual', startsAt: Date.now() + minute };
  assert.equal((await write('/spontaneous', self, { ...quickFields, clientId: 'self-call' })).status, 201);
  const selfInviteRoom = required([...rooms.values()].at(-1));
  assert.equal((await call('/me', { method: 'DELETE', cookie: self, body: { currentPassword: 'test' } })).status, 204);
  assert.equal((await call('/me', { cookie: self })).status, 401);
  assert.equal((await write(`${selfOrganized.nextPath}/join`, admin)).status, 404);
  assert.equal(rooms.has(selfOrganized.room.name), false);
  assert.equal(rooms.has(selfInviteRoom.name), false);
  const reset = await createConfirmed(admin);
  assert.equal((await write('/spontaneous', admin, { ...quickFields, clientId: 'reset-call' })).status, 201);
  const resetInviteRoom = required([...rooms.values()].at(-1));
  const previousDemoFlag = process.env.DEMO_SCENARIOS;
  process.env.DEMO_SCENARIOS = '1';
  t.after(() => {
    if (previousDemoFlag === undefined) delete process.env.DEMO_SCENARIOS;
    else process.env.DEMO_SCENARIOS = previousDemoFlag;
  });
  assert.equal((await write('/admin/database/reset', root, { currentPassword: 'test', scenario: 'crew-demo' })).status, 204);
  assert.equal(rooms.has(reset.room.name), false);
  assert.equal(rooms.has(resetInviteRoom.name), false);
  assert.equal((await write(`${reset.nextPath}/join`, await login('dylanh'))).status, 404);
  assert.equal(rooms.size, 1);
});

test('meetup descriptions are optional plain text and persist for crew members', async t => {
  const { call, admin, path } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'description-peer');
  const create = (description: unknown) => call('/meetups', {
    method: 'POST', cookie: admin,
    body: { title: 'Crew coffee', startDate: '2027-01-05', endDate: '2027-01-05', durationMinutes: 60, description },
  });
  const read = (id: number) => call(`/meetups/${id}`, { cookie: peer });
  const description = 'Bring a mug.\n\nMeet by the <b>patio</b>.';
  const created = await create(`\n ${description}  `);
  assert.equal(created.status, 201);
  const detail = await read(created.data.id);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.description, description);

  const reopened = await openDatabase(path);
  try {
    const [saved] = await reopened.run(db => db.query('SELECT description FROM meetups WHERE id = ?', [created.data.id]));
    assert.equal(saved.description, description);
  } finally {
    await reopened.onApplicationShutdown();
  }

  for (const blank of [undefined, null, '', ' \n\t ']) {
    const result = await create(blank);
    assert.equal(result.status, 201);
    assert.equal((await read(result.data.id)).data.description, null);
  }
  for (const invalid of [15, {}, 'x'.repeat(2001)]) assert.equal((await create(invalid)).status, 400);
  assert.equal((await create('x'.repeat(2000))).status, 201);
});

test('activity ideas separate private interest from a single public volunteer', async t => {
  const { call, admin } = await fixture(t);
  const peer = await register(call, await invite(call, admin), 'idea-peer');
  assert.equal((await call('/activity-ideas')).status, 401);
  const created = await call('/activity-ideas', {
    method: 'POST', cookie: admin, body: { title: 'Board games', description: 'Bring a favorite.' },
  });
  assert.equal(created.status, 201);
  const idea = `/activity-ideas/${created.data.id}` as const;
  assert.deepEqual(created.data, {
    id: created.data.id, title: 'Board games', description: 'Bring a favorite.', authorName: adminCredentials.username,
    interested: false, interestCount: 0, volunteerName: null, canConvert: false, canClose: true,
    meetupId: null, state: 'open', expiresAt: created.data.expiresAt,
  });
  for (let index = 0; index < 2; index++) {
    assert.equal((await call(idea + '/interest', { method: 'PUT', cookie: peer.cookie, body: { interested: true } })).status, 204);
  }
  const [first, second] = await Promise.all([admin, peer.cookie].map(cookie =>
    call(idea + '/volunteer', { method: 'PUT', cookie, body: { volunteering: true } })));
  assert.deepEqual([first.status, second.status].sort(), [204, 409]);
  const winner = first.status === 204 ? admin : peer.cookie;
  const loser = first.status === 204 ? peer.cookie : admin;
  assert.equal((await call(idea + '/volunteer', { method: 'PUT', cookie: loser, body: { volunteering: false } })).status, 409);
  const result = (await call(idea, { cookie: admin })).data;
  assert.equal(result.interestCount, 1);
  assert.equal(result.interested, false);
  assert.equal(typeof result.volunteerName, 'string');
  assert.equal('interests' in result, false);
  assert.equal((await call(idea + '/volunteer', { method: 'PUT', cookie: winner, body: { volunteering: false } })).status, 204);
  assert.equal((await call(idea + '/interest', { method: 'PUT', cookie: peer.cookie, body: { interested: false } })).status, 204);
  assert.equal((await call(idea, { cookie: admin })).data.interestCount, 0);
});

test('activity idea conversion is atomic, idempotent, and starts with fresh meetup replies', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const { cookie: peer } = await register(call, await invite(call, admin), 'idea-organizer');
  const outbox = await pushOutbox(path, [admin], ['proposal', 'invitation']);
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const start = `${date}T20:00:00.000Z`;
  const availability = await call('/me/availability', { method: 'PUT', cookie: peer, body: {
    windows: [{ start, end: `${date}T21:00:00.000Z` }], weekly: [],
  } });
  assert.equal(availability.status, 204);
  const { data: { id: sourceIdeaId } } = await call('/activity-ideas', {
    method: 'POST', cookie: admin, body: { title: 'Board games' },
  });
  const idea = `/activity-ideas/${sourceIdeaId}` as const;
  const body = { sourceIdeaId, title: 'Board games', startDate: date, endDate: date, durationMinutes: 60, start };
  const convert = (cookie: Session) => call('/meetups', { method: 'POST', cookie, body });
  assert.equal((await convert(undefined)).status, 401);
  assert.equal((await convert(admin)).status, 403);
  assert.equal((await call(idea + '/close', { method: 'POST', cookie: peer })).status, 403);
  assert.equal((await call(idea + '/interest', { method: 'PUT', cookie: admin, body: { interested: true } })).status, 204);
  assert.equal((await call(idea + '/volunteer', { method: 'PUT', cookie: peer, body: { volunteering: true } })).status, 204);
  assert.equal((await call('/meetups', { method: 'POST', cookie: peer, body: { ...body,
    recurrence: { key: 'idea-series', endDate: date, acknowledgeDst: true },
  } })).status, 400);
  assert.equal((await call(idea, { cookie: peer })).data.canConvert, true);
  assert.deepEqual(await outbox(), []);

  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query(`CREATE TRIGGER fail_idea_conversion BEFORE UPDATE OF meetup_id ON activity_ideas
      BEGIN SELECT RAISE(ABORT, 'test rollback'); END`));
    assert.equal((await convert(peer)).status, 500);
    assert.deepEqual((await call('/meetups', { cookie: admin })).data, []);
    assert.equal((await call(idea, { cookie: admin })).data.state, 'open');
    assert.deepEqual(await outbox(), []);
    await db.run(sql => sql.query('DROP TRIGGER fail_idea_conversion'));

    const results = await Promise.all([convert(peer), convert(peer)]);
    assert.deepEqual(results.map(result => result.status), [201, 201]);
    assert.deepEqual(results[0].data, results[1].data);
    const meetupId = results[0].data.id;
    assert.equal((await call(idea, { cookie: admin })).data.meetupId, meetupId);
    assert.equal((await call('/meetups', { cookie: admin })).data.length, 1);
    assert.equal((await call(`/meetups/${meetupId}`, { cookie: admin })).data.rsvp, null);
    assert.deepEqual(await db.run(sql => sql.query('SELECT * FROM meetup_rsvps')), []);
    assert.deepEqual((await outbox()).map(row => row.category), ['proposal']);
    assert.equal((await call(`/meetups/${meetupId}`, { method: 'DELETE', cookie: peer })).status, 204);
    const terminal = (await call(idea, { cookie: admin })).data;
    assert.equal(terminal.state, 'converted');
    assert.equal(terminal.meetupId, null);
    assert.equal((await convert(peer)).status, 409);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('activity ideas enforce server-clock expiry and serialize closing with conversion', async t => {
  const { call, admin } = await fixture(t);
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  const post = (title: string, description?: string) => call('/activity-ideas', {
    method: 'POST', cookie: admin, body: { title, description },
  });
  assert.equal((await post('  ')).status, 400);
  assert.equal((await post('x'.repeat(121))).status, 400);
  assert.equal((await post('Hike', 'x'.repeat(2001))).status, 400);
  assert.equal((await post('x'.repeat(120), 'x'.repeat(2000))).status, 201);
  const { data: older } = await post('Hike');
  const { data: newer } = await post('Coffee');
  const paths = [older, newer].map(idea => `/activity-ideas/${idea.id}` as const);
  const offer = (path: string) => call(path + '/volunteer', { method: 'PUT', cookie: admin, body: { volunteering: true } });
  const close = (path: string) => call(path + '/close', { method: 'POST', cookie: admin });
  const date = new Date(now + 40 * 86_400_000).toISOString().slice(0, 10);
  const convert = (sourceIdeaId: number) => call('/meetups', { method: 'POST', cookie: admin, body: {
    sourceIdeaId, title: 'Reused plan', startDate: date, endDate: date, durationMinutes: 60,
  } });
  const deadline = now + 30 * 86_400_000;
  assert.equal(older.expiresAt, deadline);
  assert.deepEqual((await call('/activity-ideas', { cookie: admin })).data.slice(0, 2).map(idea => idea.id), [newer.id, older.id]);
  assert.equal((await offer(paths[1])).status, 204);
  const [closed, converted] = await Promise.all([close(paths[1]), convert(newer.id)]);
  assert.ok((closed.status === 204 && converted.status === 409) || (closed.status === 409 && converted.status === 201));
  assert.equal((await call(paths[1], { cookie: admin })).data.state, closed.status === 204 ? 'closed' : 'converted');
  assert.equal((await call('/meetups', { cookie: admin })).data.length, converted.status === 201 ? 1 : 0);
  clock.mock.mockImplementation(() => deadline - 1);
  // Sign in again so the session stays valid across the idea’s expiry boundary.
  const cookie = (await call('/auth/login', { method: 'POST', body: adminCredentials })).cookie;
  assert.ok(cookie);
  assert.equal((await call(paths[0], { cookie })).data.state, 'open');
  const offerWithFreshSession = (path: string) => call(path + '/volunteer', {
    method: 'PUT', cookie, body: { volunteering: true },
  });
  assert.equal((await offerWithFreshSession(paths[0])).status, 204);
  clock.mock.mockImplementation(() => deadline);
  assert.equal((await call(paths[0], { cookie })).data.state, 'expired');
  for (const [suffix, method, body] of [['interest', 'PUT', { interested: true }],
    ['volunteer', 'PUT', { volunteering: false }], ['close', 'POST', undefined]] as const) {
    assert.equal((await call(paths[0] + '/' + suffix, { method, cookie, body })).status, 409);
  }
  assert.equal((await call('/meetups', { method: 'POST', cookie, body: { sourceIdeaId: older.id } })).status, 409);
});

test('activity ideas anonymize deleted authors and release deactivated volunteers', async t => {
  const { call, admin, path } = await fixture(t);
  const { cookie: member } = await register(call, await invite(call, admin), 'idea-author');
  const { id } = (await call('/me', { cookie: member })).data;
  const { data: idea } = await call('/activity-ideas', { method: 'POST', cookie: member, body: { title: 'Walk' } });
  const url = `/activity-ideas/${idea.id}` as const;
  const offer = (cookie: Session) => call(url + '/volunteer', { method: 'PUT', cookie, body: { volunteering: true } });
  const view = async () => (await call(url, { cookie: admin })).data;
  assert.equal((await offer(member)).status, 204);
  assert.equal((await call(url + '/interest', { method: 'PUT', cookie: member, body: { interested: true } })).status, 204);
  assert.equal((await view()).interestCount, 1);
  assert.equal((await call(`/admin/members/${id}`, { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await offer(member)).status, 401);
  assert.equal((await view()).interestCount, 0);
  assert.equal((await view()).volunteerName, null);
  assert.equal((await offer(admin)).status, 204);
  assert.equal((await call(`/admin/members/${id}`, { method: 'PATCH', cookie: admin, body: { active: true } })).status, 200);
  const login = await call('/auth/login', { method: 'POST', body: { username: 'idea-author', password: peerPassword } });
  assert.equal(login.status, 204);
  assert.equal((await view()).interestCount, 1);
  assert.equal((await view()).volunteerName, adminCredentials.username);
  assert.equal((await call(url + '/volunteer', { method: 'PUT', cookie: admin, body: { volunteering: false } })).status, 204);
  assert.equal((await offer(login.cookie)).status, 204);
  assert.equal((await call('/me', { method: 'DELETE', cookie: login.cookie, body: { currentPassword: peerPassword } })).status, 204);
  const deleted = await view();
  assert.equal(deleted.state, 'open');
  assert.equal(deleted.authorName, null);
  assert.equal(deleted.volunteerName, null);
  assert.equal(deleted.interestCount, 0);
  const db = await openDatabase(path);
  try {
    assert.deepEqual(await db.run(sql => sql.query('SELECT * FROM activity_idea_interests')), []);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('meetup change streams require an active session and only send meetup IDs', async t => {
  const { call, admin } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'stream-peer')).cookie;
  const signal = AbortSignal.timeout(5000);
  const events = '/meetups/events';
  assert.equal((await call(events, { signal })).status, 401);
  const stream = await call(events, { cookie: peer, signal });
  assert.equal(stream.status, 200);
  assert.equal(stream.headers.get('cache-control'), 'no-store');
  const reader = stream.data.pipeThrough(new TextDecoderStream()).getReader();
  const organizerStream = await call(events, { cookie: admin, signal });
  assert.equal(organizerStream.status, 200);
  const organizerReader = organizerStream.data.pipeThrough(new TextDecoderStream()).getReader();
  try {
    const create = (title: string) => call('/meetups', {
      method: 'POST', cookie: admin, body: {
        title, startDate: '2099-01-03', endDate: '2099-01-03', durationMinutes: 60,
        start: '2099-01-03T18:00:00.000Z', acknowledgeAvailability: true,
      },
    });
    assert.equal((await create('')).status, 400);
    const created = await create('Private meetup title');
    assert.equal(created.status, 201);
    const createdEvent = { value: `data: ${created.data.id}\n\n`, done: false };
    assert.deepEqual(await reader.read(), createdEvent);
    assert.deepEqual(await organizerReader.read(), createdEvent);
    const path = `/meetups/${created.data.id}` as const;
    assert.equal((await call(path, { method: 'PATCH', cookie: admin, body: { title: 'Edited' } })).status, 204);
    assert.deepEqual(await reader.read(), createdEvent);
    assert.deepEqual(await organizerReader.read(), createdEvent);
    const rsvp = () => call(`${path}/rsvp`, { method: 'POST', cookie: peer, body: { answer: 'yes', proposalVersion: 1 } });
    assert.equal((await rsvp()).status, 204);
    assert.deepEqual(await reader.read(), createdEvent);
    assert.deepEqual(await organizerReader.read(), createdEvent);
    assert.equal((await rsvp()).status, 204);
    const next = await create('Broadcast after the RSVP event');
    assert.equal(next.status, 201);
    const nextEvent = { value: `data: ${next.data.id}\n\n`, done: false };
    assert.deepEqual(await reader.read(), nextEvent);
    assert.deepEqual(await organizerReader.read(), nextEvent);
    assert.equal((await call(path, { method: 'DELETE', cookie: admin })).status, 204);
    assert.deepEqual(await reader.read(), createdEvent);
    assert.equal((await call('/auth/logout', { method: 'POST', cookie: peer })).status, 204);
    assert.equal((await create('Do not notify revoked sessions')).status, 201);
    assert.equal((await reader.read()).done, true);
    assert.equal((await call(events, { cookie: peer, signal })).status, 401);
  } finally {
    await Promise.allSettled([reader.cancel(), organizerReader.cancel()]);
  }
});

test('exact meetup proposals require a boolean availability acknowledgment and preserve saved hours', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const invitee = (await register(call, await invite(call, admin), 'one-off-invitee')).cookie;
  const organizerAvailability = { windows: [], weekly: [{ days: [1], start: '09:00', end: '11:00', exceptions: [] }] };
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: admin, body: organizerAvailability })).status, 204);
  const saved = (await call('/me/availability', { cookie: admin })).data;
  const body = { title: 'One-off meetup', startDate: '2026-11-01', endDate: '2026-11-01', durationMinutes: 60 };
  const create = (changes: object = {}) => call('/meetups', {
    method: 'POST', cookie: admin, body: { ...body, start: '2026-11-01T19:00:00.000Z', ...changes },
  });
  for (const changes of [{}, { acknowledgeAvailability: false }, { acknowledgeAvailability: 'true' }, { acknowledgeAvailability: null }]) {
    assert.equal((await create(changes)).status, 400);
  }
  const created = await create({ acknowledgeAvailability: true });
  assert.equal(created.status, 201);
  assert.equal((await create({ start: undefined, acknowledgeAvailability: true })).status, 400);
  assert.equal((await create({ start: '2026-11-02T18:00:00.000Z', startDate: '2026-11-02', endDate: '2026-11-02',
    acknowledgeAvailability: 'true' })).status, 400);
  const path = `/meetups/${created.data.id}` as const;
  assert.equal((await call(path, { cookie: admin })).data.proposedStart, '2026-11-01T19:00:00.000Z');
  const propose = (changes: object = {}, cookie = admin) => call(`${path}/proposal`, {
    method: 'POST', cookie, body: { start: '2026-11-01T20:00:00.000Z', proposalVersion: 1, ...changes },
  });
  for (const changes of [{}, { acknowledgeAvailability: false }, { acknowledgeAvailability: 'true' }, { acknowledgeAvailability: null }]) {
    assert.equal((await propose(changes)).status, 400);
  }
  assert.equal((await propose({ acknowledgeAvailability: true }, invitee)).status, 403);
  assert.equal((await propose({ acknowledgeAvailability: true, start: '2026-11-03T20:00:00.000Z' })).status, 400);
  assert.equal((await propose({ acknowledgeAvailability: true, start: '2026-11-03T20:00:00.000Z', nearby: true })).status, 400);
  assert.equal((await propose({ acknowledgeAvailability: true })).status, 204);
  const replacement = (await call(path, { cookie: admin })).data;
  assert.equal(replacement.proposedStart, '2026-11-01T20:00:00.000Z');
  assert.equal(replacement.proposalVersion, 2);
  assert.deepEqual((await call('/me/availability', { cookie: admin })).data, saved);
});

test('meetup invitees without saved availability see an unknown fit and can RSVP explicitly', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const invitee = (await register(call, await invite(call, admin), 'unknown-availability')).cookie;
  const start = '2026-11-01T19:00:00.000Z';
  const windows = [{ start, end: '2026-11-01T21:00:00.000Z' }];
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: admin, body: { windows, weekly: [] } })).status, 204);
  const event = await call('/meetups', { method: 'POST', cookie: admin,
    body: { title: 'Open invitation', startDate: '2026-11-01', endDate: '2026-11-01', durationMinutes: 60, start },
  });
  assert.equal(event.status, 201);
  const path = `/meetups/${event.data.id}` as const;
  const oldHours = [{ start: '2026-10-30T19:00:00.000Z', end: '2026-10-30T21:00:00.000Z' }];
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: invitee, body: { windows: oldHours, weekly: [] } })).status, 204);
  const entry = async () => required((await call('/meetups', { cookie: invitee })).data.find(row => row.id === event.data.id));
  assert.equal((await entry()).proposalFitsSchedule, null);
  const detail = (await call(path, { cookie: invitee })).data;
  assert.equal(detail.proposalFitsSchedule, null);
  assert.equal(detail.rsvp, null);
  assert.equal((await call(`${path}/rsvp`, { method: 'POST', cookie: invitee, body: { proposalVersion: 1, answer: 'yes' } })).status, 204);
  assert.equal((await entry()).rsvp, 'yes');
  const otherHours = [{ start: '2026-11-04T19:00:00.000Z', end: '2026-11-04T21:00:00.000Z' }];
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: invitee, body: { windows: otherHours, weekly: [] } })).status, 204);
  assert.equal((await entry()).proposalFitsSchedule, false);
});

test('meetup proposals collect fresh editable RSVPs and reject stale or unauthorized writes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const yes = (await register(call, await invite(call, admin), 'proposal-yes')).cookie;
  const maybe = (await register(call, await invite(call, admin), 'proposal-maybe')).cookie;
  const { data: event } = await call('/meetups', {
    method: 'POST', cookie: admin,
    body: { title: 'Proposal', startDate: '2026-11-01', endDate: '2026-11-01', durationMinutes: 60 },
  });
  const path = `/meetups/${event.id}` as const;
  const windows = [{ start: '2026-11-01T19:00:00.000Z', end: '2026-11-01T21:00:00.000Z' }];
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: yes, body: { windows, weekly: [] } })).status, 204);
  const saveOrganizer = (windows: readonly UtcWindow[]) => call('/me/availability', { method: 'PUT', cookie: admin, body: { windows, weekly: [] } });
  assert.deepEqual((await call(path, { cookie: admin })).data.suggestions, []);
  assert.equal((await saveOrganizer(windows)).status, 204);

  const neutral = (await call(path, { cookie: yes })).data;
  assert.equal(neutral.proposedStart, null);
  assert.equal(neutral.rsvp, null);
  assert.deepEqual(neutral.suggestions, []);
  assert.equal((await call(`${path}/rsvp`, {
    method: 'POST', cookie: yes, body: { answer: 'yes', proposalVersion: 0 },
  })).status, 409);

  const first = '2026-11-01T19:00:00.000Z';
  const second = '2026-11-01T20:00:00.000Z';
  const propose = (cookie: Session, body: unknown) => call(path + '/proposal', { method: 'POST', cookie, body });
  assert.equal((await propose(yes, { start: first, proposalVersion: 0 })).status, 403);
  assert.equal((await propose(admin, { start: first, proposalVersion: 0 })).status, 204);
  const proposed = (await call(path, { cookie: yes })).data;
  assert.equal(proposed.proposedStart, first);
  assert.equal(proposed.proposalVersion, 1);
  assert.equal(proposed.rsvp, null);

  const listEntry = async (cookie: Session) => (await call('/meetups', { cookie })).data.find(row => row.id === event.id);
  assert.equal(proposed.proposalFitsSchedule, true);
  assert.equal(required((await listEntry(yes))).proposalFitsSchedule, true);
  assert.equal(required((await listEntry(maybe))).proposalFitsSchedule, null);
  assert.equal(required((await listEntry(admin))).proposalFitsSchedule, null);

  const respond = (cookie: Session, answer: unknown, proposalVersion = 1) => call(path + '/rsvp', {
    method: 'POST', cookie, body: { answer, proposalVersion },
  });
  assert.equal((await respond(admin, 'yes')).status, 204);
  assert.equal((await respond(yes, 'yes')).status, 204);
  assert.equal((await respond(yes, 'no')).status, 204);
  assert.equal((await respond(maybe, 'maybe')).status, 204);
  assert.equal(required((await listEntry(yes))).rsvp, 'no');
  assert.equal(required((await listEntry(maybe))).rsvp, 'maybe');
  assert.equal(required((await listEntry(admin))).rsvp, 'yes');
  assert.deepEqual((await call(path, { cookie: admin })).data.rsvpTally, {
    canMakeIt: 1, maybe: 1, cantMakeIt: 1, awaitingReply: 0,
  });

  assert.equal((await respond(admin, null)).status, 204);
  assert.equal((await respond(yes, undefined)).status, 400);
  assert.equal((await respond(yes, 'null')).status, 400);
  assert.equal((await respond(yes, null, 0)).status, 409);
  assert.equal(required((await listEntry(yes))).rsvp, 'no');
  assert.equal((await respond(yes, null)).status, 204);
  assert.equal((await respond(yes, null)).status, 204);
  assert.equal(required((await listEntry(yes))).rsvp, null);
  assert.equal((await call(path, { cookie: yes })).data.rsvp, null);
  assert.equal(required((await listEntry(maybe))).rsvp, 'maybe');
  assert.deepEqual((await call(path, { cookie: admin })).data.rsvpTally, {
    canMakeIt: 1, maybe: 1, cantMakeIt: 0, awaitingReply: 1,
  });
  assert.equal((await respond(yes, 'no')).status, 204);

  assert.equal((await propose(admin, { start: first, proposalVersion: 1 })).status, 409);
  assert.equal((await call(path, { cookie: yes })).data.rsvp, 'no');
  assert.equal((await call(path, { cookie: admin })).data.suggestions[1].start, second);
  assert.equal((await saveOrganizer([{ ...windows[0], end: '2026-11-01T20:30:00.000Z' }])).status, 204);
  assert.equal((await propose(admin, { start: second, proposalVersion: 1 })).status, 400);
  assert.equal(required((await listEntry(yes))).proposalVersion, 1);
  assert.equal(required((await listEntry(yes))).rsvp, 'no');
  assert.equal((await saveOrganizer(windows)).status, 204);
  const competing = await Promise.all([
    propose(admin, { start: second, proposalVersion: 1 }),
    propose(admin, { start: second, proposalVersion: 1 }),
  ]);
  assert.deepEqual(competing.map(result => result.status).sort(), [204, 409]);
  assert.equal((await respond(yes, 'yes', 1)).status, 409);
  assert.equal((await propose(admin, { start: first, proposalVersion: 1 })).status, 409);
  const replaced = (await call(path, { cookie: admin })).data;
  assert.equal(replaced.proposedStart, second);
  assert.deepEqual(replaced.rsvpTally, { canMakeIt: 1, maybe: 0, cantMakeIt: 0, awaitingReply: 2 });
  assert.equal((await call(path, { cookie: yes })).data.rsvp, null);
  assert.equal((await respond(yes, 'maybe', 2)).status, 204);
  assert.equal((await respond(yes, null, 1)).status, 409);
  assert.equal(required((await listEntry(yes))).rsvp, 'maybe');

  const confirm = (cookie: Session, proposalVersion: number) => call(path + '/confirm', {
    method: 'POST', cookie, body: { proposalVersion },
  });
  assert.equal((await confirm(yes, 2)).status, 403);
  assert.equal((await confirm(admin, 1)).status, 409);
  const now = Date.now();
  t.mock.timers.setTime(Date.parse(second));
  assert.equal((await respond(yes, 'yes', 2)).status, 409);
  t.mock.timers.setTime(now);
  assert.equal((await saveOrganizer([])).status, 204);
  assert.equal((await confirm(admin, 2)).status, 204);
  assert.equal((await call(path, { cookie: maybe })).data.confirmedStart, replaced.proposedStart);
  assert.equal((await respond(yes, 'yes', 1)).status, 409);
  assert.equal((await respond(admin, 'yes', 2)).status, 204);
  assert.equal((await respond(maybe, 'yes', 2)).status, 204);
  assert.equal(required(await listEntry(maybe)).rsvp, 'yes');
  assert.deepEqual(required(await listEntry(admin)).rsvpTally, { canMakeIt: 2, maybe: 1, cantMakeIt: 0 });
  assert.equal((await respond(maybe, 'no', 2)).status, 204);
  assert.equal((await respond(maybe, null, 2)).status, 204);
  assert.equal((await call(path, { cookie: maybe })).data.rsvp, null);
  t.mock.timers.setTime(Date.parse(second) - 1);
  assert.equal((await respond(maybe, 'yes', 2)).status, 204);
  t.mock.timers.setTime(Date.parse(second));
  assert.equal((await respond(maybe, 'no', 2)).status, 409);
  t.mock.timers.setTime(Date.parse(second) + 1);
  assert.equal((await respond(maybe, null, 2)).status, 409);
  assert.equal((await call(path, { cookie: maybe })).data.rsvp, 'yes');
});

test('RSVPs work for future legacy meetups with only a confirmed time', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00.000Z') });
  const { call, admin, path } = await fixture(t);
  const { cookie } = await register(call, await invite(call, admin), 'legacy-rsvp');
  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query(`
      INSERT INTO meetups(id, title, organizer_id, start_date, end_date, duration_minutes, confirmed_start)
      VALUES (1, 'Legacy coffee', 1, '2026-11-01', '2026-11-01', 60, ?)
    `, [Date.parse('2026-11-01T20:00:00Z')]));
  } finally {
    await db.onApplicationShutdown();
  }
  assert.equal((await call('/meetups/1/rsvp', { method: 'POST', cookie, body: { answer: 'yes', proposalVersion: 0 } })).status, 204);
  assert.equal((await call('/meetups', { cookie })).data[0].rsvp, 'yes');
});

test('meetup rescheduling previews and retains only full-duration same-planning-day Yes replies', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const registerPeer = async (name: string) => (await register(call, await invite(call, admin), name)).cookie;
  const keep = await registerPeer('reschedule-keep');
  const lose = await registerPeer('reschedule-lose');
  const maybe = await registerPeer('reschedule-maybe');
  const no = await registerPeer('reschedule-no');
  const first = '2026-11-01T23:00:00.000Z';
  const later = '2026-11-02T00:00:00.000Z';
  const nextDay = '2026-11-02T21:00:00.000Z';
  const save = (cookie: Session, start: string, end: string, weekly: WeeklyAvailability = []) => call('/me/availability', {
    method: 'PUT', cookie, body: { windows: [{ start, end }], weekly },
  });
  assert.equal((await save(admin, first, '2026-11-03T00:00:00.000Z')).status, 204);
  assert.equal((await save(keep, nextDay, '2026-11-02T23:00:00.000Z',
    [{ days: [0], start: '15:00', end: '17:30', exceptions: [] }])).status, 204);
  assert.equal((await save(lose, first, '2026-11-02T01:29:00.000Z')).status, 204);
  assert.equal((await save(maybe, later, '2026-11-02T01:30:00.000Z')).status, 204);
  const dates = { startDate: '2026-11-01', endDate: '2026-11-02', planningTimeZone: 'America/Los_Angeles' };
  const post = <P extends string>(path: P, cookie: Session, body: unknown) => call(path, { method: 'POST', cookie, body });
  const created = await post('/meetups', admin, { title: 'Planning after dinner', ...dates, durationMinutes: 60, start: first });
  assert.equal(created.status, 201);
  const path = `/meetups/${created.data.id}` as const;
  const details = async (cookie: Session = admin) => (await call(path, { cookie })).data;
  assert.equal((await details()).proposedStart, first);
  assert.equal((await details()).confirmedStart, null);
  for (const [cookie, answer] of [[keep, 'yes'], [lose, 'yes'], [maybe, 'maybe'], [no, 'no']]) {
    assert.equal((await post(`${path}/rsvp`, cookie, { answer, proposalVersion: 1 })).status, 204);
  }
  const observer = chatSocket(t, call, admin, { Origin: call.origin });
  const ready = socketOnce(observer, 'connect', { signal: AbortSignal.timeout(3000) });
  observer.connect();
  await ready;
  const attendance = async () => (await call('/chat/crew/messages', { cookie: admin, headers: attendanceHeaders })).data
    .filter(row => row.kind === 'meetup-attendance');
  const publishAttendance = async () => {
    const published = socketOnce(observer, 'chat:changed', { signal: AbortSignal.timeout(3500) });
    t.mock.timers.setTime(Date.now() + 10_000);
    await published;
  };
  await publishAttendance();
  const before = await attendance();
  const keepId = (await call('/me', { cookie: keep })).data.id;
  const loseId = (await call('/me', { cookie: lose })).data.id;
  assert.deepEqual(before.map(row => 'memberId' in row ? row.memberId : undefined), [keepId, loseId]);
  assert.equal((await post(`${path}/confirm`, admin, { proposalVersion: 1 })).status, 204);
  assert.deepEqual(await attendance(), before);
  const replacement = { start: later, durationMinutes: 90, proposalVersion: 1 };
  const preview = await post(`${path}/time-options`, admin, replacement);
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.data, { total: 5, count: 3, organizerFits: true,
    impact: { gained: 1, lost: 1, retainedYes: 1, replyAgainYes: 1, replyAgain: 3 } });
  const creationPreview = await post('/meetups/time-options', admin, { ...dates, durationMinutes: 90, start: later });
  assert.equal(creationPreview.status, 200);
  assert.deepEqual(creationPreview.data, { total: 5, count: 3, organizerFits: true, impact: null });
  assert.equal((await post(`${path}/time-options`, keep, replacement)).status, 403);
  assert.equal((await post(`${path}/time-options`, admin, { ...replacement, proposalVersion: 0 })).status, 409);
  assert.equal((await post(`${path}/time-options`, admin, { ...replacement, durationMinutes: 1.2 })).status, 400);
  assert.equal((await post(`${path}/time-options`, admin, { ...replacement, start: '2026-11-02T00:00' })).status, 400);
  assert.equal((await save(admin, first, '2026-11-02T01:29:00.000Z')).status, 204);
  assert.equal((await post(`${path}/proposal`, admin, replacement)).status, 400);
  assert.equal((await details()).confirmedStart, first);
  assert.equal((await save(admin, first, '2026-11-03T00:00:00.000Z')).status, 204);
  assert.equal((await post(`${path}/proposal`, admin, replacement)).status, 204);
  const updated = await details();
  assert.deepEqual([updated.proposedStart, updated.confirmedStart, updated.durationMinutes, updated.proposalVersion],
    [later, null, 90, 2]);
  assert.deepEqual(updated.rsvpTally, { canMakeIt: 2, maybe: 0, cantMakeIt: 0, awaitingReply: 3 });
  assert.deepEqual(await Promise.all([keep, lose, maybe, no].map(async cookie => (await details(cookie)).rsvp)),
    ['yes', null, null, null]);
  assert.deepEqual(await attendance(), [before[0]]);
  assert.equal((await post(`${path}/proposal`, admin, replacement)).status, 409);
  assert.equal((await post(`${path}/proposal`, admin, { start: nextDay, proposalVersion: 2 })).status, 204);
  assert.equal((await details(keep)).rsvp, null);
  assert.deepEqual(await attendance(), []);
  assert.equal((await post(`${path}/rsvp`, keep, { answer: 'yes', proposalVersion: 3 })).status, 204);
  await publishAttendance();
  assert.equal((await attendance()).length, 1);
  assert.equal((await call(path, { method: 'DELETE', cookie: admin })).status, 204);
  assert.deepEqual(await attendance(), []);
});

test('organizers and admins can edit and delete meetups without losing replies to unchanged times', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00.000Z') });
  const { call, admin, path: databasePath } = await fixture(t);
  const organizer = (await register(call, await invite(call, admin), 'meetup-organizer')).cookie;
  const guest = (await register(call, await invite(call, admin), 'meetup-guest')).cookie;
  const dates = { startDate: '2026-11-01', endDate: '2026-11-02' };
  const create = async (title: string) => {
    const result = await call('/meetups', {
      method: 'POST', cookie: organizer, body: { title, ...dates, durationMinutes: 60, meetingSpot: 'Library' },
    });
    assert.equal(result.status, 201);
    return result.data.id;
  };
  const eventId = await create('Planning');
  const path = `/meetups/${eventId}` as const;
  const edit = (cookie: Session, body: unknown) => call(path, { method: 'PATCH', cookie, body });
  const remove = (cookie: Session, id = eventId) => call(`/meetups/${id}`, { method: 'DELETE', cookie });
  const details = async () => (await call(path, { cookie: guest })).data;
  const post = (action: string, cookie: Session, body: unknown) => call(`${path}/${action}`, { method: 'POST', cookie, body });
  const start = '2026-11-01T19:00:00.000Z';
  const windows = [{ start, end: '2026-11-01T21:00:00.000Z' }];
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: organizer, body: { windows, weekly: [] } })).status, 204);
  assert.equal((await edit(guest, { title: 'Unauthorized' })).status, 403);
  assert.equal((await remove(guest)).status, 403);
  assert.equal((await edit(undefined, { title: 'Unauthorized' })).status, 401);
  assert.equal((await remove(undefined)).status, 401);

  for (const invalid of [{ title: ' ' }, { meetingSpot: false }, { meetingSpot: 'x'.repeat(201) },
    { startDate: dates.startDate }, { endDate: dates.endDate }, { ...dates, endDate: '2026-10-31' },
    { ...dates, startDate: null }, { durationMinutes: null }, { durationMinutes: 1441 }, { durationMinutes: 1.5 }]) {
    assert.equal((await edit(organizer, { title: 'Invalid update', ...invalid })).status, 400);
  }
  assert.equal((await details()).title, 'Planning');

  const proposeAndReply = async (version: number) => {
    assert.equal((await post('proposal', organizer, { start, proposalVersion: version })).status, 204);
    assert.equal((await post('rsvp', guest, { answer: 'yes', proposalVersion: version + 1 })).status, 204);
  };
  const expectSchedule = async (proposedStart: string | null, confirmedStart: string | null, proposalVersion: number, rsvp: string | null) => {
    const actual = await details();
    assert.deepEqual([actual.proposedStart, actual.confirmedStart, actual.proposalVersion, actual.rsvp],
      [proposedStart, confirmedStart, proposalVersion, rsvp]);
  };
  await proposeAndReply(0);
  assert.equal((await edit(organizer, { title: '  Revised planning  ', ...dates, durationMinutes: 60 })).status, 204);
  assert.equal((await details()).title, 'Revised planning');
  await expectSchedule(start, null, 1, 'yes');

  const widerDates = { ...dates, endDate: '2026-11-03', proposalVersion: 1 };
  assert.equal((await edit(admin, widerDates)).status, 403);
  assert.equal((await edit(organizer, widerDates)).status, 204);
  assert.equal((await edit(organizer, {
    startDate: '2026-11-02', endDate: '2026-11-03', proposalVersion: 2,
  })).status, 400);
  assert.equal((await details()).endDate, '2026-11-03');
  await expectSchedule(start, null, 2, 'yes');
  assert.equal((await post('rsvp', guest, { answer: 'yes', proposalVersion: 1 })).status, 409);

  assert.equal((await post('confirm', organizer, { proposalVersion: 2 })).status, 204);
  const description = 'Bring a mug.\n\nMeet by the <b>patio</b>.';
  for (const invalid of [15, {}, 'x'.repeat(2001)]) {
    assert.equal((await edit(admin, { description: invalid })).status, 400);
  }
  assert.equal((await edit(admin, { description: `\n ${description}  ` })).status, 204);
  assert.equal((await details()).description, description);
  assert.equal((await edit(admin, { meetingSpot: null })).status, 204);
  assert.equal((await details()).meetingSpot, null);
  assert.equal((await details()).description, description);
  assert.equal((await edit(admin, { description: null })).status, 204);
  assert.equal((await details()).description, null);
  await expectSchedule(start, start, 2, 'yes');

  assert.equal((await edit(organizer, { durationMinutes: 90, proposalVersion: 1 })).status, 409);
  assert.equal((await edit(organizer, { durationMinutes: 90, proposalVersion: 2 })).status, 204);
  assert.equal((await details()).durationMinutes, 90);
  await expectSchedule(start, null, 3, null);
  const db = await openDatabase(databasePath);
  try {
    const responses = () => db.run(sql => sql.query('SELECT answer FROM meetup_rsvps WHERE meetup_id = ?', [eventId]));
    assert.deepEqual(await responses(), []);
    assert.equal((await post('rsvp', guest, { answer: 'yes', proposalVersion: 3 })).status, 204);
    assert.deepEqual(await responses(), [{ answer: 'yes' }]);
    assert.equal((await remove(admin)).status, 204);
    assert.deepEqual(await responses(), []);
  } finally {
    await db.onApplicationShutdown();
  }
  assert.equal((await call(path, { cookie: organizer })).status, 404);
  assert.equal((await edit(admin, { title: 'Deleted' })).status, 404);
  const nextId = await create('Organizer can delete');
  assert.ok(nextId > eventId, 'a deleted meetup URL must not identify a new meetup');
  assert.equal((await call(path, { cookie: organizer })).status, 404);
  assert.equal((await remove(organizer, nextId)).status, 204);
});

test('meetup detail reflects current management permissions after a role change in the same session', async t => {
  const { call, admin } = await fixture(t);
  const organizer = (await register(call, await invite(call, admin), 'role-organizer')).cookie;
  const guest = (await register(call, await invite(call, admin), 'role-guest')).cookie;
  const { data: guestAccount } = await call('/me', { cookie: guest });
  const created = await call('/meetups', {
    method: 'POST', cookie: organizer,
    body: { title: 'Planning', startDate: '2027-01-01', endDate: '2027-01-01', durationMinutes: 60 },
  });
  assert.equal(created.status, 201);
  const path = `/meetups/${created.data.id}` as const;
  const canManage = async (cookie: Session) => {
    const detail = await call(path, { cookie });
    assert.equal(detail.status, 200);
    return detail.data.canManage;
  };
  assert.equal(await canManage(organizer), true);
  assert.equal(await canManage(admin), true);
  for (const isAdmin of [false, true, false]) {
    const changed = await call(`/admin/members/${guestAccount.id}`, { method: 'PATCH', cookie: admin, body: { isAdmin } });
    assert.equal(changed.status, 200);
    assert.equal(await canManage(guest), isAdmin);
    assert.equal((await call(path, { method: 'PATCH', cookie: guest, body: { title: 'Planning' } })).status, isAdmin ? 204 : 403);
  }
});

test('demo cleanup preserves actual meetup edits and leaves no-op demo edits removable', async t => {
  const { call, admin, path } = await fixture(t);
  const db = await openDatabase(path);
  try {
    const events = await db.run(sql => sql.query(`
      INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id, is_seeded)
      VALUES ('Edited', '2027-01-01', '2027-01-01', 60, 1, 1),
             ('Untouched', '2027-01-01', '2027-01-01', 60, 1, 1) RETURNING id
    `));
    const edit = (index: number, body: unknown) => call(`/meetups/${events[index].id}`, { method: 'PATCH', cookie: admin, body });
    assert.equal((await edit(0, { durationMinutes: 90 })).status, 204);
    assert.equal((await edit(1, { title: ' Untouched ' })).status, 204);
    const result = await db.run(sql => sql.transaction(removeSeededData));
    assert.equal(result.removed.meetups, 1);
    assert.deepEqual(result.retained.meetups, [{ id: events[0].id, title: 'Edited', reason: 'edited after loading' }]);
    assert.equal((await call(`/meetups/${events[0].id}`, { cookie: admin })).data.durationMinutes, 90);
    assert.equal((await call(`/meetups/${events[1].id}`, { cookie: admin })).status, 404);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('upgrading meetup management keeps descriptions, meetup IDs, and replies while preventing ID reuse', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-meetup-upgrade-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'test.sqlite');
  const legacy = await new DataSource({
    type: 'better-sqlite3', database: path, migrationsRun: true,
    migrations: Object.values(migrationTypes)
      .filter(migration => Number(migration.name.slice(-13)) <= 1760000000010
        && migration.name !== 'ChatMessages1760000000010'),
  }).initialize();
  try {
    await legacy.query("INSERT INTO members(id, username, password_hash, display_name) VALUES (1, 'first', '', 'First'), (2, 'second', '', 'Second')");
    await legacy.query(`
      INSERT INTO meetups(id, title, start_date, end_date, duration_minutes, organizer_id, proposed_start,
        proposal_version, is_seeded, description)
      VALUES (41, 'Original', '2027-01-01', '2027-01-01', 60, 1, 1798819200000, 3, 1, 'Bring a mug.')
    `);
    await legacy.query("INSERT INTO meetup_rsvps VALUES (41, 3, 2, 'yes')");
  } finally {
    await legacy.destroy();
  }
  const db = await openDatabase(path);
  try {
    await db.run(async sql => {
      assert.deepEqual(await sql.query('PRAGMA foreign_key_check'), []);
      assert.deepEqual(await sql.query(`
        SELECT id, title, is_seeded, proposal_version, description, meetup_type, daily_room_name, daily_room_url FROM meetups
      `), [{
        id: 41, title: 'Original', is_seeded: 1, proposal_version: 3, description: 'Bring a mug.',
        meetup_type: 'inPerson', daily_room_name: null, daily_room_url: null,
      }]);
      assert.deepEqual(await sql.query('SELECT id FROM chat_messages'), []);
      assert.deepEqual(await sql.query('SELECT * FROM meetup_rsvps'),
        [{ meetup_id: 41, proposal_version: 3, member_id: 2, answer: 'yes', chat_notice_due_at: null, accepted_at: null }]);
      await sql.query('DELETE FROM meetups WHERE id = 41');
      assert.deepEqual(await sql.query('SELECT * FROM meetup_rsvps'), []);
      const [next] = await sql.query(`
        INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id)
        VALUES ('New', '2027-01-02', '2027-01-02', 60, 1) RETURNING id
      `);
      assert.ok(next.id > 41);
    });
  } finally {
    await db.onApplicationShutdown();
  }
});

test('reverting meetup management preserves previously saved descriptions and replies', async t => {
  for (const foreignKeys of ['ON', 'OFF']) {
    await t.test(`with foreign keys ${foreignKeys}`, async () => {
      const source = await new DataSource({
        type: 'better-sqlite3', database: ':memory:', migrationsRun: true,
        migrations: Object.values(migrationTypes)
          .filter(migration => Number(migration.name.slice(-13)) <= 1760000000011),
      }).initialize();
      try {
        await source.query("INSERT INTO members(id, username, password_hash, display_name) VALUES (1, 'first', '', 'First'), (2, 'second', '', 'Second')");
        await source.query(`
          INSERT INTO meetups(id, title, start_date, end_date, duration_minutes, organizer_id, description)
          VALUES (41, 'Original', '2027-01-01', '2027-01-01', 60, 1, 'Bring a mug.')
        `);
        await source.query("INSERT INTO meetup_rsvps VALUES (41, 0, 2, 'yes')");
        await source.query(`PRAGMA foreign_keys = ${foreignKeys}`);
        await source.undoLastMigration();
        assert.deepEqual(await source.query('SELECT id, description FROM meetups'), [{ id: 41, description: 'Bring a mug.' }]);
        assert.deepEqual(await source.query('SELECT * FROM meetup_rsvps'),
          [{ meetup_id: 41, proposal_version: 0, member_id: 2, answer: 'yes' }]);
        assert.deepEqual(await source.query('PRAGMA foreign_key_check'), []);
      } finally {
        await source.destroy();
      }
    });
  }
});

test('upgrading a meetup management preview preserves editing provenance and the last assigned ID', async t => {
  const { path } = await fixture(t);
  const preview = await openDatabase(path);
  try {
    await preview.run(async db => {
      await db.query(`
        INSERT INTO chat_messages(sender_id, client_id, body, created_at)
        VALUES (1, 'preview-message', 'Still here after upgrading', 1798819200000)
      `);
      await db.query('ALTER TABLE meetups DROP COLUMN description');
      await db.query('DELETE FROM migrations WHERE name = ?', ['MeetupDescription1760000000010']);
      await db.query('UPDATE migrations SET name = ?, timestamp = ? WHERE name = ?',
        ['MeetupManagement1760000000010', 1760000000010, 'MeetupManagement1760000000011']);
      await db.query(`
        INSERT INTO meetups(id, title, start_date, end_date, duration_minutes, organizer_id, is_seeded, seed_edited)
        VALUES (41, 'Edited', '2027-01-01', '2027-01-01', 60, 1, 1, 1),
               (43, 'Deleted', '2027-01-01', '2027-01-01', 60, 1, 0, 0)
      `);
      await db.query('DELETE FROM meetups WHERE id = 43');
    });
  } finally {
    await preview.onApplicationShutdown();
  }
  const upgraded = await openDatabase(path);
  try {
    await upgraded.run(async db => {
      assert.deepEqual(await db.query('SELECT id, description, seed_edited FROM meetups'),
        [{ id: 41, description: null, seed_edited: 1 }]);
      const [next] = await db.query(`
        INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id)
        VALUES ('New', '2027-01-02', '2027-01-02', 60, 1) RETURNING id
      `);
      assert.ok(next.id > 43);
      assert.deepEqual(await db.query('SELECT sender_id, body FROM chat_messages'),
        [{ sender_id: 1, body: 'Still here after upgrading' }]);
      assert.deepEqual(await db.query(`
        SELECT name FROM migrations WHERE timestamp BETWEEN ? AND ? ORDER BY timestamp, name
      `, [1760000000010, 1760000000011]), [
        { name: 'ChatMessages1760000000010' }, { name: 'MeetupDescription1760000000010' },
        { name: 'MeetupManagement1760000000011' },
      ]);
    });
  } finally {
    await upgraded.onApplicationShutdown();
  }
});

test('freeTimeCounted tells only the viewer whether their free time is in the responded count', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const join = async (username: string) => (await register(call, await invite(call, admin), username)).cookie;
  const weekly = await join('counted-weekly');
  const dated = await join('counted-dated');
  const excepted = await join('counted-excepted');
  const outside = await join('counted-outside');
  const empty = await join('counted-empty');
  const create = async (title: string, date: string, start?: string) => required((await call('/meetups', {
    method: 'POST', cookie: admin, body: { title, startDate: date, endDate: date, durationMinutes: 60, ...(start && { start }) },
  })).data).id;
  // Monday, November 2 and Monday, November 9 in the legacy Pacific zone.
  const save = async (cookie: Session, windows: readonly UtcWindow[], rules: object[] = []) => assert.equal(
    (await call('/me/availability', { method: 'PUT', cookie, body: { windows, weekly: rules } })).status, 204);
  const monday = { start: '2026-11-02T18:00:00.000Z', end: '2026-11-02T20:00:00.000Z' };
  const rule = { days: [1], start: '10:00', end: '12:00', exceptions: [] };
  await save(weekly, [], [{ ...rule, exceptions: [{ date: '2026-11-09', start: null, end: null }] }]);
  await save(dated, [monday]);
  await save(excepted, [monday]);
  assert.equal((await call('/me/availability-exceptions', { method: 'POST', cookie: excepted, body: monday })).status, 201);
  await save(outside, [{ start: '2026-11-04T18:00:00.000Z', end: '2026-11-04T20:00:00.000Z' }]);
  await save(admin, [{ start: '2026-11-09T18:00:00.000Z', end: '2026-11-09T20:00:00.000Z' }]);
  const first = await create('First Monday', '2026-11-02');
  const second = await create('Second Monday', '2026-11-09');
  const timed = await create('Already timed', '2026-11-09', '2026-11-09T18:00:00.000Z');

  const viewers = { admin, weekly, dated, excepted, outside, empty };
  const expected = {
    [first]: { admin: false, weekly: true, dated: true, excepted: false, outside: false, empty: false },
    [second]: { admin: true, weekly: false, dated: false, excepted: false, outside: false, empty: false },
  };
  for (const meetupId of [first, second]) {
    let counted = 0;
    for (const [name, cookie] of Object.entries(viewers)) {
      const want = expected[meetupId][name as keyof typeof viewers];
      const listed = required((await call('/meetups', { cookie })).data.find(row => row.id === meetupId));
      const detail = (await call(`/meetups/${meetupId}`, { cookie })).data;
      assert.equal(listed.freeTimeCounted, want, `${name} list ${meetupId}`);
      assert.equal(detail.freeTimeCounted, want, `${name} detail ${meetupId}`);
      // Another member's free time never appears on a list row.
      assert.equal('responded' in listed, false);
      if (want) counted++;
    }
    assert.equal((await call(`/meetups/${meetupId}`, { cookie: admin })).data.responded, counted);
  }
  assert.equal('freeTimeCounted' in required((await call('/meetups', { cookie: admin })).data.find(row => row.id === timed)), false);
  assert.equal('freeTimeCounted' in (await call(`/meetups/${timed}`, { cookie: admin })).data, false);
});

test('freeTimeCounted covers every planned date, home time zones, and a clock-change day', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const join = async (username: string, homeTimeZone?: string) => (await call('/auth/register', { method: 'POST', body: {
    token: await invite(call, admin), username, password: peerPassword, termsVersion, ...(homeTimeZone && { homeTimeZone }),
  } })).cookie;
  const save = async (cookie: Session, windows: readonly UtcWindow[], rules: object[] = []) => assert.equal(
    (await call('/me/availability', { method: 'PUT', cookie, body: { windows, weekly: rules } })).status, 204);
  const rule = (day: number, start: string, end: string) => [{ days: [day], start, end, exceptions: [] }];
  const create = async (title: string, startDate: string, endDate = startDate) => required((await call('/meetups', {
    method: 'POST', cookie: admin, body: { title, startDate, endDate, durationMinutes: 60 },
  })).data).id;
  const counted = async (cookie: Session, meetupId: number) => {
    const listed = required((await call('/meetups', { cookie })).data.find(row => row.id === meetupId));
    assert.equal((await call(`/meetups/${meetupId}`, { cookie })).data.freeTimeCounted, listed.freeTimeCounted);
    return listed.freeTimeCounted;
  };

  const midRange = await join('range-middle');
  const afterRange = await join('range-after');
  await save(midRange, [{ start: '2026-11-04T18:00:00.000Z', end: '2026-11-04T20:00:00.000Z' }]);
  await save(afterRange, [{ start: '2026-11-07T18:00:00.000Z', end: '2026-11-07T20:00:00.000Z' }]);
  const range = await create('Weekdays', '2026-11-02', '2026-11-06');
  assert.equal(await counted(midRange, range), true);
  assert.equal(await counted(afterRange, range), false);

  // Meetups are planned in Pacific time; these weekly hours are Tokyo's.
  const tokyoInside = await join('tokyo-inside', 'Asia/Tokyo');
  const tokyoOutside = await join('tokyo-outside', 'Asia/Tokyo');
  await save(tokyoInside, [], rule(2, '03:00', '05:00')); // Monday in Los Angeles
  await save(tokyoOutside, [], rule(1, '10:00', '12:00')); // Sunday in Los Angeles
  const monday = await create('One Monday', '2026-11-09');
  assert.equal(await counted(tokyoInside, monday), true);
  assert.equal(await counted(tokyoOutside, monday), false);

  // Clocks fall back on Sunday, November 1, so that date lasts 25 hours and ends at 08:00 UTC.
  const lastHour = await join('change-last-hour');
  const nextDay = await join('change-next-day');
  const weeklyLate = await join('change-weekly');
  await save(lastHour, [{ start: '2026-11-02T07:00:00.000Z', end: '2026-11-02T08:00:00.000Z' }]);
  await save(nextDay, [{ start: '2026-11-02T08:00:00.000Z', end: '2026-11-02T09:00:00.000Z' }]);
  await save(weeklyLate, [], rule(0, '23:00', '23:45'));
  const changeDay = await create('Clock change', '2026-11-01');
  assert.equal(await counted(lastHour, changeDay), true);
  assert.equal(await counted(nextDay, changeDay), false);
  assert.equal(await counted(weeklyLate, changeDay), true);
  // Monday morning in Tokyo is still Sunday the 1st in Los Angeles.
  assert.equal(await counted(tokyoOutside, changeDay), true);
  assert.equal((await call(`/meetups/${changeDay}`, { cookie: admin })).data.responded, 3);
});

test('the meetup list says whether a confirmed time awaiting a reply fits saved free time', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T18:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const invitee = (await register(call, await invite(call, admin), 'confirmed-fit')).cookie;
  const start = '2026-11-01T19:00:00.000Z';
  const windows = [{ start, end: '2026-11-01T21:00:00.000Z' }];
  for (const cookie of [admin, invitee]) {
    assert.equal((await call('/me/availability', { method: 'PUT', cookie, body: { windows, weekly: [] } })).status, 204);
  }
  const event = await call('/meetups', { method: 'POST', cookie: admin,
    body: { title: 'Settled time', startDate: '2026-11-01', endDate: '2026-11-01', durationMinutes: 60, start },
  });
  assert.equal((await call(`/meetups/${event.data.id}/confirm`, { method: 'POST', cookie: admin, body: { proposalVersion: 1 } })).status, 204);
  assert.equal(required((await call('/meetups', { cookie: invitee })).data.find(row => row.id === event.data.id)).proposalFitsSchedule, true);
});

test('nearby meetup suggestions rank distinct Pacific days and only show aggregates to the organizer', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-29T05:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'nearby-peer')).cookie;
  const inactive = (await register(call, await invite(call, admin), 'inactive-peer')).cookie;
  const { data: event } = await call('/meetups', {
    method: 'POST', cookie: admin,
    body: { title: 'Nearby dates', startDate: '2026-10-31', endDate: '2026-11-01', durationMinutes: 60 },
  });
  const path = `/meetups/${event.id}/nearby` as const;
  const window = (date: string, start = '19', end = '23') => ({ start: `${date}T${start}:00:00.000Z`, end: `${date}T${end}:00:00.000Z` });
  const save = (cookie: Session, windows: readonly UtcWindow[], weekly: WeeklyAvailability = []) => call('/me/availability', { method: 'PUT', cookie, body: { windows, weekly } });
  assert.equal((await save(admin, [
    window('2026-10-28'), window('2026-10-30'), window('2026-10-31'),
    // 7 UTC is still November 1 in Pacific time after the fall transition.
    window('2026-11-02', '05', '12'), window('2026-11-04', '18', '23'), window('2026-11-05'),
  ])).status, 204);
  assert.equal((await save(peer, [window('2026-10-29'), window('2026-10-30', '17', '18'), window('2026-11-02', '07', '10'), window('2026-11-05')], [
    { days: [3, 6], start: '11:00', end: '13:00', exceptions: [] },
  ])).status, 204);
  assert.equal((await save(inactive, [window('2026-10-30'), window('2026-11-04')])).status, 204);
  assert.equal((await call(`/meetups/${event.id}`, { cookie: admin })).data.total, 3);
  assert.equal((await call('/admin/members/3', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await call(path)).status, 401);
  assert.equal((await call(path, { cookie: peer })).status, 403);
  const { status, data } = await call(path, { cookie: admin });
  assert.equal(status, 200);
  assert.deepEqual(data, { total: 2, suggestions: [
    { ...window('2026-11-02', '08', '09'), count: 2, includesMe: true },
    { ...window('2026-11-04', '19', '20'), count: 2, includesMe: true },
    { ...window('2026-10-30', '19', '20'), count: 1, includesMe: true },
  ] });
});

test('time options say whether the organizer has any saved free time, and nothing about anyone else', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-01T08:30:00.000Z') });
  const { call, admin } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'free-time-flag-peer')).cookie;
  const window = (date: string) => ({ start: `${date}T20:00:00.000Z`, end: `${date}T22:00:00.000Z` });
  const draft = { startDate: '2026-11-04', endDate: '2026-11-04', durationMinutes: 60, planningTimeZone: legacyTimeZone };
  const save = (cookie: string | undefined, windows: object[]) => call('/me/availability', { method: 'PUT', cookie, body: { windows, weekly: [] } });
  const hasFreeTime = async () => {
    const response = await call('/meetups/time-options', { method: 'POST', cookie: admin, body: draft });
    assert.equal(response.status, 200);
    return (response.data as { hasFreeTime: boolean; suggestions: unknown[] });
  };
  assert.equal((await save(peer, [window('2026-11-04')])).status, 204);
  assert.equal((await hasFreeTime()).hasFreeTime, false);

  assert.equal((await save(admin, [window('2026-11-12')])).status, 204);
  assert.deepEqual(await hasFreeTime().then(({ hasFreeTime, suggestions }) => ({ hasFreeTime, suggestions })),
    { hasFreeTime: true, suggestions: [] });

  assert.equal((await save(admin, [window('2026-10-30')])).status, 204);
  assert.equal((await hasFreeTime()).hasFreeTime, false);

  assert.equal((await save(admin, [window('2026-11-12')])).status, 204);
  assert.equal((await call('/me/availability-exceptions', { method: 'POST', cookie: admin, body: window('2026-11-12') })).status, 201);
  assert.equal((await hasFreeTime()).hasFreeTime, false);

  assert.equal((await call('/me/availability', { method: 'PUT', cookie: admin,
    body: { windows: [], weekly: [{ days: [1], start: '09:00', end: '10:00', exceptions: [] }] } })).status, 204);
  assert.equal((await hasFreeTime()).hasFreeTime, true);
  const created = await call('/meetups', { method: 'POST', cookie: admin, body: { ...draft, title: 'Flag check',
    meetupType: 'inPerson', start: '2026-11-04T20:00:00.000Z', acknowledgeAvailability: true } });
  assert.equal(created.status, 201);
  const reschedule = async () => {
    const response = await call(`/meetups/${(created.data as { id: number }).id}/time-options`,
      { method: 'POST', cookie: admin, body: { ...draft, proposalVersion: 1 } });
    assert.equal(response.status, 200);
    return (response.data as { hasFreeTime: boolean }).hasFreeTime;
  };
  assert.equal(await reschedule(), true);
  assert.equal((await save(admin, [])).status, 204);
  assert.equal(await reschedule(), false);
});

test('nearby suggestions follow a draft schedule and can be used to create and reschedule a meetup', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-01T08:30:00.000Z') });
  const { call, admin } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'nearby-draft-peer')).cookie;
  const window = (date: string, start: string, end: string) => ({
    start: `${date}T${start}:00.000Z`, end: `${date}T${end}:00.000Z`,
  });
  const before = window('2026-11-01', '09:00', '10:00');
  const after = window('2026-11-07', '20:00', '22:00');
  const outside = window('2026-11-08', '20:00', '22:00');
  const windows = [window('2026-11-01', '07:00', '08:00'), before,
    window('2026-11-02', '20:00', '20:30'), after, outside];
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: admin, body: { windows, weekly: [] } })).status, 204);
  const draft = { startDate: '2026-11-04', endDate: '2026-11-04', durationMinutes: 60, planningTimeZone: legacyTimeZone };
  const options = (path: string, body: object, cookie = admin) => call(path, { method: 'POST', cookie, body });
  const nearby = await options('/meetups/time-options', { ...draft, nearby: true });
  assert.equal(nearby.status, 200);
  assert.deepEqual(nearby.data, { total: 2, suggestions: [
    { ...before, count: 1, includesMe: true },
    { ...after, end: '2026-11-07T21:00:00.000Z', count: 1, includesMe: true },
  ] });
  assert.equal((await options('/meetups/time-options', { ...draft, nearby: 'true' })).status, 400);

  const create = (body: object) => call('/meetups', { method: 'POST', cookie: admin, body: { ...draft, title: 'Nearby draft', ...body } });
  for (const invalid of [{ nearby: true }, { nearby: true, start: outside.start }, { nearby: 'true', start: before.start },
    { nearby: true, start: before.start, acknowledgeAvailability: true },
    { nearby: true, start: '2026-11-02T20:00:00.000Z' }, { start: before.start }]) {
    assert.equal((await create(invalid)).status, 400);
  }
  const created = await create({ nearby: true, start: before.start });
  assert.equal(created.status, 201);
  const path = `/meetups/${created.data.id}` as const;
  const saved = (await call(path, { cookie: admin })).data;
  assert.equal(saved.proposedStart, before.start);
  assert.equal(saved.startDate, draft.startDate);
  assert.equal(saved.endDate, draft.endDate);

  const longer = { ...draft, startDate: '2026-11-05', endDate: '2026-11-05', durationMinutes: 90, nearby: true, proposalVersion: 1 };
  assert.equal((await options(`${path}/time-options`, longer, peer)).status, 403);
  assert.equal((await options(`${path}/time-options`, { ...longer, proposalVersion: 0 })).status, 409);
  const replacement = await options(`${path}/time-options`, longer);
  assert.equal(replacement.status, 200);
  assert.deepEqual((replacement.data as { suggestions: UtcWindow[] }).suggestions.map(({ start, end }) => [start, end]),
    [[after.start, '2026-11-07T21:30:00.000Z'], [outside.start, '2026-11-08T21:30:00.000Z']]);
  assert.equal((await options(`${path}/proposal`, { ...longer, start: after.start })).status, 204);
  const updated = (await call(path, { cookie: admin })).data;
  assert.equal(updated.proposedStart, after.start);
  assert.equal(updated.startDate, longer.startDate);
  assert.equal(updated.durationMinutes, 90);
  assert.deepEqual((await call('/me/availability', { cookie: admin })).data.windows, windows);
});

test('nearby confirmation checks full Pacific date bounds and saves a trimmed optional location', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-29T05:00:00.000Z') });
  const { call, admin } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'confirmation-peer')).cookie;
  const { data: event } = await call('/meetups', {
    method: 'POST', cookie: admin,
    body: { title: 'Meeting spot', startDate: '2026-10-31', endDate: '2026-11-01', durationMinutes: 60 },
  });
  const path = `/meetups/${event.id}` as const;
  const propose = (body: unknown, cookie = admin) => call(path + '/proposal', { method: 'POST', cookie, body });
  const confirm = (body: unknown, cookie = admin) => call(path + '/confirm', { method: 'POST', cookie, body });
  const start = '2026-11-02T08:00:00.000Z';
  assert.equal((await propose({ start, nearby: true, proposalVersion: 0 }, peer)).status, 403);
  assert.equal((await propose({ start, proposalVersion: 0 })).status, 400);
  assert.equal((await propose({ start, nearby: 'true', proposalVersion: 0 })).status, 400);
  for (const invalid of [
    '2026-10-28T19:00:00.000Z', '2026-11-02T07:00:00.000Z', '2026-11-03T07:30:00.000Z', '2026-11-05T19:00:00.000Z',
  ]) {
    assert.equal((await propose({ start: invalid, nearby: true, proposalVersion: 0 })).status, 400);
  }
  const availability = (cookie: Session, windows: readonly UtcWindow[], weekly: WeeklyAvailability) => call('/me/availability', { method: 'PUT', cookie, body: { windows, weekly } });
  const recurring = { days: [1], start: '00:00', end: '01:00', exceptions: [{ date: '2026-11-02', start: '00:00', end: '00:30' }] };
  const continuation = { start: '2026-11-02T08:30:00.000Z', end: '2026-11-02T09:00:00.000Z' };
  assert.equal((await availability(admin, [], [recurring])).status, 204);
  assert.equal((await propose({ start, nearby: true, proposalVersion: 0 })).status, 400);
  assert.equal((await availability(admin, [continuation], [recurring])).status, 204);
  assert.equal((await propose({ start, nearby: true, proposalVersion: 0 })).status, 204);
  for (const meetingSpot of [15, 'x'.repeat(201)]) {
    assert.equal((await confirm({ proposalVersion: 1, meetingSpot })).status, 400);
    assert.equal((await confirm({ proposalVersion: 1, meetingAddress: meetingSpot })).status, 400);
  }
  const savedCoverage = async (route: MeetupPath | "/meetups") => {
    const { data } = await call(route, { cookie: peer });
    const meetup = Array.isArray(data) ? data.find(row => row.id === event.id) : data;
    assert.ok(meetup);
    return meetup.proposalFitsSchedule;
  };
  assert.equal((await availability(peer, [], [recurring])).status, 204);
  assert.equal(await savedCoverage(path), false);
  assert.equal(await savedCoverage('/meetups'), false);
  assert.equal((await availability(peer, [continuation], [recurring])).status, 204);
  assert.equal(await savedCoverage(path), true);
  assert.equal(await savedCoverage('/meetups'), true);
  const before = (await call(path, { cookie: peer })).data;
  assert.equal(before.confirmedStart, null);
  assert.equal(before.meetingSpot, null);
  assert.equal((await confirm({ proposalVersion: 1, meetingSpot: '  Library lobby  ', meetingAddress: '  10 Main Street  ' })).status, 204);
  const nearbyAfterConfirmation = await call(`${path}/nearby` as const, { cookie: admin });
  assert.equal(nearbyAfterConfirmation.status, 200);
  assert.ok(nearbyAfterConfirmation.data.suggestions.some(row => row.start === start && row.impact?.replyAgain === 1));
  assert.equal((await confirm({ proposalVersion: 1, meetingSpot: 'Other spot' })).status, 409);
  const after = (await call(path, { cookie: peer })).data;
  assert.equal(after.confirmedStart, start);
  assert.equal(after.startDate, '2026-10-31');
  assert.equal(after.endDate, '2026-11-01');
  assert.equal(after.meetingSpot, 'Library lobby');
  assert.equal(after.meetingAddress, '10 Main Street');
  assert.equal((await call('/meetups', { cookie: peer })).data[0].meetingSpot, 'Library lobby');
});

test('suggestions omit elapsed times and use the remainder of a window in progress', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-01T20:12:34.000Z') });
  const { call, admin } = await fixture(t);
  const { data: event } = await call('/meetups', {
    method: 'POST',
    cookie: admin,
    body: { title: 'Today and yesterday', startDate: '2026-11-30', endDate: '2026-12-01', durationMinutes: 60 },
  });
  const path = `/meetups/${event.id}` as const;
  const expired = { start: '2026-11-30T18:00:00.000Z', end: '2026-11-30T19:30:00.000Z' };
  const ongoing = { start: '2026-12-01T20:00:00.000Z', end: '2026-12-01T21:30:00.000Z' };
  const save = (windows: readonly UtcWindow[]) => call('/me/availability', { method: 'PUT', cookie: admin, body: { windows, weekly: [] } });
  assert.equal((await save([expired])).status, 204);
  assert.deepEqual((await call(path, { cookie: admin })).data.suggestions, []);
  assert.equal((await save([expired, ongoing])).status, 204);
  const { data: pending } = await call(path, { cookie: admin });
  assert.deepEqual(pending.suggestions, [
    { start: '2026-12-01T20:13:00.000Z', end: '2026-12-01T21:13:00.000Z', count: 1, includesMe: true },
  ]);
  const propose = (start: string) => call(path + '/proposal', {
    method: 'POST', cookie: admin, body: { start, proposalVersion: 0 },
  });
  assert.equal((await propose(expired.start)).status, 400);
  assert.equal((await propose(pending.suggestions[0].start)).status, 204);
  assert.equal((await call(path + '/confirm', {
    method: 'POST', cookie: admin, body: { proposalVersion: 1 },
  })).status, 204);
  t.mock.timers.setTime(Date.parse('2026-12-02T20:00:00.000Z'));
  assert.equal((await call(path, { cookie: admin })).data.confirmedStart, pending.suggestions[0].start);
});

test('chat availability follows weekly overnight exceptions and only appears while the member opts in', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-03-09T07:30:00.000Z') });
  const { call, admin } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'chat-peer')).cookie;
  const save = (exceptions: WeeklyAvailability[number]["exceptions"]) => call('/me/availability', {
    method: 'PUT', cookie: peer, body: {
      windows: [], weekly: [{ days: [0], start: '23:00', end: '01:00', exceptions }],
    },
  });
  assert.equal((await save([])).status, 204);
  const available = async () => required((await call('/crew', { cookie: admin })).data.find(member => member.id === 2)).availableToChat;
  assert.equal(await available(), false);
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { shareChat: true } })).status, 200);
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
  const save = (body: unknown) => call('/me/availability', { method: 'PUT', cookie: admin, body });
  assert.equal((await save(availability)).status, 204);
  for (const exception of [
    { date: '2026-02-29', start: null, end: null },
    { date: '2026-03-08', start: null, end: '10:30' },
    { date: '2026-03-08', start: '09:00', end: '09:00' },
    { date: '2026-03-09', start: null, end: null },
  ]) {
    assert.equal((await save({ ...availability, weekly: [{ ...availability.weekly[0], exceptions: [exception] }] })).status, 400);
  }
  assert.deepEqual((await call('/me/availability', { cookie: admin })).data, { ...availability, homeTimeZone: legacyTimeZone });
  const { data: event } = await call('/meetups', {
    method: 'POST',
    cookie: admin,
    body: { title: 'Spring forward', startDate: '2026-03-01', endDate: '2026-03-15', durationMinutes: 60 },
  });
  const { data: meetup } = await call(`/meetups/${event.id}`, { cookie: admin });
  assert.deepEqual(meetup.suggestions.map(suggestion => suggestion.start), [
    '2026-03-01T17:00:00.000Z',
    '2026-03-08T16:00:00.000Z',
    '2026-03-15T23:00:00.000Z',
  ]);
});

test('weekly home zones match in UTC across DST, fixed offsets, and non-hour offsets', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-02-28T10:00:00Z') });
  const { call, admin } = await fixture(t);
  const newMember = async (username: string, homeTimeZone: string) => {
    const token = await invite(call, admin);
    const response = await call('/auth/register', {
      method: 'POST', body: { token, username, password: peerPassword, homeTimeZone, termsVersion },
    });
    assert.equal(response.status, 204);
    return response.cookie;
  };
  const eastern = await newMember('eastern', 'America/New_York');
  const utc = await newMember('utc-member', 'UTC');
  const nepal = await newMember('nepal', 'Asia/Kathmandu');
  const phoenix = await newMember('phoenix', 'America/Phoenix');
  const profile = (await call('/me', { cookie: eastern })).data;
  assert.equal(profile.homeTimeZone, 'America/New_York');
  assert.equal(new Date(zonedTime(Date.parse('2026-03-08T02:30Z'), 'America/New_York')).toISOString(),
    '2026-03-08T07:30:00.000Z');
  assert.equal(new Date(zonedTime(Date.parse('2026-11-01T01:30Z'), 'America/New_York')).toISOString(),
    '2026-11-01T05:30:00.000Z');
  assert.equal((await call('/auth/register', {
    method: 'POST', body: { token: await invite(call, admin), username: 'bad-zone', password: peerPassword, homeTimeZone: 'Mars/Base' },
  })).status, 400);
  const weekly = (start: string, end: string) => [{ days: [0], start, end, exceptions: [] }];
  const windows = [{ start: '2026-03-12T07:30:00.000Z', end: '2026-03-12T08:30:00.000Z' }];
  for (const [cookie, start, end] of [[eastern, '09:00', '10:00'], [utc, '14:00', '15:00'],
    [nepal, '19:45', '20:45'], [phoenix, '07:00', '08:00']] as const) {
    assert.equal((await call('/me/availability', {
      method: 'PUT', cookie, body: { windows: cookie === eastern ? windows : [], weekly: weekly(start, end) },
    })).status, 204);
  }
  const body = { title: 'Spring hours', startDate: '2026-03-01', endDate: '2026-03-08', durationMinutes: 60 };
  const create = (changes: object = {}) => call('/meetups', { method: 'POST', cookie: eastern, body: { ...body, ...changes } });
  for (const invalid of [null, '+05:45', 'Mars/Base']) {
    assert.equal((await create({ planningTimeZone: invalid })).status, 400);
    assert.equal((await call('/me/availability', {
      method: 'PATCH', cookie: eastern, body: { add: [], remove: [], homeTimeZone: invalid },
    })).status, 400);
    assert.equal((await call('/me', { method: 'PATCH', cookie: eastern, body: { homeTimeZone: invalid } })).status, 400);
  }
  const { data: { id } } = await create();
  const path = `/meetups/${id}` as const;
  const detail = async () => (await call(path, { cookie: eastern })).data;
  const created = await detail();
  assert.equal(created.planningTimeZone, 'America/New_York');
  assert.deepEqual((await detail()).suggestions.map(({ start, count }) => [start, count]),
    [['2026-03-01T14:00:00.000Z', 4], ['2026-03-08T13:00:00.000Z', 1]]);
  assert.equal((await call('/auth/login', {
    method: 'POST', body: { username: 'eastern', password: peerPassword, deviceTimeZone: 'Asia/Tokyo' },
  })).status, 204);
  assert.deepEqual((await call('/me/availability', { cookie: eastern })).data,
    { homeTimeZone: 'America/New_York', windows, weekly: weekly('09:00', '10:00') });
  const changed = await call('/me', { method: 'PATCH', cookie: eastern, body: { homeTimeZone: 'Etc/UTC', aboutMe: 'Time zone changed' } });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.homeTimeZone, 'UTC');
  assert.equal(changed.data.aboutMe, 'Time zone changed');
  assert.deepEqual((await call('/me/availability', { cookie: eastern })).data,
    { homeTimeZone: 'UTC', windows, weekly: weekly('09:00', '10:00') });
  const updated = await detail();
  assert.equal(updated.planningTimeZone, 'America/New_York');
  assert.equal((await detail()).suggestions[0].start, '2026-03-01T09:00:00.000Z');

  const boundary = await create({ startDate: '2026-03-08', endDate: '2026-03-08', planningTimeZone: 'America/New_York' });
  assert.equal((await call('/me/availability', {
    method: 'PATCH', cookie: eastern, body: { add: [
      { start: '2026-03-08T04:00:00.000Z', end: '2026-03-09T04:00:00.000Z' },
    ], remove: [] },
  })).status, 204);
  const propose = (start: string) => call(`/meetups/${boundary.data.id}/proposal`, {
    method: 'POST', cookie: eastern, body: { start, proposalVersion: 0 },
  });
  assert.equal((await propose('2026-03-08T04:59:00.000Z')).status, 400);
  assert.equal((await propose('2026-03-09T03:01:00.000Z')).status, 400);
  assert.equal((await propose('2026-03-08T05:00:00.000Z')).status, 204);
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
  const save = (rule: WeeklyAvailability[number]) => call('/me/availability', { method: 'PUT', cookie: admin, body: { windows: [], weekly: [rule] } });
  assert.equal((await save(rule)).status, 204);
  for (const days of [[], [1, 3, 3], [1, 3, 7], [2, 3]]) {
    assert.equal((await save({ ...rule, days })).status, 400);
  }
  assert.deepEqual((await call('/me/availability', { cookie: admin })).data, { windows: [], weekly: [rule], homeTimeZone: legacyTimeZone });
  const starts = async (startDate: string, endDate: string) => {
    const { status, data: { id } } = await call('/meetups', {
      method: 'POST', cookie: admin, body: { title: 'Work week', startDate, endDate, durationMinutes: 60 },
    });
    assert.equal(status, 201);
    return (await call(`/meetups/${id}`, { cookie: admin })).data.suggestions.map(window => window.start);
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
  const save = (cookie: Session, windows: readonly UtcWindow[], weekly: WeeklyAvailability = []) => call('/me/availability', {
    method: 'PUT', cookie, body: { windows, weekly },
  });
  const crossing = { start: '2026-02-01T07:30:00.000Z', end: '2026-02-01T08:30:00.000Z' };
  const late = { start: '2026-03-29T06:30:00.000Z', end: '2026-03-29T07:30:00.000Z' };
  assert.equal((await save(admin, [], [{ days: [6], start: '23:30', end: '01:30', exceptions: [] }])).status, 204);
  assert.equal((await save(peer, [crossing, late])).status, 204);
  assert.equal((await save(guest, [late])).status, 204);
  const { data: meetup } = await call(`/meetups/${event.id}`, { cookie: admin });
  assert.deepEqual(meetup.suggestions, [
    { ...late, count: 3, includesMe: true },
    { ...crossing, count: 2, includesMe: true },
    { start: '2026-01-04T08:00:00.000Z', end: '2026-01-04T09:00:00.000Z', count: 1, includesMe: true },
  ]);
});

test('upgrading preserves legacy invites and confirmed meetups and deduplicates availability', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-migration-'));
  const path = join(directory, 'test.sqlite');
  const legacy = new DataSource({
    type: 'better-sqlite3', database: path, migrations: [InitialSchema1760000000000], migrationsRun: true,
  });
  const startTime = '2027-01-05T19:00:00.000Z';
  const endTime = '2027-01-05T20:00:00.000Z';
  const legacyToken = newToken();
  await legacy.initialize();
  try {
    await seedLegacyAdmin(legacy);
    await legacy.manager.transaction(async db => {
      const now = Date.now();
      await db.query(`
        INSERT INTO access_links(token_hash, kind, created_by, created_at, expires_at) VALUES (?, 'invite', 1, ?, ?)
      `, [tokenHash(legacyToken), now, now + 86_400_000]);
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
  const { data: history } = await call('/admin/links', { cookie });
  assert.equal(history[0].recipientName, null);
  assert.deepEqual((await call(`/links/${legacyToken}`)).data, { kind: 'invite' });
  const { data: profile } = await call('/me', { cookie });
  assert.equal(profile.email, '');
  assert.equal(profile.photoUrl, null);
  assert.equal(profile.aboutMe, '');
  const { data } = await call('/me/availability', { cookie });
  assert.equal(data.windows.length, 1501);
  assert.deepEqual(data.windows[0], { start: startTime, end: endTime });
  assert.deepEqual(data.weekly, []);
  assert.equal((await call('/me/availability', { method: 'PUT', cookie, body: data })).status, 413);
  const patch = (body: unknown) => call('/me/availability', { method: 'PATCH', cookie, body });
  const edited = { start: '2027-01-05T18:00:00.000Z', end: endTime };
  const unrelated = { start: '2027-01-06T19:00:00.000Z', end: '2027-01-06T20:00:00.000Z' };
  const weekly = [{ days: [1, 2], start: '09:00', end: '10:00', exceptions: [] }];
  const results = await Promise.all([
    patch({ add: [edited], remove: [data.windows[0]] }),
    patch({ add: [unrelated], remove: [] }),
    patch({ add: [], remove: [], weekly }),
  ]);
  assert.deepEqual(results.map(result => result.status), [204, 204, 204]);
  const expected = { windows: [edited, ...data.windows.slice(1), unrelated], weekly, homeTimeZone: legacyTimeZone };
  assert.deepEqual((await call('/me/availability', { cookie })).data, expected);
  assert.equal((await patch({ add: [], remove: [edited], weekly: null })).status, 400);
  assert.deepEqual((await call('/me/availability', { cookie })).data, expected);
  const confirmed = (await call('/meetups/1', { cookie })).data;
  assert.equal(confirmed.confirmedStart, startTime);
  assert.equal(confirmed.meetingSpot, null);
  assert.equal(confirmed.description, null);
  assert.equal((await call('/meetups/2', { cookie })).data.description, null);
});

test('upgrading the earlier Developer preview preserves login history and recognizes customized profiles', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-preview-migration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'test.sqlite');
  class MemberLastLogin1760000000002 {
    up(db: import('typeorm').QueryRunner) { return db.query('ALTER TABLE members ADD COLUMN last_login_at INTEGER'); }
  }
  const preview = new DataSource({
    type: 'better-sqlite3', database: path,
    migrations: [InitialSchema1760000000000, MemberAvailability1760000000001, MemberLastLogin1760000000002],
    migrationsRun: true,
  });
  const lastLoginAt = Date.parse('2026-11-01T12:00:00.000Z');
  await preview.initialize();
  try {
    await seedLegacyAdmin(preview);
    await preview.query('UPDATE members SET last_login_at = ?', [lastLoginAt]);
    await preview.query(`
      INSERT INTO members(username, password_hash, display_name, phone, share_phone, share_chat, areas) VALUES
        ('name', '', 'Name', '', 1, 1, '[]'),
        ('phone', '', 'phone', '+14155550106', 1, 1, '[]'),
        ('private-phone', '', 'private-phone', '', 0, 1, '[]'),
        ('private-chat', '', 'private-chat', '', 1, 0, '[]'),
        ('area', '', 'area', '', 1, 1, '["Eastside"]')
    `);
  } finally {
    await preview.destroy();
  }
  const migrated = await openDatabase(path);
  try {
    assert.deepEqual(await migrated.run(db => db.query('SELECT last_login_at, last_active_at, root_credential_id FROM members WHERE id = 1')),
      [{ last_login_at: lastLoginAt, last_active_at: null, root_credential_id: null }]);
    const members = await migrated.run(db => db.query<{ has_edited_profile: number; mention_handle: string | null }[]>(
      'SELECT * FROM members ORDER BY id',
    ));
    assert.deepEqual(members.map(member => member.has_edited_profile), [0, 1, 1, 1, 1, 1]);
    assert.equal(members[0].mention_handle, 'member-1');
  } finally {
    await migrated.onApplicationShutdown();
  }
});

test('upgrading keeps previously saved emails private until their owners opt in', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-email-sharing-migration-'));
  const path = join(directory, 'test.sqlite');
  const legacy = new DataSource({
    type: 'better-sqlite3', database: path,
    migrations: [
      InitialSchema1760000000000, MemberAvailability1760000000001, RootAdmin1760000000002,
      MemberLastLogin1760000000003, MemberProfileEdited1760000000004, MemberEmail1760000000005,
    ],
    migrationsRun: true,
  });
  const email = 'private-before-upgrade@example.com';
  const phone = '415-555-0106';
  await legacy.initialize();
  try {
    await seedLegacyAdmin(legacy);
    await legacy.query('UPDATE members SET email = ?, phone = ?, share_phone = 0 WHERE username = ?',
      [email, '+14155550106', adminCredentials.username]);
    await legacy.query("INSERT INTO members(username, password_hash, display_name) VALUES ('blank-email', '', 'Blank email')");
  } finally {
    await legacy.destroy();
  }
  const call = await start(t, path, directory);
  const { cookie } = await call('/auth/login', { method: 'POST', body: adminCredentials });
  const { data: profile } = await call('/me', { cookie });
  assert.equal(profile.email, email);
  assert.equal(profile.shareEmail, false);
  assert.equal(profile.emailAudience, 'onlyMe');
  assert.equal(profile.phone, phone);
  assert.equal(profile.phoneAudience, 'onlyMe');
  assert.deepEqual(profile.emailMemberIds, []);
  assert.deepEqual(profile.phoneMemberIds, []);
  const { cookie: viewer } = await register(call, await invite(call, cookie), 'migration-viewer');
  const directoryMember = async () => (await call('/crew', { cookie: viewer })).data.find(member => member.id === profile.id);
  assert.equal(required((await directoryMember())).email, null);
  assert.equal(required((await directoryMember())).phone, null);
  const migrated = await openDatabase(path);
  try {
    const [blank] = await migrated.run(db => db.query(
      "SELECT phone_audience, email_audience FROM members WHERE username = 'blank-email'"));
    assert.deepEqual(blank, { phone_audience: 'everyone', email_audience: 'everyone' });
  } finally {
    await migrated.onApplicationShutdown();
  }
  assert.equal((await call('/me', { method: 'PATCH', cookie, body: { shareEmail: true } })).status, 200);
  assert.equal(required((await directoryMember())).email, email);
});

test('production demo loading requires a separate password and preserves data on rejection', async t => {
  const previousEnabled = process.env.DEMO_SCENARIOS;
  const previousNodeEnv = process.env.NODE_ENV;
  let db: InstanceType<typeof Database> | undefined;
  t.after(async () => {
    await db?.onApplicationShutdown();
    for (const [key, value] of ([['DEMO_SCENARIOS', previousEnabled], ['NODE_ENV', previousNodeEnv]] as const)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  delete process.env.DEMO_SCENARIOS;
  process.env.NODE_ENV = 'production';
  const rootPassword = 'root-test-password';
  const demoPassword = 'private-demo-password';
  const { call, admin, path } = await rootFixture(t, rootPassword);
  const login = (username: string, password: string) => call('/auth/login', { method: 'POST', body: { username, password } });
  const root = (await login('dylanh', rootPassword)).cookie;
  const scenarios = '/admin/database/scenarios';
  const reset = (cookie: Session, demoPassword: unknown, currentPassword = rootPassword) => call('/admin/database/reset', {
    method: 'POST', cookie, body: { scenario: 'crew-demo', currentPassword, demoPassword },
  });
  db = await openDatabase(path);
  assert.deepEqual(await db.run(sql => sql.query('SELECT username FROM members ORDER BY username')),
    [{ username: 'crew-admin' }, { username: 'dylanh' }]);
  await invite(call, root);
  await db.run(async sql => {
    await sql.query("INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id) VALUES ('Existing meetup', '2027-01-01', '2027-01-01', 60, 1)");
    await sql.query('INSERT INTO member_availability(member_id, start, end) VALUES (1, 1, 2)');
  });
  const snapshot = () => db.run(async sql => {
    const rows = [];
    for (const table of ['members', 'member_availability', 'meetups', 'access_links', 'sessions']) {
      rows.push(await sql.query(`SELECT * FROM ${table}`));
    }
    return rows;
  });

  await t.test('invalid production requests leave the database intact', async () => {
    const before = await snapshot();
    assert.equal((await call(scenarios, { cookie: admin })).status, 403);
    assert.equal((await reset(admin, demoPassword)).status, 403);
    assert.equal((await reset(root, demoPassword, 'incorrect-password')).status, 403);
    for (const invalid of [undefined, 'test', ' '.repeat(8), 'x'.repeat(129), 12345678]) {
      const response = await reset(root, invalid);
      assert.equal(response.status, 400);
      assert.match(errorMessage(response.data), /8–128 characters/);
    }
    const reused = await reset(root, rootPassword);
    assert.equal(reused.status, 400);
    assert.match(errorMessage(reused.data), /different/i);
    assert.deepEqual(await snapshot(), before);
  });

  await t.test('the selected password signs in active demo members', async () => {
    assert.deepEqual((await call(scenarios, { cookie: root })).data,
      [{ id: 'crew-demo', title: 'Crew demo', requiresDemoPassword: true }]);
    assert.equal((await reset(root, demoPassword)).status, 204);
    assert.equal((await call('/me', { cookie: root })).status, 401);
    assert.equal((await call('/me', { cookie: admin })).status, 401);
    assert.equal((await login('demo02', 'test')).status, 401);
    assert.equal((await login('demo02', rootPassword)).status, 401);
    assert.equal((await login('demo20', demoPassword)).status, 401);
    const demo = await login('demo02', demoPassword);
    assert.equal(demo.status, 204);
    assert.equal((await call('/me', { cookie: demo.cookie })).data.username, 'demo02');
    assert.equal((await login('dylanh', rootPassword)).status, 204);
  });
});

test('demo scenario discovery and reset require the root admin and seed a complete crew', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-30T20:00:00.000Z'));
  const previousEnabled = process.env.DEMO_SCENARIOS;
  const previousNodeEnv = process.env.NODE_ENV;
  t.after(() => {
    for (const [key, value] of ([['DEMO_SCENARIOS', previousEnabled], ['NODE_ENV', previousNodeEnv]] as const)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  delete process.env.DEMO_SCENARIOS;
  process.env.NODE_ENV = 'test';
  const rootPassword = 'test';
  const { call, admin, path } = await rootFixture(t, rootPassword);
  const login = (username: string, password: string) => call('/auth/login', { method: 'POST', body: { username, password } });
  const root = (await login('dylanh', rootPassword)).cookie;
  const scenarios = '/admin/database/scenarios';
  const reset = (cookie: Session, scenario = 'crew-demo', currentPassword = rootPassword) =>
    call('/admin/database/reset', { method: 'POST', cookie, body: { currentPassword, scenario } });
  assert.equal((await call(scenarios)).status, 401);
  assert.equal((await call(scenarios, { cookie: admin })).status, 403);
  assert.deepEqual((await call(scenarios, { cookie: root })).data, []);
  assert.equal((await reset(root)).status, 400);

  process.env.DEMO_SCENARIOS = '1';
  assert.deepEqual((await call(scenarios, { cookie: root })).data,
    [{ id: 'crew-demo', title: 'Crew demo', requiresDemoPassword: false }]);
  assert.equal((await reset(admin)).status, 403);
  assert.equal((await reset(root, 'unknown')).status, 400);
  assert.equal((await reset(root, 'crew-demo', 'wrong')).status, 403);

  const token = await invite(call, root);
  const db = await openDatabase(path);
  try {
    const weekly = '[{"days":[5],"start":"18:00","end":"22:00","exceptions":[]}]';
    await db.run(sql => sql.query("UPDATE members SET display_name = 'Operator', weekly_availability = ? WHERE username = 'dylanh'", [weekly]));
    const [operator] = await db.run(sql => sql.query("SELECT * FROM members WHERE username = 'dylanh'"));
    await db.run(sql => sql.query('INSERT INTO member_availability (member_id, start, end) VALUES (?, 1, 2)', [operator.id]));
    const resetLink = await call('/admin/links', {
      method: 'POST', cookie: root, body: { kind: 'reset', memberId: 1 },
    });
    assert.equal(resetLink.status, 201);
    const existing = await call('/meetups', {
      method: 'POST', cookie: root, body: { title: 'Old meetup', startDate: '2026-12-02', endDate: '2026-12-02', durationMinutes: 60 },
    });
    assert.equal(existing.status, 201);
    await db.run(sql => sql.query("CREATE TRIGGER reject_demo BEFORE INSERT ON members WHEN NEW.username = 'demo20' BEGIN SELECT RAISE(ABORT, 'test failure'); END"));
    assert.equal((await reset(root)).status, 500);
    assert.equal((await call('/me', { cookie: root })).status, 200);
    assert.equal((await call('/admin/members', { cookie: root })).data.length, 2);
    assert.equal((await call(`/links/${token}`)).status, 200);
    assert.equal((await call('/meetups', { cookie: root })).data[0].title, 'Old meetup');
    await db.run(sql => sql.query('DROP TRIGGER reject_demo'));

    const result = await reset(root);
    assert.equal(result.status, 204);
    assert.equal(result.cookie, 'virtue_session=');
    for (const cookie of [root, admin]) assert.equal((await call('/me', { cookie })).status, 401);
    assert.equal((await call(`/links/${token}`)).status, 404);
    assert.equal((await call(`/links/${resetLink.data.token}`)).status, 404);
    const rows = await db.run(sql => sql.query<(import('../src/auth.js').Member & { share_phone: number })[]>('SELECT * FROM members ORDER BY username'));
    assert.equal(rows.length, 21);
    assert.equal(rows.filter(row => row.active).length, 20);
    assert.deepEqual(rows.at(-1), { ...operator, weekly_availability: '[]' });
    const demo = rows.slice(0, 20);
    assert.equal(demo.filter(member => member.share_phone && member.phone).length, 14);
    assert.equal(demo.filter(member => member.share_phone).length, 14);
    assert.equal(demo.filter(member => member.share_chat).length, 12);
    assert.equal(new Set(demo.filter(member => member.active)
      .map(member => `${member.share_phone},${member.share_chat}`)).size, 4);
    for (const member of demo) {
      assert.ok(JSON.parse(member.weekly_availability).length > 0, `${member.username} needs weekly hours`);
    }
    const chatMembers = demo.filter(member => member.active && member.share_chat);
    // Check continuous coverage of each shift, including on DST Sundays.
    for (const monday of ['2026-12-07', '2027-03-08', '2027-11-01']) {
      const weekStart = Date.parse(monday);
      const shift = 8 * 60 * minute;
      const shifts: Parameters<typeof proposalScheduleFits>[2] = [];
      for (let wall = weekStart; wall < weekStart + 7 * day; wall += shift) {
        shifts.push({ id: wall, start: zonedTime(wall, legacyTimeZone), end: zonedTime(wall + shift, legacyTimeZone) });
      }
      const coverage = await db.run(sql => Promise.all(chatMembers.map(member => proposalScheduleFits(sql, member, [...shifts]))));
      for (const { id, start } of shifts) {
        const membersCoveringShift = coverage.filter(fits => fits.get(id)).length;
        assert.ok(membersCoveringShift >= 2, `Fewer than two chat members cover the shift at ${new Date(start).toISOString()}`);
      }
    }
    const newRoot = await login('dylanh', rootPassword);
    assert.equal(newRoot.status, 204);
    assert.deepEqual((await call('/me/availability', { cookie: newRoot.cookie })).data, { windows: [], weekly: [], homeTimeZone: legacyTimeZone });
  } finally { await db.onApplicationShutdown(); }
  assert.equal((await login('demo20', 'test')).status, 401);
  assert.equal((await login('demo01', ' test ')).status, 401);
  const maya = await login('demo01', 'test');
  assert.equal(maya.status, 204);
  assert.equal((await call('/admin/members', {
    method: 'POST', cookie: maya.cookie, body: { username: 'new-demo', password: 'test', displayName: 'New Demo' },
  })).status, 400);
  const { data: crew } = await call('/crew', { cookie: maya.cookie });
  assert.deepEqual(crew.filter(member => member.photoUrl).map(member => member.displayName), ['Avery Reed', 'Maya Chen', 'Sam Brooks']);
  assert.equal(required(crew.find(member => member.displayName === 'Maya Chen')).mentionHandle, 'maya-chen');
  for (const member of crew.filter(member => member.photoUrl)) {
    const image = await call(required(member.photoUrl).slice('/api'.length), { cookie: maya.cookie });
    assert.equal(image.status, 200);
    const { width, height } = await sharp(imageBytes(image.data)).metadata();
    assert.deepEqual({ width, height }, { width: 160, height: 160 });
  }
  assert.equal(crew.filter(member => member.phone).length, 13);
  assert.equal(required(crew.find(member => member.displayName === 'Jordan Lee')).phone, '702-555-0102');
  assert.equal(required(crew.find(member => member.displayName === 'Priya Shah')).phone, null);
  const emails = crew.filter(member => member.email).map(member => member.email);
  assert.equal(emails.length, 7);
  assert.equal(new Set(emails).size, 7);
  for (const email of emails) assert.match(email ?? '', /^[a-z.]+@example\.com$/);
  assert.equal(required(crew.find(member => member.displayName === 'Priya Shah')).email, null);
  const priya = await login('demo03', 'test');
  const { data: profile } = await call('/me', { cookie: priya.cookie });
  assert.equal(profile.phone, '702-555-0103');
  assert.equal(profile.email, '');
  assert.equal(profile.hasEditedProfile, true);
  const { data: meetups } = await call('/meetups', { cookie: maya.cookie });
  assert.equal(meetups.length, 5);
  const detail = async (title: string) => (await call(`/meetups/${required(meetups.find(item => item.title === title)).id}`, { cookie: maya.cookie })).data;
  const dinner = await detail('Crew Dinner');
  assert.equal(dinner.photosOpen, true);
  assert.deepEqual(dinner.suggestions[0], {
    start: '2026-12-12T03:00:00.000Z', end: '2026-12-12T04:00:00.000Z', count: 7, includesMe: true,
  });
  const workshop = await detail('Planning Workshop');
  assert.equal(workshop.responded, 8);
  assert.deepEqual(workshop.suggestions, []);
  const coffee = await detail('Tuesday Coffee');
  assert.equal(coffee.responded, 6);
  assert.deepEqual(coffee.suggestions, []);
  const walk = await detail('Coffee and a Walk');
  assert.equal(walk.confirmedStart, '2026-12-12T18:00:00.000Z');
  assert.equal(walk.photosOpen, true);
  assert.equal((await detail('Board Game Afternoon')).confirmedStart, '2026-12-13T21:00:00.000Z');
});

test('root can remove tracked demo data while preserving user data and its dependencies', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-30T20:00:00.000Z'));
  const previousDemoScenarios = process.env.DEMO_SCENARIOS;
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.DEMO_SCENARIOS = '1';
  process.env.NODE_ENV = 'test';
  t.after(() => {
    if (previousDemoScenarios === undefined) delete process.env.DEMO_SCENARIOS;
    else process.env.DEMO_SCENARIOS = previousDemoScenarios;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });
  const password = 'test';
  const { call, admin, path, verifierPath } = await rootFixture(t, password);
  const login = (username: string) => call('/auth/login', { method: 'POST', body: { username, password } });
  const originalRoot = (await login('dylanh')).cookie;
  const remove = (cookie?: Session, body: unknown = { currentPassword: password }, headers?: Record<string, string>) =>
    call('/admin/database/remove-seeded', { method: 'POST', cookie, body, headers });
  assert.equal((await remove()).status, 401);
  assert.equal((await remove(admin)).status, 403);
  assert.equal((await remove(originalRoot, { currentPassword: 'incorrect' })).status, 403);
  assert.equal((await remove(originalRoot, { currentPassword: password, scenario: 'crew-demo' })).status, 400);
  assert.equal((await remove(originalRoot, undefined, { Origin: 'https://foreign.example' })).status, 403);
  assert.equal((await call('/admin/database/reset', {
    method: 'POST', cookie: originalRoot, body: { currentPassword: password, scenario: 'crew-demo' },
  })).status, 204);

  const root = (await login('dylanh')).cookie;
  const maya = (await login('demo01')).cookie;
  const jordan = (await login('demo02')).cookie;
  const priya = (await login('demo03')).cookie;
  const sam = (await login('demo05')).cookie;
  const avery = (await login('demo09')).cookie;
  const quinn = (await login('demo13')).cookie;
  const riley = (await login('demo06')).cookie;
  const taylor = (await login('demo15')).cookie;
  const crewMembers = (await call('/admin/members', { cookie: root })).data;
  const memberId = (username: string) => required(crewMembers.find(member => member.username === username)).id;
  const resetMember = async (api: Call, username: string, newPassword: string) => {
    const reset = await api('/admin/links', {
      method: 'POST', cookie: root, body: { kind: 'reset', memberId: memberId(username) },
    });
    assert.equal(reset.status, 201);
    const updated = await api('/auth/reset', { method: 'POST', body: { token: reset.data.token, password: newPassword } });
    assert.equal(updated.status, 204);
    return updated.cookie;
  };
  const resetPassword = 'member-chosen-password';
  const quinnAfterReset = await resetMember(call, 'demo13', resetPassword);
  assert.equal((await call(`/admin/members/${memberId('demo17')}`, {
    method: 'PATCH', cookie: root, body: { isAdmin: true },
  })).status, 200);
  assert.equal((await call(`/admin/members/${memberId('demo20')}`, {
    method: 'PATCH', cookie: root, body: { active: true },
  })).status, 200);
  const inviteToken = await invite(call, maya);
  const peer = await register(call, inviteToken, 'demo99');
  assert.equal(peer.status, 204);
  const rootInvite = await invite(call, root);

  const photo = await sharp({ create: { width: 160, height: 160, channels: 3, background: 'red' } }).jpeg().toBuffer();
  assert.equal((await call('/me', {
    method: 'PATCH', cookie: root, body: {
      displayName: 'Operator', photo: photo.toString('base64'), phone: '415-555-0106',
      phoneAudience: 'selected', phoneMemberIds: [memberId('demo04')],
    },
  })).status, 200);
  assert.equal((await call('/me', {
    method: 'PATCH', cookie: sam, body: { displayName: 'Actual profile' },
  })).status, 200);
  assert.equal((await call('/me', {
    method: 'PATCH', cookie: priya, body: { phone: '415-555-0106' },
  })).status, 200);
  const rootProfile = (await call('/me', { cookie: root })).data;
  const windows = [{ start: '2026-12-12T02:00:00.000Z', end: '2026-12-12T04:00:00.000Z' }];
  const weekly = [{ days: [5], start: '18:00', end: '21:00', exceptions: [] }];
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: root, body: { windows, weekly } })).status, 204);
  const originalWeekly = (await call('/me/availability', { cookie: quinnAfterReset })).data.weekly;
  const saveQuinnWeekly = async (weekly: WeeklyAvailability, add: UtcWindow[] = []) => {
    const result = await call('/me/availability', {
      method: 'PATCH', cookie: quinnAfterReset, body: { add, remove: [], weekly },
    });
    assert.equal(result.status, 204, errorMessage(result.data));
  };
  await saveQuinnWeekly([...originalWeekly, ...weekly], windows);
  const jordanWeekly = (await call('/me/availability', { cookie: jordan })).data.weekly;
  const saveJordanWeekly = async (weekly: WeeklyAvailability) => assert.equal((await call('/me/availability', {
    method: 'PATCH', cookie: jordan, body: { add: [], remove: [], weekly },
  })).status, 204);
  const modified = { ...jordanWeekly[1], start: '13:00' };
  await saveJordanWeekly([modified]);
  await saveJordanWeekly([...jordanWeekly.slice(0, 1), modified]);

  const existingMeetups = (await call('/meetups', { cookie: root })).data;
  const workshop = existingMeetups.find(meetup => meetup.title === 'Planning Workshop');
  assert.ok(workshop);
  const pending = existingMeetups.find(meetup => meetup.title === 'Tuesday Coffee');
  assert.ok(pending);
  const proposedStart = '2026-12-08T18:00:00.000Z';
  const workshopStart = '2026-12-10T18:00:00.000Z';
  const writeMeetup = (meetup: { id: number }, action: string, cookie: Session, body: unknown) =>
    call('/meetups/' + meetup.id + '/' + action, { method: 'POST', cookie, body });
  const workshopHours = { start: workshopStart, end: '2026-12-11T03:00:00.000Z' };
  const coffeeHours = { start: proposedStart, end: '2026-12-08T18:30:00.000Z' };
  const editHours = (cookie: Session, add: UtcWindow[], remove: UtcWindow[]) =>
    call('/me/availability', { method: 'PATCH', cookie, body: { add, remove } });
  assert.equal((await editHours(taylor, [workshopHours], [])).status, 204);
  assert.equal((await editHours(avery, [coffeeHours], [])).status, 204);
  assert.equal((await writeMeetup(workshop, 'proposal', taylor, {
    start: workshopStart, proposalVersion: 0,
  })).status, 204);
  assert.equal((await writeMeetup(workshop, 'confirm', taylor, { proposalVersion: 1, meetingSpot: 'Library' })).status, 204);
  assert.equal((await writeMeetup(pending, 'proposal', avery, { start: proposedStart, proposalVersion: 0 })).status, 204);
  assert.equal((await editHours(taylor, [], [workshopHours])).status, 204);
  assert.equal((await editHours(avery, [], [coffeeHours])).status, 204);
  assert.equal((await writeMeetup(pending, 'rsvp', riley, { proposalVersion: 1, answer: 'maybe' })).status, 204);
  assert.equal((await writeMeetup(pending, 'rsvp', peer.cookie, { proposalVersion: 1, answer: 'yes' })).status, 204);
  const averyMeetup = await call('/meetups', {
    method: 'POST', cookie: avery,
    body: { title: 'Crew Dinner', startDate: '2026-12-11', endDate: '2026-12-11', durationMinutes: 60 },
  });
  assert.equal(averyMeetup.status, 201);

  await t.test('rollback preserves demo and real rows on a mid-cleanup error', async () => {
    const db = await openDatabase(path);
    try {
      await db.run(sql => sql.query("CREATE TRIGGER reject_seed_cleanup BEFORE DELETE ON members WHEN OLD.username = 'demo04' BEGIN SELECT RAISE(ABORT, 'test failure'); END"));
      assert.equal((await remove(root)).status, 500);
      assert.equal((await call('/me', { cookie: jordan })).status, 200);
      assert.equal((await call('/meetups', { cookie: root })).data.length, 6);
      assert.deepEqual((await call('/me', { cookie: root })).data.phoneMemberIds, [memberId('demo04')]);
      await db.run(sql => sql.query('DROP TRIGGER reject_seed_cleanup'));
    } finally {
      await db.onApplicationShutdown();
    }
  });

  await t.test('provenance persists and cleanup can be repeated', async sub => {
    const reopened = await start(sub, path, undefined, verifierPath);
    const removeFromReopened = () => reopened('/admin/database/remove-seeded', {
      method: 'POST', cookie: root, body: { currentPassword: password },
    });
    const result = await removeFromReopened();
    assert.equal(result.status, 200);
    assert.equal(result.cookie, undefined);
    assert.equal((await reopened('/me', { cookie: maya })).status, 401);
    assert.equal((await reopened('/auth/login', { method: 'POST', body: { username: 'demo01', password } })).status, 401);
    assert.deepEqual(result.data.removed, { members: 10, meetups: 3, windows: 4, photos: 3 });
    assert.deepEqual(result.data.retained.members, [
      { username: 'demo01', reasons: ['access links'], needsPasswordReset: true },
      { username: 'demo02', reasons: ['availability'], needsPasswordReset: true },
      { username: 'demo03', reasons: ['profile edits'], needsPasswordReset: true },
      { username: 'demo05', reasons: ['profile edits'], needsPasswordReset: true },
      { username: 'demo06', reasons: ['meetup replies'], needsPasswordReset: true },
      { username: 'demo09', reasons: ['meetups'], needsPasswordReset: true },
      { username: 'demo13', reasons: ['availability', 'access links'], needsPasswordReset: false },
      { username: 'demo15', reasons: ['meetups'], needsPasswordReset: true },
      { username: 'demo17', reasons: ['access changes'], needsPasswordReset: true },
      { username: 'demo20', reasons: ['access changes'], needsPasswordReset: true },
    ]);
    assert.deepEqual(result.data.retained.meetups, [
      { id: workshop.id, title: 'Planning Workshop', reason: 'confirmed after loading' },
      { id: pending.id, title: 'Tuesday Coffee', reason: 'time proposed after loading' },
    ]);
    assert.deepEqual((await reopened('/me', { cookie: root })).data, { ...rootProfile, phoneMemberIds: [] });
    assert.equal((await reopened(required(rootProfile.photoUrl).slice('/api'.length), { cookie: root })).status, 200);
    assert.equal((await reopened('/me', { cookie: peer.cookie })).data.username, 'demo99');
    assert.equal((await reopened('/me', { cookie: jordan })).status, 401);
    assert.equal((await reopened('/me', { cookie: sam })).status, 401);
    assert.equal((await reopened('/me', { cookie: quinn })).status, 401);
    assert.equal((await reopened('/me', { cookie: quinnAfterReset })).data.shareChat, false);
    assert.equal((await reopened('/auth/login', {
      method: 'POST', body: { username: 'demo13', password: resetPassword },
    })).status, 204);
    assert.deepEqual((await reopened('/me/availability', { cookie: root })).data, { windows, weekly, homeTimeZone: legacyTimeZone });
    assert.deepEqual((await reopened('/me/availability', { cookie: quinnAfterReset })).data, { windows, weekly, homeTimeZone: legacyTimeZone });
    assert.equal((await reopened(`/links/${rootInvite}`)).status, 200);
    assert.equal((await reopened('/admin/links', { cookie: root })).data.find(link => link.createdBy === 'demo01')?.usedBy, 'Crew member');
    const remainingMembers = (await reopened('/admin/members', { cookie: root })).data;
    assert.equal(required(remainingMembers.find(member => member.username === 'demo01')).isAdmin, false);
    assert.equal(required(remainingMembers.find(member => member.username === 'demo17')).isAdmin, true);
    assert.equal(required(remainingMembers.find(member => member.username === 'demo20')).active, true);
    const remainingMeetups = (await reopened('/meetups', { cookie: root })).data;
    assert.deepEqual(remainingMeetups.map(meetup => meetup.id), [pending.id, workshop.id, averyMeetup.data.id]);
    assert.equal(remainingMeetups[0].proposedStart, proposedStart);
    assert.equal(remainingMeetups[1].meetingSpot, 'Library');
    assert.equal((await reopened(`/meetups/${pending.id}`, { cookie: peer.cookie })).data.rsvp, 'yes');
    assert.deepEqual((await removeFromReopened()).data, {
      removed: { members: 0, meetups: 0, windows: 0, photos: 0 },
      retained: result.data.retained,
    });
    const recoveredSam = await resetMember(reopened, 'demo05', resetPassword);
    const samProfile = (await reopened('/me', { cookie: recoveredSam })).data;
    assert.equal(samProfile.displayName, 'Actual profile');
    assert.equal(samProfile.photoUrl, null);
    assert.equal(samProfile.email, '');
    assert.equal(samProfile.phone, '');
    assert.deepEqual(samProfile.areas, []);
    const recoveredPriya = await resetMember(reopened, 'demo03', resetPassword);
    const priyaProfile = (await reopened('/me', { cookie: recoveredPriya })).data;
    assert.equal(priyaProfile.phone, '415-555-0106');
    assert.equal(priyaProfile.sharePhone, false);
    assert.equal((await reopened(`/crew/${priyaProfile.id}`, { cookie: root })).data.phone, null);
    const recoveredJordan = await resetMember(reopened, 'demo02', resetPassword);
    assert.deepEqual((await reopened('/me/availability', { cookie: recoveredJordan })).data,
      { windows: [], weekly: [jordanWeekly[0], modified], homeTimeZone: legacyTimeZone });
    const recoveredAvery = await resetMember(reopened, 'demo09', resetPassword);
    assert.deepEqual((await reopened('/me/availability', { cookie: recoveredAvery })).data, { windows: [], weekly: [], homeTimeZone: legacyTimeZone });
    const replies = (await reopened(`/meetups/${pending.id}`, { cookie: recoveredAvery })).data.rsvpTally;
    assert.ok(replies);
    assert.equal(replies.canMakeIt, 2);
    assert.equal(replies.maybe, 1);
  });
});
const chatPath = '/api/chat/socket.io';

test('a pre-attendance server sees only normal messages and can insert after a private notice', async t => {
  const now = Date.parse('2026-10-31T18:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const { cookie } = await register(call, await invite(call, admin), 'private-attendee');
  const profile = await call('/me', { method: 'PATCH', cookie, body: { showMeetupAttendance: false } });
  assert.equal(profile.status, 200);
  const meetup = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Coffee', startDate: '2026-11-01', endDate: '2026-11-02', durationMinutes: 60,
    start: '2026-11-01T19:00:00.000Z', acknowledgeAvailability: true,
  } });
  assert.equal(meetup.status, 201);
  const { id: meetupId } = meetup.data;
  const legacy = await new DataSource({ type: 'better-sqlite3', database: path }).initialize();
  try {
    // The first notice must be able to reserve an ID before the first ordinary message.
    assert.deepEqual(await legacy.query("SELECT seq FROM sqlite_sequence WHERE name = 'chat_messages'"), []);
    const observer = chatSocket(t, call, admin, { Origin: call.origin });
    const ready = socketOnce(observer, 'connect', { signal: AbortSignal.timeout(3000) });
    observer.connect();
    await ready;
    assert.equal((await call(`/meetups/${meetupId}/rsvp`, {
      method: 'POST', cookie, body: { answer: 'yes', proposalVersion: 1 },
    })).status, 204);
    const published = socketOnce(observer, 'chat:changed', { signal: AbortSignal.timeout(3500) });
    t.mock.timers.setTime(now + 10_000);
    await published;
    const crew = '/chat/crew/messages' as const;
    const history = async () => (await call(crew, { cookie: admin, headers: attendanceHeaders })).data;
    const [notice] = await history();
    assert.deepEqual(notice, {
      kind: 'meetup-attendance', id: 1, createdAt: now + 10_000, meetupId, meetupTitle: 'Coffee', displayName: 'Crew member',
    });
    // The previous binary selected every Crew Chat row and included these identity fields.
    const oldHistory = () => legacy.query(`
      SELECT c.id, c.kind, c.sender_id AS senderId, m.display_name AS displayName
      FROM chat_messages c JOIN members m ON m.id = c.sender_id
      WHERE c.member_low IS NULL AND c.member_high IS NULL AND c.announcement = 0
      ORDER BY c.id DESC LIMIT 50
    `);
    assert.deepEqual(await oldHistory(), []);
    const [message] = await legacy.query(`
      INSERT INTO chat_messages(sender_id, client_id, body, created_at) VALUES (1, 'legacy', 'Hello', ?) RETURNING id
    `, [now + 11_000]);
    assert.equal(message.id, notice.id + 1);
    assert.deepEqual(await oldHistory(), [{ id: message.id, kind: 'message', senderId: 1, displayName: adminCredentials.username }]);
    assert.deepEqual((await history()).map(row => row.id), [notice.id, message.id]);

    await call.close();
    await legacy.destroy();
    const migrated = await new DataSource({ type: 'better-sqlite3', database: path,
      migrations: Object.values(migrationTypes) }).initialize();
    try {
      await undoMigrationsFrom(migrated, 1760000000033);
      assert.deepEqual(await migrated.query('SELECT id, body FROM chat_messages'), [{ id: message.id, body: 'Hello' }]);
      assert.deepEqual(await migrated.query('SELECT answer FROM meetup_rsvps'), [{ answer: 'yes' }]);
      assert.deepEqual(await migrated.query("SELECT name FROM sqlite_master WHERE name = 'chat_attendance_notices'"), []);
    } finally {
      await migrated.destroy();
    }
  } finally {
    if (legacy.isInitialized) await legacy.destroy();
  }
});

test('legacy chat clients paginate and mark ordinary messages read without attendance capability', async t => {
  const now = Date.parse('2026-10-31T18:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const { cookie } = await register(call, await invite(call, admin), 'chat-compatibility-peer');
  const memberId = (await call('/me', { cookie })).data.id;
  const meetup = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Coffee', startDate: '2026-11-01', endDate: '2026-11-02', durationMinutes: 60,
    start: '2026-11-01T19:00:00.000Z', acknowledgeAvailability: true,
  } });
  assert.equal(meetup.status, 201);
  const crew = '/chat/crew/messages' as const;
  const read = '/chat/crew/read' as const;
  const observer = chatSocket(t, call, admin, { Origin: call.origin });
  const ready = socketOnce(observer, 'connect', { signal: AbortSignal.timeout(3000) });
  observer.connect();
  await ready;
  const { id } = meetup.data;
  assert.equal((await call(`/meetups/${id}/rsvp`, {
    method: 'POST', cookie, body: { answer: 'yes', proposalVersion: 1 },
  })).status, 204);
  const published = socketOnce(observer, 'chat:changed', { signal: AbortSignal.timeout(3500) });
  t.mock.timers.setTime(now + 10_000);
  await published;
  const [notice] = (await call(crew, { cookie: admin, headers: attendanceHeaders })).data;
  assert.equal(notice.kind, 'meetup-attendance');
  assert.deepEqual((await call(crew, { cookie: admin })).data, []);
  const db = await openDatabase(path);
  try {
    const [{ id: first }] = await db.run(sql => sql.query<{ id: number }[]>(`
      INSERT INTO chat_messages(sender_id, client_id, body, created_at) VALUES (?, 'first', 'First unread', ?) RETURNING id
    `, [memberId, now + 11_000]));
    assert.deepEqual((await call(read, { cookie: admin })).data, { firstUnreadId: first, hasOlder: false });
    assert.deepEqual((await call(read, { cookie: admin, headers: attendanceHeaders })).data, { firstUnreadId: first, hasOlder: true });
    assert.equal((await call(read, { method: 'PUT', cookie: admin, body: { messageId: first } })).status, 204);
    assert.equal((await call(read, { cookie: admin })).data.firstUnreadId, null);
    assert.equal((await call(`/meetups/${id}/rsvp`, {
      method: 'POST', cookie, body: { answer: 'no', proposalVersion: 1 },
    })).status, 204);
    assert.equal((await call(`/meetups/${id}/rsvp`, {
      method: 'POST', cookie, body: { answer: 'yes', proposalVersion: 1 },
    })).status, 204);
    const republished = socketOnce(observer, 'chat:changed', { signal: AbortSignal.timeout(3500) });
    t.mock.timers.setTime(now + 20_000);
    await republished;
    const [currentNotice] = (await call(crew, { cookie: admin, headers: attendanceHeaders })).data
      .filter(row => row.kind === 'meetup-attendance');
    const later = await db.run(sql => sql.query<{ id: number }[]>(`
      WITH RECURSIVE messages(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM messages WHERE n < 49)
      INSERT INTO chat_messages(sender_id, client_id, body, created_at)
      SELECT ?, 'later-' || n, 'Later', ? FROM messages RETURNING id
    `, [memberId, now + 21_000]));
    const normalIds = [first, ...later.map(row => row.id)];
    assert.deepEqual((await call(crew, { cookie: admin })).data.map(row => row.id), normalIds);
    assert.deepEqual((await call(crew, { cookie: admin, headers: attendanceHeaders })).data.map(row => row.id),
      [currentNotice.id, ...normalIds.slice(1)]);
    assert.deepEqual((await call(`${crew}?before=${currentNotice.id}`, { cookie: admin, headers: attendanceHeaders })).data
      .map(row => row.id), [first]);
    assert.deepEqual((await call(`${crew}?after=${first}`, { cookie: admin })).data.map(row => row.id), normalIds.slice(1));
    assert.deepEqual((await call(`${crew}?after=${first}`, { cookie: admin, headers: attendanceHeaders })).data
      .map(row => row.id), [currentNotice.id, ...normalIds.slice(1)]);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('Crew Chat attendance notices follow current Yes replies and profile visibility', async t => {
  const now = Date.parse('2026-10-31T18:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { call, admin, path } = await fixture(t, { pausePush: true });
  let { cookie } = await register(call, await invite(call, admin), 'chat-attendance');
  const updateProfile = (body: unknown) => call('/me', { method: 'PATCH', cookie, body });
  const profile = await updateProfile({ displayName: 'Dylan', setupStep: 0 });
  assert.equal(profile.status, 200);
  const memberId = profile.data.id;
  const created = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Coffee', startDate: '2026-11-01', endDate: '2026-11-02', durationMinutes: 60,
    start: '2026-11-01T19:00:00.000Z', acknowledgeAvailability: true,
  } });
  assert.equal(created.status, 201);
  const meetupId = created.data.id;
  const meetup = `/meetups/${meetupId}` as const;
  assert.equal((await call(`${meetup}/confirm`, { method: 'POST', cookie: admin, body: { proposalVersion: 1 } })).status, 204);
  const crew = '/chat/crew/messages' as const;
  const history = async (client = call) => (await client(crew, { cookie: admin, headers: attendanceHeaders })).data
    .filter(row => row.kind === 'meetup-attendance');
  const rsvp = async (answer: string | null, proposalVersion = 1) => {
    assert.equal((await call(`${meetup}/rsvp`, { method: 'POST', cookie, body: { answer, proposalVersion } })).status, 204);
  };
  const observer = chatSocket(t, call, admin, { Origin: call.origin });
  const ready = socketOnce(observer, 'connect', { signal: AbortSignal.timeout(3000) });
  observer.connect();
  await ready;
  const publishAfter = async (offset: number) => {
    const published = socketOnce(observer, 'chat:changed', { signal: AbortSignal.timeout(3500) })
      .then(() => true, () => false);
    t.mock.timers.setTime(now + offset);
    assert.equal(await published, true, 'The eligible Yes RSVP should publish a Crew Chat notice');
  };
  const expectRefresh = async (change: () => Promise<unknown>) => {
    const event = socketOnce(observer, 'chat:attendance-changed', { signal: AbortSignal.timeout(3000) });
    await change();
    assert.deepEqual(await event, []);
  };

  await rsvp('yes');
  assert.equal((await call(meetup, { cookie })).data.rsvp, 'yes');
  t.mock.timers.setTime(now + 9_999);
  assert.deepEqual(await history(), []);
  await rsvp('maybe');
  t.mock.timers.setTime(now + 10_000);
  const [baseline] = await Promise.all([call('/chat/conversations', { cookie: admin }), rsvp('yes'), rsvp('yes')]);
  assert.deepEqual(await history(), []);
  t.mock.timers.setTime(now + 19_999);
  await rsvp('yes');
  assert.deepEqual(await history(), []);
  await publishAfter(20_000);
  await rsvp('yes');
  const [notice] = await history();
  assert.ok(notice);
  const { id, createdAt } = notice;
  const common = { kind: 'meetup-attendance', id, createdAt, meetupId, meetupTitle: 'Coffee' };
  assert.deepEqual(await history(), [{ ...common, displayName: 'Dylan', memberId }]);
  assert.deepEqual((await call('/chat/conversations', { cookie: admin })).data.crew, baseline.data.crew);
  assert.deepEqual((await call(`${crew}?from=${id}`, { cookie: admin, headers: attendanceHeaders })).data, await history());
  assert.deepEqual((await call('/chat/announcements/messages', { cookie: admin, headers: attendanceHeaders })).data, []);
  assert.deepEqual((await call(`/chat/dm/${memberId}/messages`, { cookie: admin, headers: attendanceHeaders })).data, []);
  assert.equal((await call('/chat/crew/read', { method: 'PUT', cookie: admin, body: { messageId: id } })).status, 404);
  assert.equal((await call(crew, { method: 'POST', cookie: admin, body: { body: 'Reply', clientId: 'attendance-reply', replyToId: id } })).status, 400);
  assert.equal((await call(`${crew}/${id}/reactions/${encodeURIComponent('👍')}`, { method: 'PUT', cookie: admin })).status, 404);
  await expectRefresh(async () => assert.equal((await updateProfile({ showMeetupAttendance: false })).status, 200));
  assert.deepEqual(await history(), [{ ...common, displayName: 'Crew member' }]);
  assert.equal((await call(`/me/blocks/${memberId}`, { method: 'PUT', cookie: admin, body: { ownerId: 1 } })).status, 204);
  assert.equal((await call('/chat/crew/mute', { method: 'PUT', cookie: admin, body: { ownerId: 1, muted: true } })).status, 204);
  assert.deepEqual(await history(), [{ ...common, displayName: 'Crew member' }]);
  await expectRefresh(async () => assert.equal((await updateProfile({ displayName: 'Dylan B', showMeetupAttendance: true })).status, 200));
  assert.deepEqual(await history(), [{ ...common, displayName: 'Dylan B', memberId }]);
  const organizerStream = await call('/meetups/events', { cookie: admin, signal: AbortSignal.timeout(5000) });
  assert.equal(organizerStream.status, 200);
  const organizerReader = organizerStream.data.pipeThrough(new TextDecoderStream()).getReader();
  try {
    await expectRefresh(() => rsvp('no'));
    const event = await organizerReader.read().then(result => result.value, () => undefined);
    assert.equal(event, `data: ${meetupId}\n\n`, 'Removing a published Yes should also notify the organizer');
    assert.equal((await call(meetup, { cookie: admin })).data.rsvpTally?.cantMakeIt, 1);
    assert.deepEqual(await history(), []);
  } finally {
    await organizerReader.cancel().catch(() => undefined);
  }

  await rsvp('yes');
  assert.deepEqual(await history(), []);
  await publishAfter(30_000);
  const [returned] = await history();
  assert.ok(returned.id > id);
  assert.equal((await call(meetup, {
    method: 'PATCH', cookie: admin, body: { meetingSpot: 'The patio', meetingAddress: '  10 Park Avenue  ' },
  })).status, 204);
  assert.deepEqual(await history(), [returned]);
  await expectRefresh(async () => assert.equal((await call(meetup, {
    method: 'PATCH', cookie: admin, body: { title: 'Coffee outside' },
  })).status, 204));
  assert.deepEqual(await history(), [{ ...returned, meetupTitle: 'Coffee outside' }]);
  for (const active of [false, true]) {
    await expectRefresh(async () => assert.equal((await call(`/admin/members/${memberId}`, {
      method: 'PATCH', cookie: admin, body: { active, reason: 'other' },
    })).status, 200));
    assert.deepEqual(await history(), active ? [{ ...returned, meetupTitle: 'Coffee outside' }] : []);
  }
  const login = await call('/auth/login', { method: 'POST', body: { username: 'chat-attendance', password: peerPassword } });
  assert.equal(login.status, 204);
  cookie = login.cookie;
  await expectRefresh(() => rsvp(null));
  assert.deepEqual(await history(), []);

  await rsvp('yes');
  await call.close();
  t.mock.timers.setTime(now + 40_000);
  const restarted = await start(t, path, undefined, undefined, true);
  try {
    const [recovered] = await history(restarted);
    assert.ok(recovered.id > returned.id);
    assert.deepEqual(await history(restarted), [{ ...recovered, memberId, meetupTitle: 'Coffee outside' }]);
    assert.equal((await restarted('/me', { method: 'DELETE', cookie, body: { currentPassword: peerPassword } })).status, 204);
    assert.deepEqual(await history(restarted), []);
  } finally {
    await restarted.close();
  }
});

function socketOnce(socket: Socket, event: string, options: { signal: AbortSignal }): Promise<unknown[]> {
  // Socket.IO exposes the listener methods used by node:events.once.
  return once(socket as Socket & NodeJS.EventEmitter, event, options);
}

function chatSocket(t: TestContext, call: Call, cookie: Session, headers = {}, transport = 'websocket', auth?: Record<string, unknown>) {
  const socket = io(call.origin, {
    path: chatPath,
    transports: [transport],
    auth,
    extraHeaders: { Cookie: cookie ?? '', ...headers },
    reconnection: false,
    autoConnect: false,
  });
  t.after(() => socket.disconnect());
  return socket;
}

test('configured Android origin receives credentialed HTTP, SSE, photo and chat access only with a valid session', async t => {
  const native = 'https://android.virtue-crew.com';
  const previous = process.env.NATIVE_APP_ORIGIN;
  const previousTrust = process.env.TRUST_PROXY;
  process.env.NATIVE_APP_ORIGIN = native;
  process.env.TRUST_PROXY = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.NATIVE_APP_ORIGIN;
    else process.env.NATIVE_APP_ORIGIN = previous;
    if (previousTrust === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = previousTrust;
  });
  const { call, path } = await fixture(t);
  const headers = { Origin: native, 'Sec-Fetch-Site': 'same-site', 'X-Forwarded-Proto': 'https' };
  const preflight = { ...headers, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-activity-member-id' };
  const checkCors = (response: { headers: Headers }) => {
    assert.equal(response.headers.get('access-control-allow-origin'), native);
    assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
    assert.match(response.headers.get('vary') ?? '', /\bOrigin\b/i);
  };
  const options = await call('/auth/login', { method: 'OPTIONS', headers: preflight });
  assert.equal(options.status, 204);
  checkCors(options);
  assert.match(options.headers.get('access-control-allow-methods') ?? '', /\bPOST\b/);
  assert.match(options.headers.get('access-control-allow-headers') ?? '', /\bx-activity-member-id\b/i);
  const login = await call('/auth/login', { method: 'POST', headers, body: adminCredentials });
  assert.equal(login.status, 204);
  checkCors(login);
  const flags = login.headers.get('set-cookie') ?? '';
  assert.match(flags, /HttpOnly; Secure; SameSite=Lax/i);
  assert.doesNotMatch(flags, /\bDomain=/i);
  const cookie = required(login.cookie);
  for (const invalid of [undefined, 'virtue_session=invalid']) {
    const denied = await call('/me', { headers, cookie: invalid });
    assert.equal(denied.status, 401);
    checkCors(denied);
  }
  assert.equal((await call('/me', { headers, cookie })).status, 200);
  const events = await call('/meetups/events', { headers, cookie });
  assert.equal(events.status, 200);
  checkCors(events);
  await events.data.cancel();
  const photo = (await sharp({ create: { width: 80, height: 80, channels: 3, background: 'red' } }).jpeg().toBuffer()).toString('base64');
  const posted = await call('/chat/crew/messages', { method: 'POST', headers, cookie, body: { photo, clientId: 'native-photo' } });
  assert.equal(posted.status, 201);
  const photoPath = required(posted.data.photoUrl).slice('/api'.length);
  const image = await call(photoPath, { headers, cookie });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('cross-origin-resource-policy'), 'same-origin');
  checkCors(image);
  assert.equal((await call(photoPath, { headers })).status, 401);
  const meetup = await call('/meetups', { method: 'POST', headers, cookie, body: {
    title: 'Native photo meetup', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60,
  } });
  assert.equal(meetup.status, 201);
  await setPhotoFixtureStart(path, meetup.data.id);
  const meetupPath = `/meetups/${meetup.data.id}` as const;
  assert.equal((await call(meetupPath, { method: 'PATCH', headers, cookie, body: { photosOpen: true } })).status, 204);
  const meetupPhoto = await call(`${meetupPath}/photos`, {
    method: 'POST', headers, cookie, body: { photo, consent: true, clientId: 'native-meetup-photo' },
  });
  assert.equal(meetupPhoto.status, 201);
  const meetupImagePath = `${meetupPath}/photos/${(meetupPhoto.data as { id: number }).id}/image`;
  const nativeImage = await call(meetupImagePath, { headers, cookie });
  assert.equal(nativeImage.status, 200);
  assert.equal(nativeImage.headers.get('cache-control'), 'no-store');
  assert.equal(nativeImage.headers.get('cross-origin-resource-policy'), 'same-origin');
  checkCors(nativeImage);
  assert.equal((await call(meetupImagePath, { headers })).status, 401);
  assert.equal((await call(`${meetupPath}/photos`, {
    method: 'POST', headers: { ...headers, Origin: 'https://external.example' }, cookie, body: { photo, consent: true, clientId: 'foreign' },
  })).status, 403);
  for (const transport of ['websocket', 'polling']) {
    const socket = chatSocket(t, call, cookie, headers, transport);
    const connected = socketOnce(socket, 'connect', { signal: AbortSignal.timeout(3000) });
    socket.connect();
    await connected;
    socket.disconnect();
  }
  const engine = await fetch(`${call.origin}${chatPath}/?EIO=4&transport=polling`, { headers: { ...headers, Cookie: cookie } });
  assert.equal(engine.status, 200);
  checkCors(engine);
  await engine.text();
  assert.equal((await call('/auth/logout', { method: 'POST', cookie, headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403);
  for (const origin of ['https://other.virtue-crew.com', 'https://external.example', 'null', '']) {
    const invalid = { ...headers, Origin: origin };
    assert.equal((await call('/auth/login', { method: 'OPTIONS', headers: { ...preflight, ...invalid } })).status, 403);
    const denied = await call('/auth/logout', { method: 'POST', cookie, headers: invalid });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
    const socket = chatSocket(t, call, cookie, invalid);
    const rejected = socketOnce(socket, 'connect_error', { signal: AbortSignal.timeout(3000) });
    socket.connect();
    await rejected;
  }
  const anonymous = chatSocket(t, call, undefined, headers);
  const rejected = socketOnce(anonymous, 'connect_error', { signal: AbortSignal.timeout(3000) });
  anonymous.connect();
  await rejected;
  assert.equal((await call('/auth/logout', { method: 'POST', cookie, headers })).status, 204);
  assert.equal((await call('/me', { headers, cookie })).status, 401);
});

test('joining adds one live crew chat notice using the member’s public name', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const crew = '/chat/crew/messages';
  const history = async <P extends ChatPath | `${ChatPath}?${string}` | '/chat/threads' = typeof crew,>(target?: P) => (await call(target ?? crew as P, { cookie: admin })).data;
  const jobs = await pushOutbox(path, [admin], ['crew', 'direct']);
  const token = await invite(call, admin);
  assert.deepEqual(await history(), []);

  const [joined, retry] = await Promise.all([
    register(call, token, 'private-login'),
    register(call, token, 'private-login'),
  ]).then(results => results.sort((a, b) => a.status - b.status));
  assert.equal(joined.status, 204);
  assert.equal(retry.status, 404);
  const update = (cookie: Session, body: unknown) => call('/me', { method: 'PATCH', cookie, body });
  assert.equal((await update(joined.cookie, { setupStep: 0 })).status, 400);
  assert.equal((await update(joined.cookie, { setupStep: 2 })).status, 200);
  const credentials = { username: 'another-private-login', password: peerPassword };
  assert.equal((await call('/admin/members', {
    method: 'POST', cookie: admin, body: { ...credentials, displayName: 'Sam' },
  })).status, 201);
  const { cookie: added } = await call('/auth/login', { method: 'POST', body: credentials });
  assert.equal((await update(admin, { setupStep: 0 })).status, 200);
  assert.deepEqual(await history(), []);

  const socket = chatSocket(t, call, admin, { Origin: call.origin });
  const ready = socketOnce(socket, 'connect', { signal: AbortSignal.timeout(3000) });
  socket.connect();
  await ready;
  let changes = 0;
  socket.on('chat:changed', () => changes++);
  const [, firstNotice] = await Promise.all([
    socketOnce(socket, 'chat:changed', { signal: AbortSignal.timeout(3000) }),
    (async () => {
      const saves = await Promise.all([
        update(joined.cookie, { displayName: 'Avery' }), update(joined.cookie, { displayName: 'Avery' }),
      ]);
      for (const save of saves) {
        assert.equal(save.status, 200);
        assert.equal(save.data.setupRequired, true);
      }
      const notices = await history(crew);
      assert.deepEqual(notices, [{
        id: notices[0]?.id, kind: 'member-joined', displayName: 'Avery', createdAt: notices[0]?.createdAt,
      }]);
      return notices[0];
    })(),
  ]);
  assert.equal(changes, 1);
  const [, renamed] = await Promise.all([
    socketOnce(socket, 'chat:changed', { signal: AbortSignal.timeout(3000) }),
    update(joined.cookie, { displayName: 'Avery B' }),
  ]);
  assert.equal(renamed.status, 200);
  assert.equal(changes, 2);
  assert.deepEqual((await Promise.all([
    update(joined.cookie, { setupStep: 0 }), update(joined.cookie, { setupStep: 0 }),
  ])).map(response => response.status), [200, 200]);
  const inviteNotice = { ...firstNotice, displayName: 'Avery B' };
  assert.deepEqual(await history(), [inviteNotice]);
  const changed = socketOnce(socket, 'chat:changed', { signal: AbortSignal.timeout(3000) });
  assert.equal((await update(added, { setupStep: 0 })).status, 200);
  await changed;
  assert.equal(changes, 3);
  const [adminNotice] = await history(`${crew}?after=${inviteNotice.id}`);
  assert.deepEqual(await history(), [inviteNotice, {
    id: adminNotice?.id, kind: 'member-joined', displayName: 'Sam', createdAt: adminNotice?.createdAt,
  }]);
  assert.ok(adminNotice.id > inviteNotice.id);
  const noticePath = `${crew}/${inviteNotice.id}`;
  for (const cookie of [joined.cookie, admin]) {
    assert.equal((await call(noticePath, { method: 'DELETE', cookie })).status, 404);
    assert.equal((await call(noticePath, { method: 'PATCH', cookie, body: { body: 'Edited notice' } })).status, 404);
    assert.equal((await call(`${noticePath}/reactions/${encodeURIComponent('👍')}`, { method: 'PUT', cookie })).status, 404);
  }

  assert.equal((await update(added, { setupStep: 1 })).status, 200);
  assert.equal((await update(added, { setupStep: 0 })).status, 200);
  assert.deepEqual(await history(`${crew}?before=${adminNotice.id}`), [inviteNotice]);
  assert.deepEqual(await history(`${crew}?from=${inviteNotice.id}`), [inviteNotice, adminNotice]);
  assert.deepEqual(await history('/chat/dm/2/messages'), []);
  assert.deepEqual(await history('/chat/threads'), []);
  assert.deepEqual(await jobs(), []);
});

test('chat photos are private and allow photo-only messages', async t => {
  const { call, admin, path: databasePath } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'photo-chat-peer');
  const { cookie: outsider } = await register(call, await invite(call, admin), 'photo-chat-outsider');
  const photo = (await sharp({ create: { width: 80, height: 120, channels: 3, background: 'red' } }).jpeg().toBuffer()).toString('base64');
  const transparent = (await sharp({ create: { width: 2, height: 2, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } } })
    .webp().toBuffer()).toString('base64');
  const transparentSent = await call('/chat/dm/2/messages', { method: 'POST', cookie: admin, body: { photo: transparent, clientId: 'transparent' } });
  assert.equal(transparentSent.status, 201);
  const transparentResponse = await call(`/chat/photos/${transparentSent.data.id}`, { cookie: admin });
  assert.equal(transparentResponse.headers.get('content-type')?.split(';')[0], 'image/webp');
  assert.equal((await sharp(imageBytes(transparentResponse.data)).ensureAlpha().raw().toBuffer())[3], 0);
  const sent = await call('/chat/dm/2/messages', { method: 'POST', cookie: admin, body: { photo, clientId: 'photo' } });
  assert.equal(sent.status, 201);
  assert.equal(sent.data.photoUrl, `/api/chat/photos/${sent.data.id}`);
  const retry = await call('/chat/dm/2/messages', { method: 'POST', cookie: admin, body: { body: '', photo, clientId: 'photo' } });
  assert.deepEqual(retry.data, sent.data);
  assert.equal((await call('/chat/dm/2/messages', { method: 'POST', cookie: admin, body: { body: 'changed', photo, clientId: 'photo' } })).status, 409);
  assert.deepEqual((await call('/chat/dm/1/messages', { cookie: peer })).data, [transparentSent.data, sent.data]);
  const path = `/chat/photos/${sent.data.id}`;
  const jpegResponse = await call(path, { cookie: admin });
  assert.equal(jpegResponse.status, 200);
  assert.equal(jpegResponse.headers.get('content-type')?.split(';')[0], 'image/jpeg');
  assert.equal((await call(path, { cookie: peer })).status, 200);
  assert.equal((await call(path, { cookie: outsider })).status, 404);
  assert.equal((await call(path)).status, 401);
  await t.test('photo survives restart', async sub => {
    const reopened = await start(sub, databasePath);
    assert.equal((await reopened(path, { cookie: peer })).status, 200);
  });
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await call(path, { cookie: admin })).status, 404);
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: true } })).status, 200);
  for (const bad of ['bad', Buffer.from('not an image').toString('base64'), Buffer.alloc(50000).toString('base64')]) {
    assert.equal((await call('/chat/dm/2/messages', { method: 'POST', cookie: admin, body: { body: '', photo: bad, clientId: 'bad' } })).status, 400);
  }
  assert.equal((await call(`/chat/dm/2/messages/${sent.data.id}`, { method: 'DELETE', cookie: admin })).status, 200);
  assert.equal((await call(path, { cookie: admin })).status, 404);
});

test('private message links resolve only for signed-in participants of a live DM', async t => {
  const { call, admin } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'link-peer');
  const { cookie: outsider } = await register(call, await invite(call, admin), 'link-outsider');
  const dm = '/chat/dm/2/messages';
  const sent = await call(dm, { method: 'POST', cookie: admin, body: { clientId: 'private-link', body: 'Private message' } });
  assert.equal(sent.status, 201);
  const link = `/chat/dm/message-links/${sent.data.id}`;
  assert.equal((await call(link, { cookie: null })).status, 401);
  assert.equal((await call(link, { cookie: outsider })).status, 404);
  assert.deepEqual((await call(link, { cookie: peer })).data, { peerId: 1 });
  assert.deepEqual((await call(link, { cookie: admin })).data, { peerId: 2 });
  assert.equal((await call(`${dm}/${sent.data.id}`, { method: 'DELETE', cookie: admin })).status, 200);
  assert.equal((await call(link, { cookie: peer })).status, 404);
});

test('quoted replies follow their original and stay inside its conversation', async t => {
  const { call, admin, path } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'reply-peer');
  const { cookie: outsider } = await register(call, await invite(call, admin), 'reply-outsider');
  const crew = '/chat/crew/messages';
  const dm = '/chat/dm/2/messages';
  const peerDm = '/chat/dm/1/messages';
  const body = { body: 'My reply', clientId: 'reply' };
  const send = (url: ChatPath, cookie: Session, input: object) => call(url, { method: 'POST', cookie, body: input });
  const quote = (message: object) => 'replyTo' in message ? message.replyTo : undefined;
  const photo = (await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).jpeg().toBuffer()).toString('base64');
  const original = await send(dm, admin, { body: 'Private original', photo, clientId: 'original' });
  assert.equal(original.status, 201);
  const input = { ...body, replyToId: original.data.id };
  const sent = await send(peerDm, peer, input);
  assert.equal(sent.status, 201);
  const expected = {
    id: original.data.id, displayName: 'crew-admin', excerpt: 'Private original',
    photoUrl: original.data.photoUrl, editedAt: null, deleted: false,
  };
  assert.deepEqual(quote(sent.data), expected);
  assert.deepEqual((await send(peerDm, peer, input)).data, sent.data);
  assert.equal((await send(peerDm, peer, body)).status, 409);
  assert.equal((await send(peerDm, peer, { ...input, replyToId: sent.data.id })).status, 409);
  assert.equal((await send(crew, admin, input)).status, 400);
  assert.equal((await send(peerDm, outsider, input)).status, 400);
  assert.equal((await send(peerDm, peer, { ...input, clientId: 'invalid', replyToId: null })).status, 400);
  assert.deepEqual((await call(peerDm, { cookie: outsider })).data, []);
  assert.equal((await call(`/chat/photos/${original.data.id}`, { cookie: outsider })).status, 404);
  assert.equal((await call('/me', { method: 'PATCH', cookie: outsider, body: { displayName: 'Crew member' } })).status, 200);
  assert.equal((await call('/me', { method: 'PATCH', cookie: outsider, body: { setupStep: 0 } })).status, 200);
  const join = required((await call(crew, { cookie: admin })).data.find(row => 'kind' in row && row.kind === 'member-joined'));
  assert.equal((await send(crew, admin, { ...input, replyToId: join.id })).status, 400);

  const nested = await send(peerDm, peer, { ...input, clientId: 'reply-to-reply', replyToId: sent.data.id });
  assert.equal(nested.status, 201);
  assert.deepEqual(quote(nested.data), {
    id: sent.data.id, displayName: 'Crew member', excerpt: body.body, editedAt: null, deleted: false,
  });
  const originalPath = `${dm}/${original.data.id}` as const;
  const edited = await call(originalPath, { method: 'PATCH', cookie: admin, body: { body: 'Edited original' } });
  assert.equal(edited.status, 200);
  const history = await call(`${peerDm}?after=${original.data.id}`, { cookie: peer });
  assert.deepEqual(quote(history.data[0]), { ...expected, excerpt: 'Edited original', editedAt: edited.data.editedAt });
  const deleted = await call(originalPath, { method: 'DELETE', cookie: admin });
  assert.equal(deleted.status, 200);
  const tombstone = { id: original.data.id, deleted: true };
  assert.deepEqual(quote((await send(peerDm, peer, input)).data), tombstone);
  assert.equal((await send(peerDm, peer, { ...input, clientId: 'deleted' })).status, 400);
  assert.equal((await call(`/chat/photos/${original.data.id}`, { cookie: peer })).status, 404);
  await t.test('reply persists with its updated quote after reopening', async sub => {
    const reopened = await start(sub, path);
    assert.deepEqual(quote((await reopened(`${peerDm}?after=${original.data.id}`, { cookie: peer })).data[0]), tombstone);
  });
  const deletedReply = await call(`${peerDm}/${sent.data.id}`, { method: 'DELETE', cookie: peer });
  assert.equal(deletedReply.status, 200);
  assert.equal(quote(deletedReply.data), undefined);

  const crewOriginal = await send(crew, outsider, { body: '😃'.repeat(161), clientId: 'crew-original' });
  assert.equal(crewOriginal.status, 201);
  const crewInput = { ...body, replyToId: crewOriginal.data.id };
  const crewReply = await send(crew, admin, crewInput);
  assert.equal(crewReply.status, 201);
  assert.deepEqual(quote(crewReply.data), {
    id: crewOriginal.data.id, deleted: false, displayName: 'Crew member', editedAt: null, excerpt: `${'😃'.repeat(160)}…`,
  });
  const erased = await call('/me', { method: 'DELETE', cookie: outsider, body: { currentPassword: peerPassword } });
  assert.equal(erased.status, 204);
  const crewHistory = await call(`${crew}?from=${crewOriginal.data.id}`, { cookie: peer });
  assert.equal(crewHistory.data.length, 1);
  assert.deepEqual(quote(crewHistory.data[0]), { id: crewOriginal.data.id, deleted: true });
  assert.equal((await send(crew, admin, crewInput)).data.id, crewReply.data.id);
});

test('chat persists, retries safely, pages in order, and keeps DMs private', async t => {
  const { call, admin, path } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'peer');
  const { cookie: outsider } = await register(call, await invite(call, admin), 'outsider');
  const crew = '/chat/crew/messages';
  const dm = (memberId: number) => `/chat/dm/${memberId}/messages` as const;
  const send = (target: ChatPath, cookie: Session, body: string, clientId: string) => call(target, { method: 'POST', cookie, body: { body, clientId } });

  assert.equal((await call(crew)).status, 401);
  assert.deepEqual((await call('/chat/threads', { cookie: peer })).data, []);
  assert.equal((await send(crew, admin, ' \n ', 'x')).status, 400);
  assert.equal((await send(crew, admin, 'x'.repeat(2001), 'x')).status, 400);
  assert.equal((await send(crew, admin, 'Hello', 'bad id')).status, 400);
  assert.equal((await call(`${crew}?before=1&after=1`, { cookie: admin })).status, 400);
  assert.equal((await call(`${crew}?after=-1`, { cookie: admin })).status, 400);
  assert.equal((await send(dm(1), admin, 'Self', 'self')).status, 404);
  assert.equal((await call(dm(99), { cookie: admin })).status, 404);

  const privateSend = await send(dm(2), admin, ' Private \n message ', 'private');
  assert.equal(privateSend.status, 201);
  assert.deepEqual(privateSend.data, {
    id: 1, senderId: 1, displayName: 'crew-admin', body: ' Private \n message ', createdAt: privateSend.data.createdAt,
    editedAt: null, deletedAt: null, deletedByName: null,
  });
  assert.equal(Number.isSafeInteger(privateSend.data.createdAt), true);
  assert.deepEqual((await send(dm(2), admin, ' Private \n message ', 'private')).data, privateSend.data);
  assert.equal((await send(dm(2), admin, 'Private \n message', 'private')).status, 409);
  assert.equal((await send(dm(2), admin, 'Changed content', 'private')).status, 409);
  assert.equal((await send(crew, admin, 'Private \n message', 'private')).status, 409);
  assert.deepEqual((await call(dm(1), { cookie: peer })).data, [privateSend.data]);
  assert.deepEqual((await call(dm(1), { cookie: outsider })).data, []);
  assert.deepEqual((await call(dm(2), { cookie: outsider })).data, []);
  assert.deepEqual((await call(crew, { cookie: outsider })).data, []);

  for (let index = 1; index <= 52; index++) {
    const response = await send(crew, peer, `Message ${index}`, `crew-${index}`);
    assert.equal(response.status, 201);
  }
  const latest = (await call(crew, { cookie: outsider })).data;
  assert.deepEqual(latest.map(message => message.id), Array.from({ length: 50 }, (_, index) => index + 4));
  assert.deepEqual((await call(`${crew}?before=4`, { cookie: admin })).data.map(messageBody), ['Message 1', 'Message 2']);
  assert.deepEqual((await call(`${crew}?after=3`, { cookie: admin })).data, latest);
  assert.deepEqual((await call(`${crew}?after=2`, { cookie: admin })).data.map(message => message.id),
    Array.from({ length: 50 }, (_, index) => index + 3));
  assert.deepEqual((await call(`${crew}?from=3`, { cookie: admin })).data.map(message => message.id),
    Array.from({ length: 50 }, (_, index) => index + 3));

  assert.deepEqual((await call(`${crew}?after=0`, { cookie: admin })).data.map(message => message.id),
    Array.from({ length: 50 }, (_, index) => index + 2));
  assert.deepEqual((await call('/chat/threads', { cookie: peer })).data, [{ memberId: 1, displayName: 'crew-admin' }]);
  assert.deepEqual((await call('/chat/threads', { cookie: outsider })).data, []);
  assert.equal((await send(dm(1), outsider, 'Newer chat', 'newest')).status, 201);
  assert.deepEqual((await call('/chat/threads', { cookie: admin })).data, [
    { memberId: 3, displayName: 'Crew member' }, { memberId: 2, displayName: 'Crew member' },
  ]);

  await t.test('retains history through a server reopen', async sub => {
    const reopened = await start(sub, path);
    assert.deepEqual((await reopened(dm(1), { cookie: peer })).data, [privateSend.data]);
  });
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await call(dm(2), { cookie: admin })).status, 404);
  assert.equal((await send(dm(2), admin, 'Unavailable', 'unavailable')).status, 404);
  assert.equal((await call(crew, { cookie: peer })).status, 401);
  assert.deepEqual((await call('/chat/threads', { cookie: admin })).data, [{ memberId: 3, displayName: 'Crew member' }]);
});

test('chat resumes at the first unread message and saves a private monotonic read cursor', async t => {
  const { call, admin, path } = await fixture(t);
  const crew = '/chat/crew/messages';
  const read = '/chat/crew/read';
  const { cookie: peer } = await register(call, await invite(call, admin), 'unread-peer');
  const { cookie: outsider } = await register(call, await invite(call, admin), 'unread-outsider');
  const send = (target: ChatPath, cookie: Session, clientId: string) =>
    call(target, { method: 'POST', cookie, body: { body: clientId, clientId: clientId.replaceAll(' ', '-') } });
  const mark = (messageId: number) => call(read, { cookie: admin, method: 'PUT', body: { messageId } });
  const own = await send(crew, admin, 'My message');
  const first = await send(crew, peer, 'First unread');
  const second = await send(crew, peer, 'Second unread');
  const deleted = await send(crew, peer, 'Deleted message');
  assert.equal((await call(`${crew}/${deleted.data.id}`, { cookie: peer, method: 'DELETE' })).status, 200);
  const preview = `**${'Private preview '.repeat(12).trim()}**`;
  const direct = await call('/chat/dm/1/messages', { method: 'POST', cookie: peer, body: { body: preview, clientId: 'private-preview' } });
  assert.equal(direct.status, 201);

  const conversations = await call('/chat/conversations', { cookie: admin });
  assert.equal(conversations.status, 200);
  assert.deepEqual(conversations.data, {
    crew: { unreadCount: 2, firstUnreadId: first.data.id, lastMessage: 'Second unread', lastMessageAt: second.data.createdAt },
    announcements: { unreadCount: 0, firstUnreadId: null, lastMessage: null, lastMessageAt: null },
    direct: [{ memberId: 2, displayName: 'Crew member', unreadCount: 1, firstUnreadId: direct.data.id,
      lastMessage: preview, lastMessageAt: direct.data.createdAt }],
    order: ['crew', 2, 'announcements'],
  });
  assert.deepEqual((await call(read, { cookie: admin })).data, { firstUnreadId: first.data.id, hasOlder: true });
  assert.equal((await mark(direct.data.id)).status, 404);
  assert.equal((await call('/chat/dm/1/read', { cookie: outsider, method: 'PUT', body: { messageId: direct.data.id } })).status, 404);
  assert.equal((await call(read, { cookie: admin, method: 'PUT', body: { messageId: second.data.id },
    headers: { 'X-Chat-Member-Id': '2' } })).status, 409);
  assert.equal((await mark(first.data.id)).status, 204);
  assert.equal((await mark(own.data.id)).status, 204);
  assert.deepEqual((await call(read, { cookie: admin })).data, { firstUnreadId: second.data.id, hasOlder: true });
  assert.deepEqual((await call(read, { cookie: outsider })).data, { firstUnreadId: own.data.id, hasOlder: false });
  const reply = await send('/chat/dm/2/messages', admin, 'Reply in private');
  assert.equal((await call('/chat/dm/2/read', { cookie: admin, method: 'PUT', body: { messageId: direct.data.id } })).status, 204);
  assert.equal((await call('/chat/dm/2/read', { cookie: admin })).data.firstUnreadId, null);
  assert.equal((await call('/chat/dm/1/read', { cookie: peer })).data.firstUnreadId, reply.data.id);
  assert.equal((await call('/chat/conversations', { cookie: outsider })).data.direct.length, 0);
  await t.test('keeps the cursor after a server reopen', async sub => {
    const reopened = await start(sub, path);
    assert.deepEqual((await reopened(read, { cookie: admin })).data, { firstUnreadId: second.data.id, hasOlder: true });
  });
});

test('announcements enforce operator posting and isolate history, replies and reads', async t => {
  const { call, admin, path } = await fixture(t, { operator: true });
  const peer = required((await register(call, await invite(call, admin), 'announcement-member')).cookie);
  const author = required((await register(call, await invite(call, admin), 'announcement-author')).cookie);
  const announcements = '/chat/announcements/messages';
  const crew = '/chat/crew/messages';
  const read = '/chat/announcements/read';
  const photo = (await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } }).jpeg().toBuffer()).toString('base64');
  const send = (cookie: Session, clientId: string, fields: object = { body: clientId }, target: ChatPath = announcements) =>
    call(target, { method: 'POST', cookie, body: { clientId, ...fields } });
  const mark = (route: typeof read | '/chat/crew/read', messageId: number) =>
    call(route, { cookie: peer, method: 'PUT', body: { messageId } });
  const changeRole = (isAdmin: boolean) => call('/admin/members/3', { cookie: admin, method: 'PATCH', body: { isAdmin } });
  const socket = chatSocket(t, call, peer, { Origin: call.origin });
  const ready = socketOnce(socket, 'connect', { signal: AbortSignal.timeout(3000) });
  socket.connect();
  await ready;

  for (const fields of [{ body: 'Unauthorized' }, { photo }, { meetupId: 1 }]) {
    assert.equal((await send(peer, 'forbidden', fields)).status, 403);
  }
  assert.equal((await call(announcements)).status, 401);
  const crewMessage = await send(admin, 'crew', undefined, crew);
  assert.equal((await changeRole(true)).status, 200);
  assert.equal((await send(author, 'admin-cannot-post')).status, 403);
  const notice = socketOnce(socket, 'chat:changed', { signal: AbortSignal.timeout(3000) });
  const posted = await send(admin, 'announcement', { photo });
  assert.equal(posted.status, 201);
  assert.deepEqual(await notice, ['announcements']);
  assert.equal((await call(`/chat/photos/${posted.data.id}`, { cookie: peer })).status, 200);
  assert.equal((await call(`/chat/photos/${posted.data.id}`)).status, 401);
  assert.equal((await send(admin, 'announcement', { photo }, crew)).status, 409);
  assert.equal((await send(admin, 'wrong-reply', { body: 'No', replyToId: crewMessage.data.id })).status, 400);
  assert.equal((await send(admin, 'wrong-crew-reply', { body: 'No', replyToId: posted.data.id }, crew)).status, 400);
  assert.equal((await send(author, 'admin-cannot-reply', { body: 'No', replyToId: posted.data.id })).status, 403);
  const reply = await send(admin, 'reply', { body: 'Yes', replyToId: posted.data.id });
  assert.equal(reply.status, 201);
  assert.equal(reply.data.replyTo?.id, posted.data.id);
  assert.deepEqual((await call(`${announcements}?before=${reply.data.id}`, { cookie: peer })).data, [posted.data]);
  assert.deepEqual((await call(`${announcements}?after=${posted.data.id}`, { cookie: peer })).data, [reply.data]);
  assert.deepEqual((await call(crew, { cookie: peer })).data, [crewMessage.data]);
  assert.equal((await call(read, { cookie: peer })).data.firstUnreadId, posted.data.id);
  assert.equal((await mark(read, crewMessage.data.id)).status, 404);
  assert.equal((await mark('/chat/crew/read', posted.data.id)).status, 404);
  assert.equal((await mark(read, posted.data.id)).status, 204);
  assert.equal((await call(read, { cookie: peer })).data.firstUnreadId, reply.data.id);
  assert.equal((await call('/chat/crew/read', { cookie: peer })).data.firstUnreadId, crewMessage.data.id);
  assert.equal((await mark(read, reply.data.id)).status, 204);
  assert.equal((await mark(read, posted.data.id)).status, 204);
  assert.equal((await call(read, { cookie: peer })).data.firstUnreadId, null);

  const reaction = (method: 'PUT' | 'DELETE', target: ChatPath = announcements) =>
    call(`${target}/${posted.data.id}/reactions/${encodeURIComponent('👍')}`, { cookie: peer, method });
  const update = socketOnce(socket, 'chat:updated', { signal: AbortSignal.timeout(3000) });
  assert.equal((await reaction('PUT', crew)).status, 404);
  const reacted = await reaction('PUT');
  assert.equal(reacted.status, 200);
  assert.deepEqual(reacted.data.reactions?.[0].members.map(member => member.memberId), [2]);
  assert.deepEqual(await update, [{ memberIds: null, announcement: true, message: reacted.data }]);
  assert.equal((await reaction('DELETE')).data.reactions, undefined);
  assert.equal((await call(`${crew}/${posted.data.id}/report`, { cookie: peer, method: 'POST' })).status, 404);
  const report = await call(`${announcements}/${posted.data.id}/report`, { cookie: peer, method: 'POST' });
  assert.equal(report.status, 201);
  assert.equal((await call(`${announcements}/${posted.data.id}`, { cookie: peer, method: 'DELETE' })).status, 403);
  assert.equal((await call(`${announcements}/${reply.data.id}`, {
    cookie: admin, method: 'PATCH', body: { body: 'Operator edit' },
  })).status, 200);
  assert.equal((await call(`${announcements}/${reply.data.id}`, { cookie: author, method: 'DELETE' })).status, 200);
  const db = await openDatabase(path);
  try {
    // A legacy announcement can still be owned by a crew admin.
    await db.run(tx => tx.query('UPDATE chat_messages SET sender_id = 3 WHERE id = ?', [posted.data.id]));
  } finally {
    await db.onApplicationShutdown();
  }
  assert.equal((await call(`${announcements}/${posted.data.id}`, {
    cookie: author, method: 'PATCH', body: { body: 'Legacy edit' },
  })).status, 403);
  assert.equal((await call(`${announcements}/${posted.data.id}`, { cookie: author, method: 'DELETE' })).status, 200);
  assert.equal((await call(`/chat/photos/${posted.data.id}`, { cookie: peer })).status, 404);
});

test('announcements sort by message activity among DMs and retain separate push eligibility', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true, operator: true });
  const peer = required((await register(call, await invite(call, admin), 'announcement-viewer')).cookie);
  const other = required((await register(call, await invite(call, admin), 'announcement-other')).cookie);
  const jobs = await pushOutbox(path, [admin, peer], ['announcements', 'mention', 'reaction']);
  await pushOutbox(path, [other], ['crew']);
  const overview = async (cookie: Session = admin) => (await call('/chat/conversations', { cookie })).data;
  const announce = '/chat/announcements/messages';
  const crewMute = '/chat/crew/mute';
  const announceMute = '/chat/announcements/mute';
  const send = (route: ChatPath, clientId: string, body = clientId) => call(route, {
    method: 'POST', cookie: admin, body: { clientId, body },
  });
  const mute = (route: typeof crewMute | typeof announceMute, cookie: Session, muted = true) =>
    call(route, { method: 'PUT', cookie, body: { muted, ownerId: cookie === admin ? 1 : 2 } });
  const react = (id: number) => call(`${announce}/${id}/reactions/${encodeURIComponent('❤️')}`, { method: 'PUT', cookie: peer });
  const older = await send('/chat/dm/2/messages', 'older');
  assert.deepEqual((await overview()).order, ['crew', 2, 'announcements']);
  assert.equal((await mute(crewMute, peer)).status, 204);
  const first = await send(announce, 'first-announcement');
  assert.equal(first.status, 201);
  const newer = await send('/chat/dm/3/messages', 'newer');
  assert.deepEqual((await overview()).order, ['crew', 3, 'announcements', 2]);
  assert.deepEqual((await jobs()).map(job => [job.member_id, job.category, job.payload.url]), [[2, 'announcements', '/chat/announcements']]);
  assert.equal((await react(first.data.id)).status, 200);
  assert.equal((await jobs()).find(job => job.category === 'reaction')?.payload.url, '/chat/announcements');
  assert.equal((await overview(peer)).announcements.unreadCount, 1);
  assert.equal((await call('/chat/announcements/read', {
    cookie: peer, method: 'PUT', body: { messageId: first.data.id },
  })).status, 204);
  assert.equal((await overview(peer)).announcements.unreadCount, 0);
  assert.deepEqual((await overview()).order, ['crew', 3, 'announcements', 2]);
  assert.equal((await call(`/chat/dm/3/messages/${newer.data.id}`, { cookie: admin, method: 'DELETE' })).status, 200);
  assert.equal((await call(`/chat/dm/2/messages/${older.data.id}`, { cookie: admin, method: 'DELETE' })).status, 200);
  assert.deepEqual((await overview()).order, ['crew', 3, 'announcements', 2]);
  assert.equal((await mute(announceMute, admin)).status, 204);
  assert.equal((await mute(crewMute, peer, false)).status, 204);
  assert.deepEqual((await jobs()).map(job => [job.member_id, job.category]), [[2, 'announcements']]);
  const mentioned = await send(announce, 'mentioned', '@all');
  assert.equal(mentioned.status, 201);
  assert.deepEqual((await overview()).order, ['crew', 'announcements', 3, 2]);
  assert.equal((await react(mentioned.data.id)).status, 200);
  const crewMessage = await send('/chat/crew/messages', 'crew-mention', '@all');
  assert.equal(crewMessage.status, 201);
  assert.deepEqual((await jobs()).filter(job => job.member_id === 2).map(job => [job.category, job.payload.url]),
    [['announcements', '/chat/announcements'], ['mention', '/chat/announcements'], ['mention', '/chat']]);
  assert.equal((await mute(announceMute, peer)).status, 204);
  assert.equal((await send(announce, 'muted', '@all')).status, 201);
  assert.deepEqual((await jobs()).map(job => [job.member_id, job.category, job.payload.url]),
    [[2, 'mention', '/chat'], [3, 'crew', '/chat']]);
  assert.equal((await call(crewMute, { cookie: peer })).data.muted, false);
  assert.equal((await call(announceMute, { cookie: peer })).data.muted, true);
  assert.equal((await mute(announceMute, peer, false)).status, 204);
  assert.equal((await call(announceMute, { cookie: peer })).data.muted, false);
  assert.equal((await mute(announceMute, peer)).status, 204);
  const db = await openDatabase(path);
  try {
    await db.run(async tx => {
      assert.deepEqual(await tx.query('SELECT * FROM announcement_read_cursors'), [{ member_id: 2, last_read_id: first.data.id }]);
      assert.deepEqual(await tx.query('SELECT * FROM announcement_mutes ORDER BY member_id'), [{ member_id: 1 }, { member_id: 2 }]);
    });
    assert.equal((await call('/me', { method: 'DELETE', cookie: peer, body: { currentPassword: peerPassword } })).status, 204);
    await db.run(async tx => {
      assert.deepEqual(await tx.query('SELECT * FROM announcement_read_cursors'), []);
      assert.deepEqual(await tx.query('SELECT * FROM announcement_mutes'), [{ member_id: 1 }]);
    });
  } finally {
    await db.onApplicationShutdown();
  }
});

test('chat shares a meetup by reference and preserves attachment identity across retries', async t => {
  const { call, admin } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'meetup-share-peer');
  const { cookie: outsider } = await register(call, await invite(call, admin), 'meetup-share-outsider');
  const meetup = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Coffee', startDate: '2099-01-01', endDate: '2099-01-01', durationMinutes: 60, meetingAddress: '  10 Park Avenue  ',
    welcomeNote: 'Look for the turquoise umbrella.',
  } });
  assert.equal(meetup.status, 201);
  const target = '/chat/dm/2/messages';
  const share = (meetupId: unknown, clientId: string) => call(target, { method: 'POST', cookie: admin, body: { meetupId, clientId } });
  const sent = await share(meetup.data.id, 'share');
  assert.equal(sent.status, 201);
  assert.equal(sent.data.meetupId, meetup.data.id);
  assert.equal(sent.data.body, '');
  assert.doesNotMatch(JSON.stringify(sent.data), /turquoise umbrella|welcomeNote/);
  assert.deepEqual((await share(meetup.data.id, 'share')).data, sent.data);
  assert.equal((await share(meetup.data.id + 1, 'share')).status, 409);
  assert.equal((await share(meetup.data.id + 1, 'missing')).status, 400);
  assert.equal((await share('invalid', 'invalid')).status, 400);
  assert.deepEqual((await call('/chat/dm/1/messages', { cookie: peer })).data, [sent.data]);
  const shared = required((await call('/meetups', { cookie: peer })).data.find(row => row.id === sent.data.meetupId));
  assert.equal(shared.meetingSpot, null);
  assert.equal(shared.meetingAddress, '10 Park Avenue');
  assert.deepEqual((await call('/chat/dm/1/messages', { cookie: outsider })).data, []);
  const reply = await call('/chat/dm/1/messages', { method: 'POST', cookie: peer, body: {
    body: 'See you there', replyToId: sent.data.id, clientId: 'meetup-reply',
  } });
  assert.equal(reply.status, 201);
  assert.deepEqual(reply.data.replyTo, {
    id: sent.data.id, displayName: 'crew-admin', excerpt: 'Shared a meetup', deleted: false, editedAt: null,
  });
  assert.equal((await call(`/meetups/${meetup.data.id}`, { method: 'DELETE', cookie: admin })).status, 204);
  assert.deepEqual((await share(meetup.data.id, 'share')).data, sent.data);
  const removed = await call(`${target}/${sent.data.id}`, { method: 'DELETE', cookie: admin });
  assert.equal(removed.status, 200);
  assert.ok(!('meetupId' in removed.data));
  assert.deepEqual((await share(meetup.data.id, 'share')).data, removed.data);
  assert.deepEqual((await call(target, { cookie: admin })).data, [removed.data, {
    ...reply.data, replyTo: { id: sent.data.id, deleted: true },
  }]);
});

test('deleting a reply or a poll keeps its group break without exposing what was deleted', async t => {
  const { call, admin } = await fixture(t);
  const path = '/chat/crew/messages';
  const post = (body: object) => call(path, { method: 'POST', cookie: admin, body });
  const plain = await post({ body: 'Plain words', clientId: 'plain' });
  const reply = await post({ body: 'A private answer', replyToId: plain.data.id, clientId: 'reply' });
  const poll = await post({ body: 'A secret question?', pollOptions: ['Yes', 'No'], clientId: 'poll' });
  assert.ok(!('startsGroup' in reply.data) && !('startsGroup' in poll.data));

  for (const { data } of [plain, reply, poll]) {
    const removed = await call(`${path}/${data.id}`, { method: 'DELETE', cookie: admin });
    assert.equal(removed.status, 200);
    assert.equal(removed.data.startsGroup, data.id === plain.data.id ? undefined : true);
  }
  const history = (await call(path, { cookie: admin })).data;
  const rows = history.filter(row => [plain, reply, poll].some(sent => sent.data.id === row.id)) as (typeof reply.data)[];
  assert.deepEqual(rows.map(row => [row.startsGroup, row.body, row.replyTo, row.poll]),
    [[undefined, '', undefined, undefined], [true, '', undefined, undefined], [true, '', undefined, undefined]]);
  assert.doesNotMatch(JSON.stringify(history), /Plain words|A private answer|A secret question|original_body_hash|isPoll/);
});

test('chat shares meetup photos by reference and retains report evidence after source removal', async t => {
  const { call, admin, path } = await fixture(t, { operator: true });
  const { cookie: peer } = await register(call, await invite(call, admin), 'shared-photo-peer');
  const { cookie: outsider } = await register(call, await invite(call, admin), 'shared-photo-outsider');
  const meetup = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Trail album', startDate: '2099-01-01', endDate: '2099-01-01', durationMinutes: 60,
    welcomeNote: 'Private welcome details',
  } });
  assert.equal(meetup.status, 201);
  const meetupId = meetup.data.id;
  await setPhotoFixtureStart(path, meetup.data.id);
  const meetupPath: MeetupPath = `/meetups/${meetupId}`;
  const photo = (await sharp({ create: { width: 80, height: 40, channels: 3, background: 'green' } }).png().toBuffer()).toString('base64');
  assert.equal((await call(meetupPath, { method: 'PATCH', cookie: admin, body: { photosOpen: true } })).status, 204);
  const upload = async (clientId: string, cookie: Session) => {
    const saved = await call(meetupPath + '/photos', { method: 'POST', cookie, body: { photo, consent: true, clientId } });
    assert.equal(saved.status, 201);
    return (saved.data as { id: number }).id;
  };
  const photoId = await upload('shared-source', admin);
  const photoPath = '/meetups/' + meetupId + '/photos/' + photoId;
  const photoUrl = '/api' + photoPath + '/image';
  const crew = '/chat/crew/messages';
  const dm = '/chat/dm/2/messages';
  const payload = { clientId: 'share-photo', meetupPhotoId: photoId };
  const sent = await call(crew, { method: 'POST', cookie: admin, body: payload });
  assert.equal(sent.status, 201);
  const card = { photoId, meetupId, title: 'Trail album', photoUrl };
  assert.deepEqual((sent.data as { meetupPhoto?: unknown }).meetupPhoto, card);
  assert.doesNotMatch(JSON.stringify(sent.data), /Private welcome details|welcomeNote/);
  assert.equal(sent.data.body, '');
  assert.equal(sent.data.meetupId, undefined);
  assert.equal(sent.data.photoUrl, undefined);
  assert.deepEqual((await call(crew, { method: 'POST', cookie: admin, body: payload })).data, sent.data);
  assert.equal((await call(crew, { method: 'POST', cookie: admin, body: { ...payload, meetupPhotoId: photoId + 1 } })).status, 409);
  assert.equal((await call(dm, { method: 'POST', cookie: admin, body: payload })).status, 409);
  for (const extra of [{ meetupId }, { quickInviteId: 1 }, { photo }, { body: 'Poll', pollOptions: ['Yes', 'No'] }]) {
    assert.equal((await call(crew, { method: 'POST', cookie: admin, body: { ...payload, ...extra, clientId: 'invalid' } })).status, 400);
  }
  assert.equal((await call(crew, { method: 'POST', body: payload })).status, 401);
  assert.equal((await call(crew, { method: 'POST', cookie: peer, headers: { 'X-Chat-Member-Id': '1' }, body: payload })).status, 409);
  assert.equal((await call('/chat/announcements/messages', { method: 'POST', cookie: peer, body: payload })).status, 403);
  const announcement = await call('/chat/announcements/messages', { method: 'POST', cookie: admin, body: { ...payload, clientId: 'announcement-photo' } });
  assert.equal(announcement.status, 201);
  const home = await call('/home', { cookie: peer });
  assert.match(JSON.stringify(home.data), /Shared a meetup photo/);
  assert.doesNotMatch(JSON.stringify(home.data), /\/photos\/|Private welcome details/);

  const direct = await call(dm, { method: 'POST', cookie: admin, body: { ...payload, clientId: 'share-private-photo' } });
  assert.equal(direct.status, 201);
  assert.deepEqual((await call('/chat/dm/1/messages', { cookie: peer })).data, [direct.data]);
  assert.deepEqual((await call('/chat/dm/1/messages', { cookie: outsider })).data, []);
  assert.equal((await call('/chat/dm/1/messages/' + direct.data.id + '/report', { method: 'POST', cookie: outsider, body: {} })).status, 404);
  assert.equal((await call('/chat/photos/' + direct.data.id, { cookie: peer })).status, 404);
  const raw = await openDatabase(path);
  try {
    assert.deepEqual(await raw.run(db => db.query('SELECT message_id FROM chat_photos')), []);
  } finally {
    await raw.onApplicationShutdown();
  }
  const image = await call(photoPath + '/image', { cookie: peer });
  assert.equal(image.status, 200);
  assert.equal((await call(photoPath + '/image')).status, 401);
  const report = await call('/chat/dm/1/messages/' + direct.data.id + '/report', {
    method: 'POST', cookie: peer, body: { reason: 'Shared without permission' },
  });
  assert.equal(report.status, 201);
  const reportId = (report.data as { id: number }).id;
  const reportDetails = async () => (await call(`/admin/reports/${reportId}`, { cookie: admin })).data as {
    sharedMeetupPhoto?: { photoId: number; meetupId: number | null };
  };
  assert.deepEqual((await reportDetails()).sharedMeetupPhoto, { photoId, meetupId });
  const reply = await call('/chat/dm/1/messages', { method: 'POST', cookie: peer, body: {
    body: 'Please remove this', clientId: 'photo-reply', replyToId: direct.data.id,
  } });
  assert.equal(reply.data.replyTo?.deleted, false);
  assert.equal(reply.data.replyTo && 'excerpt' in reply.data.replyTo && reply.data.replyTo.excerpt, 'Shared a meetup photo');
  assert.equal((await call(dm + '/' + direct.data.id, { method: 'PATCH', cookie: admin, body: { body: 'Trail' } })).status, 200);
  assert.equal((await call(dm + '/' + direct.data.id, { method: 'PATCH', cookie: admin, body: { body: '' } })).status, 200);
  await setPhotoFixtureStart(path, meetupId, Date.now() + day);
  assert.equal((await call(photoPath + '/image', { cookie: admin })).status, 404);
  assert.equal((await call('/admin/reports/' + reportId + '/photo', { cookie: admin })).status, 200);
  assert.equal((await call(photoPath, { method: 'DELETE', cookie: admin })).status, 204);
  const replay = await call(crew, { method: 'POST', cookie: admin, body: payload });
  assert.equal(replay.status, 201);
  assert.equal(replay.data.id, sent.data.id);
  assert.deepEqual((replay.data as { meetupPhoto?: unknown }).meetupPhoto, { ...card, photoUrl: null });
  assert.equal((await call(crew, { method: 'POST', cookie: admin, body: { ...payload, clientId: 'removed-source' } })).status, 400);
  assert.equal((await call(photoPath + '/image', { cookie: peer })).status, 404);
  const savedEvidence = await call('/admin/reports/' + reportId + '/photo', { cookie: admin });
  assert.equal(savedEvidence.status, 200);
  assert.deepEqual(savedEvidence.data, image.data);
  assert.deepEqual((await reportDetails()).sharedMeetupPhoto, { photoId, meetupId: null });
  assert.equal((await call('/admin/reports/' + reportId + '/photo', { cookie: peer })).status, 403);
  const deletedChat = await call(`${dm}/${direct.data.id}`, { method: 'DELETE', cookie: admin });
  assert.ok(!('meetupPhoto' in deletedChat.data));
  await setPhotoFixtureStart(path, meetupId);
  const secondPhoto = await upload('uploader-deletion', peer);
  const secondShare = await call(crew, { method: 'POST', cookie: admin, body: { clientId: 'second', meetupPhotoId: secondPhoto } });
  assert.equal(secondShare.status, 201);
  assert.equal((await call('/me', { method: 'DELETE', cookie: peer, body: { currentPassword: peerPassword } })).status, 204);
  const history = (await call(crew, { cookie: outsider })).data;
  assert.deepEqual((history.find(message => message.id === secondShare.data.id) as { meetupPhoto?: unknown })?.meetupPhoto,
    { ...card, photoId: secondPhoto, photoUrl: null });
  assert.equal((await call(meetupPath, { method: 'DELETE', cookie: admin })).status, 204);
  const afterMeetupDeletion = await call(crew, { method: 'POST', cookie: admin, body: payload });
  assert.deepEqual((afterMeetupDeletion.data as { meetupPhoto?: unknown }).meetupPhoto, { photoId, meetupId: null, title: null, photoUrl: null });
});

test('chat shares active quick invites by reference and preserves access and retry identity', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const { call, admin, path } = await fixture(t, { pausePush: true, operator: true });
  const host = (await register(call, await invite(call, admin), 'quick-share-host')).cookie;
  const peer = (await register(call, await invite(call, admin), 'quick-share-peer')).cookie;
  const outbox = await pushOutbox(path, [peer], ['direct']);
  const socket = chatSocket(t, call, peer, { Origin: call.origin }, 'websocket', { memberId: 3 });
  const receive = (event: string) => socketOnce(socket, event, { signal: AbortSignal.timeout(3000) });
  const connected = receive('connect');
  socket.connect();
  await connected;
  const createdNotice = receive('chat:quick-invites-changed');
  const startsAt = Date.now() + minute;
  const created = await call('/spontaneous', { method: 'POST', cookie: host, body: {
    clientId: 'invite', title: 'Quiet Coffee', location: 'Corner Cafe', startsAt,
  } });
  assert.equal(created.status, 201);
  assert.deepEqual(await createdNotice, []);
  const quickInviteId = created.data.id;
  const thread = '/chat/dm/3/messages';
  const share = (body: unknown, path: ChatPath = thread, cookie = admin) => call(path, { method: 'POST', cookie, body });
  const draft = { quickInviteId, clientId: 'share', body: 'See you there' };
  assert.equal((await call('/spontaneous', { cookie: peer, headers: { 'X-Chat-Member-Id': '1' } })).status, 409);
  assert.equal((await call(`/spontaneous/${quickInviteId}/interest`, {
    method: 'PUT', cookie: peer, headers: { 'X-Chat-Member-Id': '1' },
  })).status, 409);
  const [sent, retry] = await Promise.all([share(draft), share(draft)]);
  assert.equal(sent.status, 201);
  assert.deepEqual(retry.data, sent.data);
  assert.ok('quickInviteId' in sent.data && sent.data.quickInviteId === quickInviteId);
  assert.doesNotMatch(JSON.stringify(sent.data), /Quiet Coffee|Corner Cafe|roster|interestCount|organizer/);
  const jobs = await outbox();
  assert.equal(jobs.length, 1);
  assert.doesNotMatch(JSON.stringify(jobs[0].payload), /Quiet Coffee|Corner Cafe|quickInviteId|roster/);
  assert.deepEqual((await call('/chat/dm/1/messages', { cookie: peer })).data, [sent.data]);
  for (const changed of [{ quickInviteId: quickInviteId + 1 }, { body: 'Different note' }]) {
    assert.equal((await share({ ...draft, ...changed })).status, 409);
  }
  for (const invalid of [{ meetupId: 1 }, { pollOptions: ['Yes', 'No'] }, { photo: 'invalid' }, { quickInviteId: 'invalid' }]) {
    assert.equal((await share({ ...draft, clientId: 'invalid', ...invalid })).status, 400);
  }
  assert.equal((await share({ ...draft, clientId: 'announcement' }, '/chat/announcements/messages', peer)).status, 403);
  assert.equal((await share({ ...draft, clientId: 'announcement' }, '/chat/announcements/messages')).status, 201);
  const edited = await call(`${thread}/${sent.data.id}`, { method: 'PATCH', cookie: admin, body: { body: '' } });
  assert.equal(edited.status, 200);
  assert.deepEqual((await share(draft)).data, edited.data);
  const conversations = await call('/chat/conversations', { cookie: peer });
  assert.equal(conversations.data.direct.find(row => row.memberId === 1)?.lastMessage, 'Shared a quick invite');
  const reply = await share({ body: 'Thanks', clientId: 'reply', replyToId: sent.data.id }, '/chat/dm/1/messages', peer);
  assert.ok(reply.data.replyTo && !reply.data.replyTo.deleted);
  assert.equal(reply.data.replyTo.excerpt, 'Shared a quick invite');

  const block = (method: string, owner: Session, ownerId: number) => call('/me/blocks/2', { method, cookie: owner, body: { ownerId } });
  assert.equal((await block('PUT', peer, 3)).status, 204);
  assert.equal((await share({ ...draft, clientId: 'blocked-recipient' })).status, 400);
  assert.equal((await call(`/spontaneous/${quickInviteId}`, { cookie: peer })).status, 404);
  assert.deepEqual((await share(draft)).data, edited.data);
  assert.equal((await block('DELETE', peer, 3)).status, 204);
  assert.equal((await block('PUT', admin, 1)).status, 204);
  assert.equal((await share({ ...draft, clientId: 'blocked-sender' }, '/chat/crew/messages')).status, 400);
  assert.equal((await block('DELETE', admin, 1)).status, 204);
  t.mock.timers.setTime(startsAt);
  assert.equal((await share({ ...draft, clientId: 'expired' })).status, 400);
  assert.deepEqual((await share(draft)).data, edited.data);
  const removed = await call(`${thread}/${sent.data.id}`, { method: 'DELETE', cookie: admin });
  assert.ok(!('quickInviteId' in removed.data));
  assert.deepEqual((await share(draft)).data, removed.data);

  const postAgain = async (clientId: string) => (await call('/spontaneous', { method: 'POST', cookie: host, body: {
    clientId, title: 'Another coffee', startsAt: Date.now() + minute,
  } })).data.id;
  const canceledId = await postAgain('cancel');
  const canceledNotice = receive('chat:quick-invites-changed');
  assert.equal((await call(`/spontaneous/${canceledId}/cancel`, { method: 'POST', cookie: host })).status, 200);
  assert.deepEqual(await canceledNotice, []);
  assert.equal((await share({ quickInviteId: canceledId, clientId: 'canceled' })).status, 400);
  const cardIds = { ids: [quickInviteId, canceledId, ...Array.from({ length: 100 }, (_, index) => canceledId + index + 1)] };
  const cards = (headers?: Record<string, string>) => call('/spontaneous/cards', { method: 'POST', cookie: peer, body: cardIds, headers });
  const history = () => call('/spontaneous/history', { cookie: peer });
  const detail = '/spontaneous/' + quickInviteId;
  const archived = { id: quickInviteId, status: 'expired', title: 'Quiet Coffee', startsAt, meetupType: 'inPerson' };
  assert.equal((await cards()).status, 200);
  assert.deepEqual((await cards()).data, [archived, { id: canceledId, status: 'canceled' }]);
  assert.deepEqual((await history()).data, [archived]);
  assert.equal((await cards({ 'X-Chat-Member-Id': '1' })).status, 409);
  assert.equal((await call('/spontaneous/cards', { method: 'POST', cookie: peer, body: { ids: [null] } })).status, 400);
  assert.equal((await block('PUT', peer, 3)).status, 204);
  assert.deepEqual((await cards()).data, []);
  assert.deepEqual((await history()).data, []);
  assert.equal((await call(detail, { cookie: peer })).status, 404);
  assert.equal((await block('DELETE', peer, 3)).status, 204);
  const inactiveHostId = await postAgain('inactive');
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: false, reason: 'other' } })).status, 200);
  assert.equal((await share({ quickInviteId: inactiveHostId, clientId: 'inactive' })).status, 400);
  assert.deepEqual((await cards()).data, []);
  assert.deepEqual((await history()).data, []);
  assert.equal((await call(detail, { cookie: peer })).status, 404);
});

test('chat sockets authorize origin and sessions and only notify the conversation participants', async t => {
  const { call, admin } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'peer');
  const { cookie: outsider } = await register(call, await invite(call, admin), 'outsider');

  const unauthenticated = await fetch(call.origin + chatPath + '/?EIO=4&transport=polling');
  assert.equal(unauthenticated.status, 403);

  function receive(socket: Socket, event: string) {
    const signal = AbortSignal.timeout(3000);
    return socketOnce(socket, event, { signal });
  }
  for (const [cookie, headers] of [[null, {}], [admin, { Origin: 'https://away.example' }],
    [admin, { 'Sec-Fetch-Site': 'same-site' }]] as const) {
    const rejected = chatSocket(t, call, cookie, headers);
    const failure = receive(rejected, 'connect_error');
    rejected.connect();
    await failure;
    assert.equal(rejected.connected, false);
  }

  const stale = chatSocket(t, call, peer, { Origin: call.origin }, 'websocket', { memberId: 1 });
  const staleOutcome = Promise.race([
    receive(stale, 'connect_error').then(([error]) => ({ error })),
    receive(stale, 'connect').then(() => ({ connected: true })),
  ]);
  stale.connect();
  const outcome = await staleOutcome;
  const connected = 'connected' in outcome ? outcome.connected : undefined;
  const error = 'error' in outcome ? outcome.error : undefined;
  assert.equal(connected, undefined);
  assert.ok(error && typeof error === 'object' && 'data' in error);
  assert.deepEqual(error.data, { code: 'CHAT_ACCOUNT_CHANGED' });
  assert.equal(stale.connected, false);

  const sockets = [admin, peer, outsider].map((cookie, index) =>
    chatSocket(t, call, cookie, { Origin: call.origin }, index === 2 ? 'polling' : 'websocket', { memberId: index + 1 }));
  const ready = sockets.map(socket => receive(socket, 'connect'));
  sockets.forEach(socket => socket.connect());
  await Promise.all(ready);
  const [sender, recipient, other] = sockets;
  const otherNotices: unknown[][] = [];
  other.on('chat:changed', (...args) => otherNotices.push(args));
  const privateNotices = [sender, recipient].map(socket => receive(socket, 'chat:changed'));
  const send = (path: ChatPath, clientId: string) => call(path, { method: 'POST', cookie: admin, body: { body: 'Hello', clientId } });
  const duplicateRequests = await Promise.all([
    send('/chat/dm/2/messages', 'dm'),
    send('/chat/dm/2/messages', 'dm'),
  ]);
  assert.deepEqual(duplicateRequests.map(response => response.status), [201, 201]);
  assert.deepEqual(duplicateRequests[0].data, duplicateRequests[1].data);
  assert.deepEqual(await Promise.all(privateNotices), [[], []]);

  const privateUpdates = [sender, recipient].map(socket => receive(socket, 'chat:updated'));
  other.on('chat:updated', (...args) => otherNotices.push(args));
  const edited = await call('/chat/dm/2/messages/' + duplicateRequests[0].data.id, {
    method: 'PATCH', cookie: admin, body: { body: 'Updated hello' },
  });
  assert.equal(edited.status, 200);
  assert.deepEqual(await Promise.all(privateUpdates), sockets.slice(0, 2).map(() => [
    { memberIds: [1, 2], message: edited.data },
  ]));
  assert.deepEqual((await call('/chat/dm/1/messages', { cookie: peer })).data, [edited.data]);

  const disconnect = receive(recipient, 'disconnect');
  assert.equal((await call('/auth/logout', { method: 'POST', cookie: peer })).status, 204);
  const crewNotices = [sender, other].map(socket => receive(socket, 'chat:changed'));
  assert.equal((await send('/chat/crew/messages', 'crew')).status, 201);
  assert.deepEqual(await Promise.all(crewNotices), [[], []]);
  await disconnect;
  assert.deepEqual(otherNotices, [[]]);
});

for (const conversation of ['crew', 'dm'] as const) {
  test(`${conversation} reaction alerts notify only the author and respect opt-in`, async t => {
    const { call, admin, path } = await fixture(t, { pausePush: true });
    const peer = required((await register(call, await invite(call, admin), 'reaction-alert-peer')).cookie);
    assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { displayName: 'Sam' } })).status, 200);
    const outsider = required((await register(call, await invite(call, admin), 'reaction-alert-outsider')).cookie);
    const jobs = await pushOutbox(path, [admin, peer, outsider], ['reaction']);
    const authorPath: ChatPath = conversation === 'crew' ? '/chat/crew/messages' : '/chat/dm/2/messages';
    const reactorPath: ChatPath = conversation === 'crew' ? authorPath : '/chat/dm/1/messages';
    const message = (await call(authorPath, { method: 'POST', cookie: admin,
      body: { body: 'React here', clientId: 'reaction-alert' } })).data;
    const react = (cookie: Session, route: ChatPath = reactorPath, method: 'PUT' | 'DELETE' = 'PUT', emoji = '👍') =>
      call(`${route}/${message.id}/reactions/${encodeURIComponent(emoji)}`, { method, cookie });
    const start = Date.now();
    t.mock.timers.enable({ apis: ['Date'], now: start });
    assert.equal((await react(admin, authorPath)).status, 200);
    assert.deepEqual(await jobs(), []);
    assert.equal((await react(null)).status, 401);
    assert.equal((await react(peer, reactorPath, 'PUT', '🔥')).status, 400);
    if (conversation === 'dm') assert.equal((await react(outsider)).status, 404);
    assert.deepEqual(await jobs(), []);
    assert.equal((await react(peer)).status, 200);
    const queued = await jobs();
    assert.equal(queued.length, 1);
    assert.equal(queued[0].member_id, 1);
    assert.equal(queued[0].category, 'reaction');
    assert.equal(queued[0].deliver_at, start + 20_000);
    assert.equal(queued[0].payload.url, conversation === 'crew' ? '/chat' : '/chat/dm/2');
    assert.match(queued[0].payload.body, /Sam.*👍/u);
    t.mock.timers.setTime(start + 5_000);
    assert.equal((await react(peer)).status, 200);
    assert.deepEqual(await jobs(), queued);
    assert.equal((await react(peer, reactorPath, 'DELETE')).status, 200);
    assert.deepEqual(await jobs(), []);
    t.mock.timers.setTime(start + 7_000);
    assert.equal((await react(peer)).status, 200);
    const readded = await jobs();
    assert.equal(readded.length, 1);
    assert.equal(readded[0].deliver_at, start + 27_000);
    assert.equal((await react(peer, reactorPath, 'DELETE')).status, 200);
    t.mock.timers.setTime(start + 9_000);
    assert.equal((await react(peer, reactorPath, 'PUT', '❤️')).status, 200);
    const replaced = await jobs();
    assert.equal(replaced.length, 1);
    assert.match(replaced[0].payload.body, /Sam.*❤️/u);
    assert.equal(replaced[0].deliver_at, start + 29_000);
    const db = await openDatabase(path);
    try {
      // Successful delivery consumes the outbox job; removal afterward must not enqueue one.
      await db.run(sql => sql.query('DELETE FROM push_jobs'));
      assert.equal((await react(peer, reactorPath, 'DELETE', '❤️')).status, 200);
      assert.deepEqual(await jobs(), []);
      await db.run(sql => sql.query('UPDATE push_subscriptions SET categories = ? WHERE member_id = 1',
        [JSON.stringify(['direct', 'crew', 'mention'])]));
    } finally {
      await db.onApplicationShutdown();
    }
    assert.equal((await react(peer, reactorPath, 'PUT', '🎉')).status, 200);
    assert.deepEqual(await jobs(), []);
  });
}

test('announcement polls honor posting access, give readers private votes, and keep notification scope', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true, operator: true });
  const author = required((await register(call, await invite(call, admin), 'announcement-poll-author')).cookie);
  const reader = required((await register(call, await invite(call, admin), 'announcement-poll-reader')).cookie);
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { isAdmin: true } })).status, 200);
  const jobs = await pushOutbox(path, [reader], ['announcements', 'crew', 'reaction', 'mention']);
  const announcements = '/chat/announcements/messages';
  const body = { body: 'Accept the new meeting time?', pollOptions: ['Yes', 'No'], clientId: 'announcement-poll' };
  const send = (cookie: Session) => call(announcements, { method: 'POST', cookie, body });
  assert.equal((await send(reader)).status, 403);
  assert.equal((await send(author)).status, 403);
  const posted = await send(admin);
  assert.equal(posted.status, 201);
  const messageId = posted.data.id;
  const poll = `${announcements}/${messageId}/poll` as const;
  const notifications = await jobs();
  assert.deepEqual(notifications.map(job => [job.member_id, job.category, job.payload.url]), [[3, 'announcements', '/chat/announcements']]);
  const socket = chatSocket(t, call, author, { Origin: call.origin });
  const connected = socketOnce(socket, 'connect', { signal: AbortSignal.timeout(3000) });
  socket.connect();
  await connected;

  const changed = socketOnce(socket, 'chat:poll-changed', { signal: AbortSignal.timeout(3000) });
  const vote = await call(`${poll}/vote`, { method: 'PUT', cookie: reader, body: { optionId: 2 } });
  assert.equal(vote.status, 200);
  assert.deepEqual(await changed, [{ memberIds: null, announcement: true, messageId }]);
  assert.deepEqual(vote.data.poll, {
    options: [{ id: 1, label: 'Yes' }, { id: 2, label: 'No' }], selectedOptionId: 2,
    closedAt: null, revision: 1, totalVotes: 1, showResultsWhileOpen: false,
  });
  assert.deepEqual((await call(poll, { cookie: author })).data.poll, { ...vote.data.poll, selectedOptionId: null });
  assert.equal((await call(`/chat/crew/messages/${messageId}/poll`, { cookie: author })).status, 404);
  const close = (cookie: Session) => call(`${poll}/close`, { method: 'PUT', cookie });
  assert.equal((await close(author)).status, 403);
  assert.equal((await close(admin)).status, 200);
  const revealed = await call(poll, { cookie: reader });
  assert.equal(revealed.data.poll?.selectedOptionId, 2);
  assert.deepEqual(revealed.data.poll?.options.map(option => option.count), [0, 1]);
  assert.deepEqual(await jobs(), notifications);

  const legacy = await call('/chat/crew/messages', { method: 'POST', cookie: author, body });
  assert.equal(legacy.status, 201);
  const db = await openDatabase(path);
  try {
    await db.run(tx => tx.query('UPDATE chat_messages SET announcement = 1 WHERE id = ?', [legacy.data.id]));
  } finally {
    await db.onApplicationShutdown();
  }
  assert.equal((await call(`${announcements}/${legacy.data.id}/poll/close`, { method: 'PUT', cookie: author })).status, 403);
});

test('chat polls publish a trimmed question and choices as a message', async t => {
  const { call, admin } = await fixture(t);
  const crew = '/chat/crew/messages';
  const body = { body: '  Weekend plans?  ', pollOptions: [' Yes ', 'No'], clientId: 'weekend-poll' };
  const send = (overrides: Record<string, unknown> = {}) => call(crew, { method: 'POST', cookie: admin, body: { ...body, ...overrides } });
  for (const invalid of [
    { body: ' ' }, { body: 'x'.repeat(2001) }, { pollOptions: {} }, { pollOptions: ['One'] },
    { pollOptions: Array.from({ length: 7 }, (_, index) => String(index)) }, { pollOptions: ['Yes', '  yes '] },
    { pollOptions: ['Yes', ' '] }, { pollOptions: ['Yes', 2] }, { pollOptions: ['Yes', 'x'.repeat(121)] },
    { photo: 'photo' }, { meetupId: 1 }, { showResultsWhileOpen: 'false' }, { showResultsWhileOpen: null },
    { pollOptions: undefined, showResultsWhileOpen: true },
  ]) assert.equal((await send(invalid)).status, 400);
  const sent = await send();
  assert.equal(sent.status, 201);
  assert.equal(sent.data.body, 'Weekend plans?');
  assert.deepEqual(sent.data.poll, {
    options: [{ id: 1, label: 'Yes' }, { id: 2, label: 'No' }],
    selectedOptionId: null, closedAt: null, revision: 0, totalVotes: 0, showResultsWhileOpen: false,
  });
  assert.deepEqual((await send()).data, sent.data);
  assert.deepEqual((await send({ showResultsWhileOpen: false })).data, sent.data);
  assert.equal((await send({ showResultsWhileOpen: true })).status, 409);
  assert.equal((await send({ pollOptions: ['Yes', 'Maybe'] })).status, 409);
  assert.equal((await send({ pollOptions: undefined })).status, 409);
  const message = `${crew}/${sent.data.id}` as const;
  assert.equal((await call(message, { method: 'PATCH', cookie: admin, body: { body: 'Edited question' } })).status, 409);
  const reply = await send({ body: 'I can make it.', clientId: 'poll-reply', replyToId: sent.data.id, pollOptions: undefined });
  assert.equal(reply.status, 201);
  assert.ok(reply.data.replyTo && !reply.data.replyTo.deleted);
  assert.equal(reply.data.replyTo.excerpt, 'Weekend plans?');
});

test('migrated chat polls keep live results and accept legacy retries', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-crew-poll-migration-'));
  const path = join(directory, 'test.sqlite');
  const previous = await new DataSource({
    type: 'better-sqlite3', database: path, migrationsRun: true,
    migrations: Object.values(migrationTypes).filter(migration => Number(migration.name.slice(-13)) < 1760000000029),
  }).initialize();
  const crew = '/chat/crew/messages';
  const body = { body: 'Existing poll?', clientId: 'existing-poll', pollOptions: ['Yes', 'No'] };
  try {
    await seedLegacyAdmin(previous);
    const fingerprint = createHash('sha256').update(JSON.stringify([body.body, body.pollOptions])).digest('hex');
    await previous.query(`INSERT INTO chat_messages(id, sender_id, client_id, body, original_body_hash, created_at)
      VALUES (42, 1, ?, ?, ?, ?)`, [body.clientId, body.body, `poll:${fingerprint}`, Date.now()]);
    await previous.query('INSERT INTO chat_polls(message_id, options_json) VALUES (42, ?)', [JSON.stringify(body.pollOptions)]);
    await previous.query('INSERT INTO chat_poll_votes(message_id, member_id, option_id) VALUES (42, 1, 2)');
  } finally {
    await previous.destroy();
  }
  const call = await start(t, path, directory);
  const { cookie } = await call('/auth/login', { method: 'POST', body: adminCredentials });
  const migrated = await call(`${crew}/42/poll`, { cookie });
  assert.equal(migrated.status, 200);
  assert.deepEqual(migrated.data.poll, {
    options: [{ id: 1, label: 'Yes', count: 0 }, { id: 2, label: 'No', count: 1 }],
    selectedOptionId: 2, closedAt: null, revision: 1, totalVotes: 1, showResultsWhileOpen: true,
  });
  for (const showResultsWhileOpen of [undefined, true]) {
    const retried = await call(crew, { method: 'POST', cookie, body: { ...body, showResultsWhileOpen } });
    assert.equal(retried.status, 201);
    assert.deepEqual(retried.data, migrated.data);
  }
  assert.equal((await call(crew, { method: 'POST', cookie, body: { ...body, showResultsWhileOpen: false } })).status, 409);
});

test('chat poll voting is private, idempotent and serialized with closing', async t => {
  const { call, admin, path } = await fixture(t);
  const peer = required((await register(call, await invite(call, admin), 'weekend-voter')).cookie);
  const crew = '/chat/crew/messages';
  const sent = await call(crew, { method: 'POST', cookie: admin, body: { body: 'Plan a meetup?', pollOptions: ['Yes', 'No'], clientId: 'vote-poll' } });
  assert.equal(sent.status, 201);
  const message = `${crew}/${sent.data.id}` as const;
  const vote = (optionId: unknown, cookie: Session = peer, headers?: Record<string, string>) =>
    call(`${message}/poll/vote`, { method: 'PUT', cookie, headers, body: { optionId } });
  const close = (cookie: Session) => call(`${message}/poll/close`, { method: 'PUT', cookie });
  const read = (cookie: Session) => call(`${message}/poll`, { cookie });
  const ownPoll = (data: ResponseOf<ChatController['poll']>['poll']) => required(data);
  const authorSocket = chatSocket(t, call, admin, { Origin: call.origin });
  const online = () => socketOnce(authorSocket, 'connect', { signal: AbortSignal.timeout(3000) });
  const connected = online();
  authorSocket.connect();
  await connected;
  const notice = socketOnce(authorSocket, 'chat:poll-changed', { signal: AbortSignal.timeout(3000) });

  assert.equal((await vote(3)).status, 400);
  assert.equal((await vote(0)).status, 400);
  assert.equal((await vote(1, peer, { 'X-Chat-Member-Id': '1' })).status, 409);
  assert.equal((await read(null)).status, 401);
  assert.equal((await close(peer)).status, 403);
  const firstVote = await vote(1);
  assert.equal(firstVote.status, 200);
  assert.deepEqual(await notice, [{ memberIds: null, messageId: sent.data.id }]);
  assert.deepEqual(ownPoll(firstVote.data.poll), {
    options: [{ id: 1, label: 'Yes' }, { id: 2, label: 'No' }],
    selectedOptionId: 1, closedAt: null, revision: 1, totalVotes: 1, showResultsWhileOpen: false,
  });
  assert.deepEqual((await vote(1)).data, firstVote.data);
  const creator = await read(admin);
  assert.deepEqual(creator.data.poll, { ...firstVote.data.poll, selectedOptionId: null });
  const history = await call(crew, { cookie: admin });
  assert.deepEqual(history.data.find(row => row.id === sent.data.id), creator.data);
  assert.deepEqual((await call(crew, { cookie: peer })).data.find(row => row.id === sent.data.id), firstVote.data);
  const reaction = socketOnce(authorSocket, 'chat:updated', { signal: AbortSignal.timeout(3000) });
  const reacted = await call(`${message}/reactions/👍`, { method: 'PUT', cookie: peer });
  assert.deepEqual(reacted.data.poll, firstVote.data.poll);
  const { poll: _privatePoll, ...publicMessage } = reacted.data;
  assert.deepEqual(await reaction, [{ memberIds: null, message: publicMessage }]);

  authorSocket.disconnect();
  const revised = ownPoll((await vote(2)).data.poll);
  assert.deepEqual(revised.options, firstVote.data.poll?.options);
  assert.equal(revised.totalVotes, 1);
  assert.equal(revised.selectedOptionId, 2);
  const withdrawn = ownPoll((await vote(null)).data.poll);
  assert.deepEqual(withdrawn.options, firstVote.data.poll?.options);
  assert.equal(withdrawn.totalVotes, 0);
  assert.equal(withdrawn.selectedOptionId, null);
  const reconnected = online();
  authorSocket.connect();
  await reconnected;
  assert.deepEqual((await read(peer)).data.poll, withdrawn);

  const selected = ownPoll((await vote(1)).data.poll);
  const [closing, racingVote] = await Promise.all([close(admin), vote(2)]);
  assert.equal(closing.status, 200);
  assert.ok(racingVote.status === 200 || racingVote.status === 409);
  const final = ownPoll((await read(peer)).data.poll);
  assert.ok(final.closedAt !== null);
  const included = racingVote.status === 200;
  assert.deepEqual(final.options.map(option => option.count), [Number(!included), Number(included)]);
  assert.equal(final.totalVotes, 1);
  assert.equal(final.selectedOptionId, included ? 2 : 1);
  assert.equal(final.revision, selected.revision + 1 + Number(included));
  assert.equal((await vote(1)).status, 409);
  assert.equal((await vote(null)).status, 409);
  assert.deepEqual((await close(admin)).data, closing.data);
  await t.test('a fresh server reads persisted totals and own selection', async subtest => {
    const reopened = await start(subtest, path);
    assert.deepEqual((await reopened(`${message}/poll`, { cookie: peer })).data.poll, final);
  });
});

test('direct polls honor thread boundaries and clean up deleted voters and polls', async t => {
  const { call, admin, path } = await fixture(t);
  const peer = required((await register(call, await invite(call, admin), 'poll-peer')).cookie);
  const outsider = required((await register(call, await invite(call, admin), 'poll-outsider')).cookie);
  const dm = '/chat/dm/2/messages';
  const reverse = '/chat/dm/1/messages';
  const crew = '/chat/crew/messages';
  const create = (target: ChatPath, clientId: string, pollOptions = ['Saturday', 'Sunday']) => call(target, {
    method: 'POST', cookie: admin, body: { body: 'Which day?', pollOptions, clientId, showResultsWhileOpen: true },
  });
  const sent = await create(dm, 'direct-poll');
  assert.equal(sent.status, 201);
  assert.equal(sent.data.poll?.showResultsWhileOpen, true);
  assert.deepEqual(sent.data.poll?.options.map(option => option.count), [0, 0]);
  const direct = `${dm}/${sent.data.id}/poll` as const;
  const peerPoll = `${reverse}/${sent.data.id}/poll` as const;
  const socket = chatSocket(t, call, outsider, { Origin: call.origin });
  const connected = socketOnce(socket, 'connect', { signal: AbortSignal.timeout(3000) });
  socket.connect();
  await connected;
  const noticed: unknown[] = [];
  socket.on('chat:poll-changed', detail => noticed.push(detail));

  assert.equal((await call(peerPoll, { cookie: outsider })).status, 404);
  assert.equal((await call(`${peerPoll}/vote`, { method: 'PUT', cookie: outsider, body: { optionId: 1 } })).status, 404);
  assert.equal((await call(`${crew}/${sent.data.id}/poll`, { cookie: admin })).status, 404);
  const directVote = await call(`${peerPoll}/vote`, { method: 'PUT', cookie: peer, body: { optionId: 1 } });
  assert.equal(directVote.data.poll?.selectedOptionId, 1);
  assert.equal(directVote.data.poll?.totalVotes, 1);
  assert.equal((await call(direct, { cookie: admin })).data.poll?.selectedOptionId, null);
  assert.equal((await call('/me/blocks/2', { method: 'PUT', cookie: admin, body: { ownerId: 1 } })).status, 204);
  assert.equal((await create(dm, 'blocked-poll')).status, 403);
  assert.equal((await call(`${peerPoll}/vote`, { method: 'PUT', cookie: peer, body: { optionId: null } })).status, 403);
  assert.equal((await call(`${direct}/close`, { method: 'PUT', cookie: admin })).status, 403);
  assert.equal((await call(peerPoll, { cookie: peer })).data.poll?.options[0].count, 1);
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await call(direct, { cookie: admin })).status, 404);
  assert.equal((await call(`${peerPoll}/vote`, { method: 'PUT', cookie: peer, body: { optionId: 2 } })).status, 401);

  const choices = ['Saturday', 'Sunday', 'Insult the new member'];
  const open = await create(crew, 'crew-poll', choices);
  const crewMessage = `${crew}/${open.data.id}` as const;
  const crewPoll = `${crewMessage}/poll` as const;
  assert.equal((await call(`${crewPoll}/vote`, { method: 'PUT', cookie: outsider, body: { optionId: 2 } })).status, 200);
  const ownNotice = socketOnce(socket, 'chat:poll-changed', { signal: AbortSignal.timeout(3000) });
  assert.equal((await call(`${crewPoll}/vote`, { method: 'PUT', cookie: admin, body: { optionId: 1 } })).status, 200);
  await ownNotice;
  assert.deepEqual(noticed, Array(2).fill({ memberIds: null, messageId: open.data.id }));
  const reported = await call(`${crewMessage}/report`, { method: 'POST', cookie: outsider, body: {} });
  assert.equal(reported.status, 201);
  assert.ok(reported.data && typeof reported.data === 'object' && 'id' in reported.data);
  const beforeDeletion = required((await call(crewPoll, { cookie: admin })).data.poll);
  assert.equal((await call('/me', { method: 'DELETE', cookie: outsider, body: { currentPassword: peerPassword } })).status, 204);
  const afterDeletion = required((await call(crewPoll, { cookie: admin })).data.poll);
  assert.deepEqual(afterDeletion.options.map(option => option.count), [1, 0, 0]);
  assert.equal(afterDeletion.revision, beforeDeletion.revision + 1);

  const removed = await call(crewMessage, { method: 'DELETE', cookie: admin });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.poll, undefined);
  assert.equal((await call(crewPoll, { cookie: admin })).status, 404);
  assert.deepEqual((await create(crew, 'crew-poll', choices)).data, removed.data);
  const evidence = await call(`/admin/reports/${reported.data.id}`, { cookie: admin });
  assert.equal(evidence.status, 200);
  assert.equal(Object.getOwnPropertyDescriptor(evidence.data, 'body')?.value,
    'Which day?\n\nPoll options\n1. Saturday\n2. Sunday\n3. Insult the new member');
  assert.doesNotMatch(JSON.stringify(evidence.data), /"(?:poll|votes|selectedOptionId|revision|count|memberId)"/i);
  const db = await openDatabase(path);
  try {
    assert.deepEqual(await db.run(sql => sql.query('SELECT message_id FROM chat_polls')), [{ message_id: sent.data.id }]);
    assert.deepEqual(await db.run(sql => sql.query('SELECT message_id FROM chat_poll_votes')), [{ message_id: sent.data.id }]);
  } finally { await db.onApplicationShutdown(); }
});

test('chat reactions are idempotent, private to the conversation, and survive edits', async t => {
  const { call, admin, path } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'reaction-peer');
  const { cookie: outsider } = await register(call, await invite(call, admin), 'reaction-outsider');
  const dm = '/chat/dm/2/messages';
  const peerDm = '/chat/dm/1/messages';
  const { data: message } = await call(dm, { method: 'POST', cookie: admin, body: { body: 'Original', clientId: 'reaction' } });
  const newer = await call('/chat/dm/3/messages', {
    method: 'POST', cookie: admin, body: { body: 'More recent conversation', clientId: 'newer' },
  });
  assert.equal(newer.status, 201);
  const react = (cookie: Session, path: ChatPath, emoji: string, method: 'PUT' | 'DELETE' = 'PUT') =>
    call(`${path}/${message.id}/reactions/${encodeURIComponent(emoji)}`, { cookie, method });
  const socket = chatSocket(t, call, admin, { Origin: call.origin });
  const ready = socketOnce(socket, 'connect', { signal: AbortSignal.timeout(3000) });
  socket.connect();
  await ready;
  const update = socketOnce(socket, 'chat:updated', { signal: AbortSignal.timeout(3000) });
  // Consume the timeout even if an earlier assertion fails.
  void update.catch(() => undefined);
  const added = await react(peer, peerDm, '👍');
  assert.equal(added.status, 200);
  assert.deepEqual(await update, [{ memberIds: [1, 2], message: added.data }]);
  assert.deepEqual((await react(peer, peerDm, '👍')).data, added.data);
  assert.equal((await react(admin, dm, '👍')).status, 200);
  assert.equal((await react(peer, peerDm, '🎉')).status, 200);
  assert.equal((await react(peer, peerDm, '🔥')).status, 400);
  assert.equal((await react(null, peerDm, '👍')).status, 401);
  assert.equal((await react(outsider, peerDm, '👍')).status, 404);
  assert.equal((await react(admin, '/chat/crew/messages', '👍')).status, 404);
  assert.deepEqual((await call(peerDm, { cookie: outsider })).data, [newer.data]);
  assert.deepEqual((await call('/chat/threads', { cookie: admin })).data, [
    { memberId: 3, displayName: 'Crew member' }, { memberId: 2, displayName: 'Crew member' },
  ]);

  const [history] = (await call(peerDm, { cookie: peer })).data;
  assert.ok('body' in history);
  assert.equal(history.editedAt, null);
  const expected = [
    { emoji: '👍', members: [{ memberId: 1, displayName: 'crew-admin' }, { memberId: 2, displayName: 'Crew member' }] },
    { emoji: '🎉', members: [{ memberId: 2, displayName: 'Crew member' }] },
  ];
  assert.ok('reactions' in history);
  assert.deepEqual(history.reactions, expected);
  const edited = await call(`${dm}/${message.id}`, { method: 'PATCH', cookie: admin, body: { body: 'Edited' } });
  assert.equal(edited.status, 200);
  assert.deepEqual(edited.data.reactions, expected);
  const removed = await react(peer, peerDm, '👍', 'DELETE');
  assert.equal(removed.status, 200);
  assert.deepEqual((await react(peer, peerDm, '👍', 'DELETE')).data, removed.data);
  assert.deepEqual(removed.data.reactions, [
    { emoji: '👍', members: [{ memberId: 1, displayName: 'crew-admin' }] }, expected[1],
  ]);
  const deleted = await call(`${dm}/${message.id}`, { method: 'DELETE', cookie: admin });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.data.reactions, undefined);
  assert.ok(required(deleted.data.reactionRevision) > required(removed.data.reactionRevision));
  assert.equal((await react(peer, peerDm, '👍')).status, 404);
  assert.deepEqual((await call(peerDm, { cookie: peer })).data, [deleted.data]);
  const db = await openDatabase(path);
  try {
    assert.deepEqual(await db.run(sql => sql.query('SELECT * FROM chat_reactions')), []);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('chat edits and removals preserve chronology, permissions, and moderation attribution', async t => {
  const { call, admin } = await rootFixture(t);
  const { cookie: root } = await call('/auth/login', {
    method: 'POST', body: { username: 'dylanh', password: 'root-test-password' },
  });
  const { cookie: author } = await register(call, await invite(call, admin), 'chat-author');
  const { cookie: peer } = await register(call, await invite(call, admin), 'chat-peer');
  assert.equal((await call('/me', { method: 'PATCH', cookie: author, body: { displayName: 'Message Author' } })).status, 200);
  const [{ data: { id: adminId } }, { data: { id: authorId } }, { data: { id: peerId } }] =
    await Promise.all([admin, author, peer].map(cookie => call('/me', { cookie })));
  const crew = '/chat/crew/messages';
  const dm = (id: number) => `/chat/dm/${id}/messages` as const;
  const send = (target: ChatPath, cookie: Session, body: string, clientId: string) => call(target, { method: 'POST', cookie, body: { body, clientId } });
  const edit = (target: `${ChatPath}/${number}`, cookie: Session, body: unknown, headers?: Record<string, string>) => call(target, { method: 'PATCH', cookie, body: { body }, headers });
  const remove = (target: `${ChatPath}/${number}`, cookie: Session, headers?: Record<string, string>) => call(target, { method: 'DELETE', cookie, headers });
  const first = (await send(crew, author, 'First message', 'first')).data;
  const second = (await send(crew, author, 'Second message', 'second')).data;
  const firstPath = `${crew}/${first.id}` as const;
  const secondPath = `${crew}/${second.id}` as const;

  assert.equal((await edit(firstPath, author, 'Good faith edit', { 'x-chat-member-id': String(peerId) })).status, 409);
  assert.equal((await remove(firstPath, admin, { 'x-chat-member-id': String(peerId) })).status, 409);
  assert.equal((await edit(firstPath, author, ' ')).status, 400);
  assert.equal((await edit(firstPath, admin, 'Forged edit')).status, 403);
  assert.equal((await remove(firstPath, peer)).status, 403);
  const edited = await edit(firstPath, author, ' Corrected message ');
  assert.equal(edited.status, 200);
  assert.ok(required(edited.data.editedAt) > first.createdAt);
  assert.deepEqual(edited.data, { ...first, body: ' Corrected message ', editedAt: edited.data.editedAt });
  assert.deepEqual((await send(crew, author, 'First message', 'first')).data, edited.data);
  assert.equal((await send(crew, author, 'Different text', 'first')).status, 409);

  const deleted = await remove(firstPath, admin);
  assert.equal(deleted.status, 200);
  assert.ok(required(deleted.data.deletedAt) > required(edited.data.editedAt));
  assert.deepEqual(deleted.data, {
    ...edited.data, body: '', deletedAt: deleted.data.deletedAt, deletedByName: 'crew-admin',
  });
  assert.deepEqual((await remove(firstPath, author)).data, deleted.data);
  assert.equal((await edit(firstPath, author, 'Restore')).status, 409);
  assert.deepEqual((await send(crew, author, 'First message', 'first')).data, deleted.data);
  assert.deepEqual((await call(crew + '?from=' + first.id, { cookie: peer })).data, [deleted.data, second]);
  assert.equal((await call(`${crew}?from=1&after=1`, { cookie: peer })).status, 400);

  const privateMessage = (await send(dm(peerId), author, 'Private message', 'private')).data;
  assert.equal((await remove(`${dm(authorId)}/${privateMessage.id}`, admin)).status, 404);
  assert.equal((await remove(`${crew}/${privateMessage.id}`, admin)).status, 404);
  assert.equal((await edit(`${dm(authorId)}/${privateMessage.id}`, peer, 'Wrong sender')).status, 403);
  assert.equal((await edit(`${dm(peerId)}/${privateMessage.id}`, author, 'Edit private')).status, 200);
  assert.equal((await remove(`${dm(peerId)}/${privateMessage.id}`, author)).status, 200);
  const moderatedDm = (await send(dm(adminId), author, 'Direct message to admin', 'moderated')).data;
  assert.equal((await remove(`${dm(authorId)}/${moderatedDm.id}`, admin)).status, 200);
  const reaction = `${secondPath}/reactions/${encodeURIComponent('👍')}` as const;
  assert.equal((await call(reaction, { method: 'PUT', cookie: admin })).status, 200);
  const saved = await call(reaction, { method: 'PUT', cookie: peer });
  assert.equal(saved.data.reactions?.[0].members.length, 2);
  assert.equal((await call(`/admin/members/${adminId}`, { method: 'DELETE', cookie: root })).status, 204);
  const [remaining] = (await call(`${crew}?from=${second.id}`, { cookie: peer })).data;
  assert.ok('body' in remaining);
  assert.deepEqual(remaining.reactions, [
    { emoji: '👍', members: [{ memberId: peerId, displayName: 'Crew member' }] },
  ]);
  assert.ok(required(remaining.reactionRevision) > required(saved.data.reactionRevision));
  assert.equal((await remove(secondPath, author)).data.deletedByName, 'Message Author');
  const older = (await call(`${crew}?before=${second.id}`, { cookie: peer })).data;
  assert.deepEqual(older, [{
    id: older[0]?.id, kind: 'member-joined', displayName: 'Message Author', createdAt: older[0]?.createdAt,
  }, deleted.data]);
});

test('focused direct-message suppression applies to the selected peer on one signed-in device', async t => {
  const { call, admin } = await fixture(t);
  const name = 'push-two-devices';
  const { cookie: onFocus } = await register(call, await invite(call, admin), name);
  const { cookie: away } = await call('/auth/login', { method: 'POST', body: { username: name, password: peerPassword } });
  const socket = chatSocket(t, call, onFocus, { Origin: call.origin }, 'websocket', { memberId: 2 });
  const ready = socketOnce(socket, 'connect', { signal: AbortSignal.timeout(3000) });
  socket.connect();
  await ready;

  await socket.timeout(1000).emitWithAck('chat:focused-dm', 1);
  const session = (cookie: Session) => tokenHash(required(cookie).split('=')[1]);
  const focused = (cookie: Session, peer: number) => call.chatNotices.isDirectFocused(session(cookie), peer);
  assert.equal(focused(onFocus, 1), true);
  assert.equal(focused(onFocus, 9), false);
  assert.equal(focused(away, 1), false);
  await socket.timeout(1000).emitWithAck('chat:focused-dm', null);
  assert.equal(focused(onFocus, 1), false);
});

test('chat preserves referenced demo members on cleanup and clears messages and announcement state on a scenario reset', async t => {
  setChatPosts(t, { dailyTip: true });
  const password = 'test';
  const { call, admin, path } = await rootFixture(t, password);
  const loginRoot = () => call('/auth/login', { method: 'POST', body: { username: 'dylanh', password } });
  const root = (await loginRoot()).cookie;
  const credentials = { username: 'demo-chat', password: peerPassword };
  assert.equal((await call('/admin/members', { method: 'POST', cookie: admin, body: { ...credentials, displayName: 'Demo Chat' } })).status, 201);
  const { cookie: demo } = await call('/auth/login', { method: 'POST', body: credentials });
  const { data: { id: demoId } } = await call('/me', { cookie: demo });
  const empty = { username: 'demo-empty-chat', password: peerPassword };
  assert.equal((await call('/admin/members', { method: 'POST', cookie: admin, body: { ...empty, displayName: 'Demo Empty Chat' } })).status, 201);
  const { cookie: emptySession } = await call('/auth/login', { method: 'POST', body: empty });
  const { data: { id: emptyId } } = await call('/me', { cookie: emptySession });
  const db = await openDatabase(path);
  try {
    await db.run(sql => sql.query('UPDATE members SET is_seeded = 1 WHERE id IN (?, ?)', [demoId, emptyId]));
  } finally { await db.onApplicationShutdown(); }

  const dm = `/chat/dm/${demoId}/messages` as const;
  const crew = '/chat/crew/messages';
  const announcements = '/chat/announcements/messages';
  for (const [target, clientId] of [[dm, 'dm'], [crew, 'crew'], [announcements, 'announcement']] as const) {
    const message = await call(target, {
      method: 'POST', cookie: root, body: { body: 'Preserve through cleanup', clientId, pollOptions: ['Yes', 'No'] },
    });
    assert.equal(message.status, 201);
    assert.equal((await call(target.replace('/messages', '/read'), { method: 'PUT', cookie: root, body: { messageId: message.data.id } })).status, 204);
  }
  const [crewMessage] = (await call(crew, { cookie: demo })).data;
  assert.equal((await call(`${crew}/${crewMessage.id}/poll/vote`, { method: 'PUT', cookie: demo, body: { optionId: 1 } })).status, 200);
  assert.equal((await call(`${crew}/${crewMessage.id}/report`, { method: 'POST', cookie: demo, body: {} })).status, 201);
  const rootId = (await call('/me', { cookie: root })).data.id;
  assert.equal((await call(`/me/blocks/${demoId}`, { method: 'PUT', cookie: root, body: { ownerId: rootId } })).status, 204);
  assert.equal((await call(`/chat/dm/${demoId}/close`, { method: 'PUT', cookie: root })).status, 204);
  assert.equal((await call(`/chat/dm/${emptyId}/close`, { method: 'PUT', cookie: root })).status, 204);
  assert.equal((await call('/chat/crew/mute', { method: 'PUT', cookie: root, body: { ownerId: rootId, muted: true } })).status, 204);
  assert.equal((await call('/chat/announcements/mute', { method: 'PUT', cookie: root, body: { ownerId: rootId, muted: true } })).status, 204);
  const cleaned = await call('/admin/database/remove-seeded', { method: 'POST', cookie: root, body: { currentPassword: password } });
  assert.equal(cleaned.status, 200);
  assert.equal(cleaned.data.removed.members, 1);
  assert.deepEqual(cleaned.data.retained.members, [{
    username: 'demo-chat', reasons: ['messages', 'message reports', 'conversation settings'], needsPasswordReset: false,
  }]);
  assert.equal((await call('/admin/reports', { cookie: root })).status, 200);
  assert.equal(messageBody((await call(dm, { cookie: root })).data[0]), 'Preserve through cleanup');
  assert.equal(messageBody((await call(crew, { cookie: root })).data[0]), 'Preserve through cleanup');
  await call.chatNotices.postDailyTip(Date.parse('2026-12-05T15:00:00Z'));
  await call.chatNotices.postDailyRoundup(Date.parse('2026-12-05T15:00:00Z'));
  assert.ok((await call(crew, { cookie: root, headers: { 'X-Chat-Daily-Tips': '1' } })).data.some(row => row.kind === 'daily-tip'));

  const previousDemoScenarios = process.env.DEMO_SCENARIOS;
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.DEMO_SCENARIOS = '1';
  process.env.NODE_ENV = 'test';
  t.after(() => {
    if (previousDemoScenarios === undefined) delete process.env.DEMO_SCENARIOS;
    else process.env.DEMO_SCENARIOS = previousDemoScenarios;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });
  assert.equal((await call('/admin/database/reset', {
    method: 'POST', cookie: root, body: { currentPassword: password, scenario: 'crew-demo' },
  })).status, 204);
  const newRoot = (await loginRoot()).cookie;
  assert.deepEqual((await call(crew, { cookie: newRoot })).data, []);
  assert.deepEqual((await call(crew, { cookie: newRoot, headers: { 'X-Chat-Daily-Tips': '1' } })).data, []);
  assert.deepEqual((await call('/chat/threads', { cookie: newRoot })).data, []);
  const reopened = await openDatabase(path);
  try {
    for (const table of ['chat_read_cursors', 'chat_closed_conversations', 'chat_mutes', 'announcement_read_cursors', 'announcement_mutes',
      'member_blocks', 'message_reports', 'chat_polls', 'chat_poll_votes', 'chat_daily_tips', 'chat_daily_roundups']) {
      assert.deepEqual(await reopened.run(sql => sql.query(`SELECT * FROM ${table}`)), []);
    }
  } finally { await reopened.onApplicationShutdown(); }
});

test('chat requests from a stale tab cannot use a newly signed-in account', async t => {
  const { call, admin } = await fixture(t);
  const { cookie: peer } = await register(call, await invite(call, admin), 'peer');
  const { data: { id: oldId } } = await call('/me', { cookie: admin });
  const { data: { id: currentId } } = await call('/me', { cookie: peer });
  const stale = { cookie: peer, headers: { 'X-Chat-Member-Id': String(oldId) } };
  const current = { cookie: peer, headers: { 'X-Chat-Member-Id': String(currentId) } };
  const crew = '/chat/crew/messages';
  const dm = `/chat/dm/${oldId}/messages` as const;
  const body = { body: 'Current account message', clientId: 'account-check' };

  const sent = await call(dm, { ...current, method: 'POST', body });
  assert.equal(sent.status, 201);
  for (const route of ['/chat/threads', crew, dm]) {
    const response = await call(route, stale);
    assert.equal(response.status, 409);
    assert.equal(errorCode(response.data), 'CHAT_ACCOUNT_CHANGED');
    assert.equal(JSON.stringify(response.data).includes(body.body), false);
  }
  for (const route of [crew, dm]) {
    const response = await call(route, { ...stale, method: 'POST', body: { body: 'Stale write', clientId: 'stale' } });
    assert.equal(response.status, 409);
    assert.equal(errorCode(response.data), 'CHAT_ACCOUNT_CHANGED');
  }
  assert.deepEqual((await call(dm, current)).data, [sent.data]);
  assert.deepEqual((await call(crew, current)).data, []);
  assert.deepEqual((await call('/chat/threads', current)).data, [{ memberId: oldId, displayName: 'crew-admin' }]);
  assert.equal((await call(crew, { cookie: peer, headers: { 'X-Chat-Member-Id': 'bad' } })).status, 400);
  assert.equal((await call(dm, { headers: current.headers })).status, 401);
});

test('Crew Chat persists authorized @all spans through history, retries and edits, and clears them on deletion', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const { cookie: peer } = await register(call, await invite(call, admin), 'mention-peer');
  const { cookie: away } = await register(call, await invite(call, admin), 'mention-away');
  const jobs = await pushOutbox(path, [admin, peer, away], ['mention']);
  assert.equal((await call('/admin/members/3', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  const crew = '/chat/crew/messages';
  const send = (cookie: Session, body: string, clientId: string, target: ChatPath = crew) =>
    call(target, { method: 'POST', cookie, body: { body, clientId } });
  assert.deepEqual((await send(peer, '@all', 'ordinary-member')).data.mentions, []);
  assert.deepEqual(await jobs(), []);

  const body = '👋 (@ALL) hi @all email@all @all-fake @allé @all.example @all@somewhere';
  const sent = await send(admin, body, 'admin');
  assert.equal(sent.status, 201);
  assert.deepEqual(sent.data.mentions, [{ start: 4, end: 8, memberId: null }, { start: 13, end: 17, memberId: null }]);
  const outbox = await jobs();
  assert.deepEqual(outbox.map(row => [row.member_id, row.category, row.payload.tag]), [[2, 'mention', `mention-${sent.data.id}`]]);
  assert.doesNotMatch(JSON.stringify(outbox), /@ALL|email@all/);
  assert.deepEqual((await send(admin, body, 'admin')).data, sent.data);
  const dm = await send(admin, '@all', 'direct', '/chat/dm/2/messages');
  assert.equal(dm.status, 201);
  assert.equal(dm.data.mentions, undefined);

  const target = `${crew}/${sent.data.id}` as const;
  const edit = await call(target, { method: 'PATCH', cookie: admin, body: { body: 'Hi @all and @ALL.' } });
  assert.deepEqual(edit.data.mentions, [{ start: 3, end: 7, memberId: null }, { start: 12, end: 16, memberId: null }]);
  assert.deepEqual((await send(admin, body, 'admin')).data, edit.data);
  await t.test('retains resolved spans through a server reopen', async sub => {
    const reopened = await start(sub, path);
    assert.deepEqual((await reopened(`${crew}?from=${sent.data.id}`, { cookie: peer })).data, [edit.data]);
  });

  const deleted = await call(target, { method: 'DELETE', cookie: admin });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.data.body, '');
  assert.deepEqual(deleted.data.mentions, []);
  assert.deepEqual((await send(admin, body, 'admin')).data, deleted.data);
  assert.deepEqual((await call(`${crew}?from=${sent.data.id}`, { cookie: peer })).data, [deleted.data]);
  assert.deepEqual(await jobs(), outbox);
});

test('Crew Markdown mentions notify for visible text with exact source spans', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const { cookie: peer } = await register(call, await invite(call, admin), 'markdown-peer');
  const jobs = await pushOutbox(path, [peer], ['mention']);
  const send = (body: string, clientId: string) =>
    call('/chat/crew/messages', { method: 'POST', cookie: admin, body: { body, clientId } });
  const code = '    @all\n    echo hi\n';
  const indented = await send(code, 'markdown-indented');
  assert.equal(indented.status, 201);
  assert.equal(indented.data.body, code);
  assert.deepEqual(indented.data.mentions, []);
  const indentedEdit = await call(`/chat/crew/messages/${indented.data.id}`, { method: 'PATCH', cookie: admin, body: { body: code + '    done' } });
  assert.equal(indentedEdit.data.body, code + '    done');
  assert.deepEqual(indentedEdit.data.mentions, []);
  assert.equal((await send(' '.repeat(2000) + 'x', 'markdown-over-limit')).status, 400);
  assert.equal((await send('   ', 'markdown-empty')).status, 400);
  const hidden = await send([
    '`Hi @all`', '```\nHi @all\n```', '[Hello](https://example.test "Hi @all")',
    '[@all](https://example.test)', '[@all][website]\n\n[website]: https://example.test',
    'https://example.test/(@all) www.example.test/(@all) mail@all.test', '<span title="Hi @all">Hello</span>',
    '![Hi @all](https://example.test/image.png)', '\\@all &commat;all',
  ].join('\n\n'), 'markdown-hidden');
  assert.equal(hidden.status, 201);
  assert.deepEqual(hidden.data.mentions, []);
  assert.deepEqual(await jobs(), []);

  const body = '👋 \\* &amp; **@ALL**\r\n> (@all)';
  const sent = await send(body, 'markdown-visible');
  assert.equal(sent.status, 201);
  assert.equal(sent.data.body, body);
  assert.deepEqual(sent.data.mentions, [{ start: 14, end: 18, memberId: null }, { start: 25, end: 29, memberId: null }]);
  assert.deepEqual((await jobs()).map(job => [job.member_id, job.payload.tag]), [[2, `mention-${sent.data.id}`]]);

  const edited = await call(`/chat/crew/messages/${sent.data.id}`, { method: 'PATCH', cookie: admin, body: { body: '_@all_ and `@all`' } });
  assert.deepEqual(edited.data.mentions, [{ start: 1, end: 5, memberId: null }]);
  assert.deepEqual((await jobs()).map(job => job.payload.tag), [`mention-${sent.data.id}`]);
});

test('Crew photo captions preserve mentions and reactions through edits and retries', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const { cookie: peer } = await register(call, await invite(call, admin), 'photo-mention-peer');
  const jobs = await pushOutbox(path, [admin, peer], ['mention']);
  const photo = (await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).jpeg().toBuffer()).toString('base64');
  const crew = '/chat/crew/messages';
  const send = (body: string, clientId: string) => call(crew, { method: 'POST', cookie: admin, body: { body, photo, clientId } });
  const sent = await send('Hi @all', 'photo-mention');
  assert.equal(sent.status, 201);
  assert.deepEqual(sent.data.mentions, [{ start: 3, end: 7, memberId: null }]);
  assert.deepEqual((await send('Hi @all', 'photo-mention')).data, sent.data);
  const outbox = await jobs();
  assert.deepEqual(outbox.map(row => [row.member_id, row.category]), [[2, 'mention']]);
  const target = `${crew}/${sent.data.id}` as const;
  const reaction = `${target}/reactions/${encodeURIComponent('🎉')}` as const;
  const reacted = await call(reaction, { method: 'PUT', cookie: peer });
  assert.equal(reacted.status, 200);
  assert.equal(reacted.data.photoUrl, sent.data.photoUrl);
  assert.deepEqual(reacted.data.mentions, sent.data.mentions);
  const reactions = [{ emoji: '🎉', members: [{ memberId: 2, displayName: 'Crew member' }] }];
  assert.deepEqual(reacted.data.reactions, reactions);
  assert.deepEqual((await send('Hi @all', 'photo-mention')).data, reacted.data);
  const edited = await call(target, { method: 'PATCH', cookie: admin, body: { body: '' } });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.photoUrl, sent.data.photoUrl);
  assert.deepEqual(edited.data.mentions, []);
  assert.deepEqual(edited.data.reactions, reactions);
  assert.deepEqual((await call(crew, { cookie: peer })).data.slice(-1), [edited.data]);
  assert.deepEqual((await send('Hi @all', 'photo-mention')).data, edited.data);
  const deleted = await call(target, { method: 'DELETE', cookie: admin });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.data.photoUrl, undefined);
  assert.equal(deleted.data.reactions, undefined);
  assert.ok(required(deleted.data.reactionRevision) > required(edited.data.reactionRevision));
  assert.equal((await call(reaction, { method: 'PUT', cookie: peer })).status, 404);
  assert.equal((await call(`/chat/photos/${sent.data.id}`, { cookie: peer })).status, 404);
  assert.deepEqual((await send('Hi @all', 'photo-mention')).data, deleted.data);
  assert.deepEqual(await jobs(), outbox);
  const photoOnly = await send('', 'photo-only-crew');
  assert.equal(photoOnly.status, 201);
  assert.deepEqual(photoOnly.data.mentions, []);
});

test('public Crew handles come from display names and resolve only active members', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const peer = (await register(call, await invite(call, admin), 'private-mention-login')).cookie;
  const publicHandle = async (id: number) => (await call('/crew', { cookie: admin })).data.find(member => member.id === id)?.mentionHandle;
  assert.equal(await publicHandle(1), 'member-1');
  assert.equal(await publicHandle(2), null);
  const saveName = (cookie: Session, displayName: string) => call('/me', { method: 'PATCH', cookie, body: { displayName } });
  assert.equal((await saveName(peer, 'Jördän & Co')).status, 200);
  assert.equal(await publicHandle(2), 'jordan-co');

  const create = (username: string, displayName: string) => call('/admin/members', {
    method: 'POST', cookie: admin, body: { username, displayName, password: peerPassword },
  });
  assert.equal((await create('another-private-login', 'JORDAN CO')).status, 201);
  assert.equal(await publicHandle(3), 'jordan-co-2');
  assert.equal((await create('reserved-display', 'All')).status, 201);
  assert.equal(await publicHandle(4), 'all-2');
  assert.equal((await create('non-latin', '王小明')).status, 201);
  assert.equal(await publicHandle(5), 'member-5');
  const directory = (await call('/crew', { cookie: peer })).data;
  assert.doesNotMatch(JSON.stringify(directory), /private-mention-login|another-private-login|reserved-display|non-latin/);
  const other = (await call('/auth/login', {
    method: 'POST', body: { username: 'another-private-login', password: peerPassword },
  })).cookie;
  const jobs = await pushOutbox(path, [admin, peer, other], ['mention']);
  const crew = '/chat/crew/messages';
  const send = (cookie: Session, body: string, clientId: string) => call(crew, { method: 'POST', cookie, body: { body, clientId } });
  assert.deepEqual((await send(peer, '@jordan-co', 'self')).data.mentions, [{ start: 0, end: 10, memberId: 2 }]);
  assert.deepEqual(await jobs(), []);

  const body = '👋 (@JORDAN-CO) @jordan-co @private-mention-login hello@jordan-co @jordan-co-longer';
  const sent = await send(admin, body, 'mention-person');
  assert.equal(sent.status, 201);
  assert.deepEqual(sent.data.mentions, [{ start: 4, end: 14, memberId: 2 }, { start: 16, end: 26, memberId: 2 }]);
  const outbox = await jobs();
  assert.deepEqual(outbox.map(row => [row.member_id, row.category, row.payload.tag]), [[2, 'mention', `mention-${sent.data.id}`]]);
  assert.equal((await saveName(peer, 'Different Name')).status, 200);
  assert.equal(await publicHandle(2), 'jordan-co');
  await t.test('persists the original handle and member ID through restart', async sub => {
    const reopened = await start(sub, path);
    assert.equal(required((await reopened('/crew', { cookie: admin })).data.find(member => member.id === 2)).mentionHandle, 'jordan-co');
    assert.deepEqual((await reopened(`${crew}?from=${sent.data.id}`, { cookie: admin })).data, [sent.data]);
  });
  assert.equal((await call('/admin/members/3', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal(await publicHandle(3), undefined);
  const edited = await call(`${crew}/${sent.data.id}`, {
    method: 'PATCH', cookie: admin, body: { body: '@jordan-co-2 hi @jordan-co' },
  });
  assert.deepEqual(edited.data.mentions, [{ start: 16, end: 26, memberId: 2 }]);
  assert.deepEqual((await send(admin, body, 'mention-person')).data, edited.data);
  assert.deepEqual(await jobs(), outbox);
});

test('Crew handles and spans recover safely after an older app writes to the migrated database', async t => {
  const { admin, path, call } = await fixture(t);
  const crew = '/chat/crew/messages';
  const send = (clientId: string) => call(crew, { method: 'POST', cookie: admin, body: { clientId, body: '@member-1' } });
  const [edited, removed] = await Promise.all([send('old-edit'), send('old-delete')]);
  for (const message of [edited, removed]) assert.deepEqual(message.data.mentions, [{ start: 0, end: 9, memberId: 1 }]);
  const db = await openDatabase(path);
  try {
    await db.run(async sql => {
      await sql.query(`
        INSERT INTO members(username, password_hash, display_name, setup_name_pending)
        VALUES ('private-old-login', '', 'After Rollback', 0),
          ('copied-login', '', 'Copied-Login', 0), ('private-pending', '', 'Crew member', 1)
      `);
      await sql.query("UPDATE chat_messages SET body = '@after-rollback', edited_at = created_at + 1 WHERE id = ?", [edited.data.id]);
      await sql.query("UPDATE chat_messages SET body = '', deleted_at = created_at + 1 WHERE id = ?", [removed.data.id]);
    });
  } finally {
    await db.onApplicationShutdown();
  }
  await t.test('repairs missing handles and hides stale spans', async sub => {
    const reopened = await start(sub, path);
    const { status, data } = await reopened('/crew', { cookie: admin });
    assert.equal(status, 200);
    assert.deepEqual(data.map(({ id, mentionHandle }) => [id, mentionHandle] as const).sort((a, b) => a[0] - b[0]),
      [[1, 'member-1'], [2, 'after-rollback'], [3, 'member-3'], [4, null]]);
    const history = await reopened(crew, { cookie: admin });
    const message = (id: number) => {
      const row = required(history.data.find(message => message.id === id));
      assert.ok('body' in row);
      return row;
    };
    assert.equal(message(edited.data.id).body, '@after-rollback');
    assert.deepEqual(message(edited.data.id).mentions, []);
    assert.equal(message(removed.data.id).body, '');
    assert.deepEqual(message(removed.data.id).mentions, []);
  });
});

test('connection reminders are private, unique, account-bound, and removed by blocking or account deletion', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const peer = required((await register(call, await invite(call, admin), 'reminder-peer', 'Reminder Peer')).cookie);
  const route = '/me/connection-reminders';
  const headers = (owner: number) => ({ 'X-Reminder-Member-Id': String(owner) });
  const at = Date.now() + 86_400_000;
  const note = '<b>Private note</b>';
  const create = (cookie: Session, owner: number, peerId: number, extra = {}) =>
    call(route, { method: 'POST', cookie, headers: headers(owner), body: { peerId, dueAt: at, note, ...extra } });
  assert.equal((await call(route, { headers: headers(2) })).status, 401);
  assert.deepEqual((await call(route, { cookie: peer, headers: headers(2) })).data, []);
  assert.equal((await create(admin, 2, 2)).status, 409);
  assert.equal((await create(peer, 2, 2)).status, 400);
  assert.equal((await create(peer, 2, 1, { dueAt: at - 172_800_000 })).status, 400);
  assert.equal((await create(peer, 2, 1, { note: 'x'.repeat(241) })).status, 400);
  const first = await create(peer, 2, 1);
  assert.equal(first.status, 200);
  const { reminder } = first.data as { reminder: { id: number; peerId: number; dueAt: number; note: string } };
  assert.deepEqual([reminder.peerId, reminder.dueAt, reminder.note], [1, at, note]);
  assert.deepEqual((await create(peer, 2, 1, { note: 'overwrite' })).data, { reminder, created: false });
  assert.deepEqual((await call(route, { cookie: admin, headers: headers(1) })).data, []);
  const item = `${route}/${reminder.id}`;
  assert.equal((await call(item, { method: 'PATCH', cookie: admin, headers: headers(1), body: { note: 'changed' } })).status, 404);
  assert.equal((await call(item, { method: 'DELETE', cookie: admin, headers: headers(1) })).status, 404);
  assert.equal((await call(`${item}/dismiss`, { method: 'DELETE', cookie: peer, headers: headers(2) })).status, 409);
  assert.equal((await call(route, { cookie: peer, headers: headers(1) })).status, 409);
  assert.ok(!(JSON.stringify((await call('/crew/2', { cookie: admin })).data).includes(note)));

  const now = Date.now();
  const db = await openDatabase(path);
  try {
    await db.run(tx => tx.query('UPDATE connection_reminders SET due_at = ? WHERE id = ?', [now - 1, reminder.id]));
    const edit = await call(item, { method: 'PATCH', cookie: peer, headers: headers(2), body: { note: 'due edit' } });
    assert.equal(edit.status, 200);
    assert.equal((edit.data as { dueAt: number }).dueAt, now - 1);
    assert.equal((await call(`${item}/dismiss`, { method: 'DELETE', cookie: peer, headers: headers(2) })).status, 204);
    assert.deepEqual((await call(route, { cookie: peer, headers: headers(2) })).data, []);

    for (const [cookie, blocker, target] of [[admin, 1, 2], [peer, 2, 1]] as const) {
      assert.equal((await create(peer, 2, 1)).status, 200);
      assert.equal((await create(admin, 1, 2)).status, 200);
      const block = (method: 'PUT' | 'DELETE') => call(`/me/blocks/${target}`, { method, cookie, body: { ownerId: blocker } });
      assert.equal((await block('PUT')).status, 204);
      assert.equal((await create(peer, 2, 1)).status, 403);
      assert.equal((await create(admin, 1, 2)).status, 403);
      assert.equal((await block('DELETE')).status, 204);
      assert.deepEqual(await db.run(tx => tx.query('SELECT * FROM connection_reminders')), []);
    }
    await create(peer, 2, 1);
    await create(admin, 1, 2);
    assert.equal((await call('/me', { method: 'DELETE', cookie: peer, body: { currentPassword: peerPassword } })).status, 204);
    assert.deepEqual(await db.run(tx => tx.query('SELECT * FROM connection_reminders')), []);
  } finally {
    await db.onApplicationShutdown();
  }
});

test('member blocks stop new direct activity and contact sharing in both directions while preserving history', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const peer = required((await register(call, await invite(call, admin), 'blocked-peer', 'Blocked Peer')).cookie);
  const jobs = await pushOutbox(path, [admin, peer], ['direct', 'crew', 'mention', 'reaction']);
  const dm = '/chat/dm/2/messages';
  const reverse = '/chat/dm/1/messages';
  const crew = '/chat/crew/messages';
  const send = (url: ChatPath, cookie: Session, clientId: string, body: string, photo?: string) =>
    call(url, { method: 'POST', cookie, body: { clientId, body, photo } });
  const photo = (await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).jpeg().toBuffer()).toString('base64');
  const previous = await send(dm, admin, 'previous', 'Previous photo', photo);
  assert.equal(previous.status, 201);
  const message = `${dm}/${previous.data.id}` as const;
  const reaction = `${reverse}/${previous.data.id}/reactions/👍` as const;
  assert.equal((await call(reaction, { cookie: peer, method: 'PUT' })).status, 200);
  for (const [cookie, other] of [[admin, 2], [peer, 1]] as const) {
    assert.equal((await call('/me', { cookie, method: 'PATCH', body: {
      displayName: other === 1 ? 'Blocked Peer' : 'Block Admin',
      phone: '415-555-0106', email: 'member@example.test', phoneAudience: 'everyone',
      emailAudience: 'selected', emailMemberIds: [other], shareChat: true,
    } })).status, 200);
    assert.equal((await call('/me/availability', { method: 'PUT', cookie, body: {
      weekly: [], windows: [{ start: new Date(Math.floor(Date.now() / minute) * minute - minute).toISOString(), end: new Date(Math.floor(Date.now() / minute) * minute + 60 * minute).toISOString() }],
    } })).status, 204);
  }
  assert.equal((await call('/crew/2', { cookie: admin })).data.email, 'member@example.test');
  const handle = required((await call('/crew', { cookie: admin })).data.find(person => person.id === 2)?.mentionHandle);
  await send(crew, admin, 'crew-before-block', `@${handle}`);
  assert.ok((await jobs()).some(job => job.category === 'mention' && job.member_id === 2));
  const block = (method: 'PUT' | 'DELETE', cookie: Session = admin, target = 2, ownerId = 1) =>
    call(`/me/blocks/${target}`, { method, cookie, body: { ownerId } });
  assert.equal((await block('PUT', peer)).status, 409);
  assert.equal((await block('PUT', admin, 1)).status, 400);
  assert.equal((await block('PUT', admin, 99)).status, 404);
  assert.equal((await block('PUT')).status, 204);
  assert.ok(!(await jobs()).some(job => ['direct', 'reaction', 'mention'].includes(job.category)));

  for (const [cookie, other] of [[admin, 2], [peer, 1]] as const) {
    const detail = (await call(`/crew/${other}`, { cookie })).data;
    const inDirectory = required((await call('/crew', { cookie })).data.find(person => person.id === other));
    for (const profile of [detail, inDirectory]) {
      assert.equal(profile.phone, null);
      assert.equal(profile.email, null);
      assert.equal(profile.availableToChat, false);
    }
    assert.deepEqual((await call('/me', { cookie })).data.emailMemberIds, []);
    assert.equal((await call(`/me/contact-grants/${other}/email`, {
      method: 'PUT', cookie, body: { shared: true, ownerId: other === 1 ? 2 : 1 },
    })).status, 403);
    assert.equal((await call('/me', { method: 'PATCH', cookie, body: { emailMemberIds: [other] } })).status, 403);
  }
  assert.equal((await send(dm, admin, 'forward-blocked', 'Blocked')).status, 403);
  assert.equal((await send(reverse, peer, 'reverse-blocked', 'Blocked')).status, 403);
  assert.equal((await call(message, { method: 'PATCH', cookie: admin, body: { body: 'Blocked edit' } })).status, 403);
  assert.equal((await call(reaction.replace('👍', '❤️'), { method: 'PUT', cookie: peer })).status, 403);
  assert.equal((await call(reaction, { method: 'DELETE', cookie: peer })).status, 200);
  assert.equal(messageBody((await call(reverse, { cookie: peer })).data[0]), 'Previous photo');
  assert.equal((await call(`/chat/photos/${previous.data.id}`, { cookie: peer })).status, 200);
  assert.equal((await call(message, { method: 'DELETE', cookie: admin })).status, 200);
  const shared = await send(crew, admin, 'crew-after-block', `Shared @${handle}`);
  assert.equal(shared.status, 201);
  assert.equal((await call(`${crew}/${shared.data.id}/reactions/👍`, { method: 'PUT', cookie: peer })).status, 200);
  assert.ok((await call(crew, { cookie: peer })).data.some(row => row.id === shared.data.id));
  assert.ok((await jobs()).some(job => job.category === 'crew' && job.member_id === 2));
  assert.ok(!(await jobs()).some(job => ['reaction', 'mention'].includes(job.category)));

  assert.equal((await block('DELETE', peer, 1, 2)).status, 204);
  assert.equal((await send(reverse, peer, 'still-blocked', 'Blocked')).status, 403);
  assert.equal((await block('DELETE')).status, 204);
  const unblocked = (await call('/crew/2', { cookie: admin })).data;
  assert.equal(unblocked.phone, '415-555-0106');
  assert.equal(unblocked.email, null);
  assert.equal((await send(reverse, peer, 'unblocked', 'Unblocked')).status, 201);
});

test('closing a direct chat is private, marks it read, and preserves history until either member sends again', async t => {
  const { call, admin } = await fixture(t);
  const peer = required((await register(call, await invite(call, admin), 'close-peer', 'Close Peer')).cookie);
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { displayName: 'Close Peer' } })).status, 200);
  const close = (cookie: Session, id: number) => call(`/chat/dm/${id}/close`, { method: 'PUT', cookie });
  const history = '/chat/dm/2/messages';
  const send = (cookie: Session, url: ChatPath, clientId: string) =>
    call(url, { method: 'POST', cookie, body: { clientId, body: clientId } });
  const direct = async (cookie: Session) => (await call('/chat/conversations', { cookie })).data.direct;
  const threads = async (cookie: Session) => (await call('/chat/threads', { cookie })).data;
  const first = await send(peer, '/chat/dm/1/messages', 'before-close');
  assert.equal(first.status, 201);
  assert.equal((await direct(admin))[0].unreadCount, 1);

  const [ownerTab, ownerOtherTab, peerTab] = [admin, admin, peer].map(cookie =>
    chatSocket(t, call, cookie, { Origin: call.origin }));
  for (const socket of [ownerTab, ownerOtherTab, peerTab]) {
    const ready = socketOnce(socket, 'connect', { signal: AbortSignal.timeout(3000) });
    socket.connect();
    await ready;
  }
  let peerReads = 0;
  peerTab.on('chat:read', () => { peerReads++; });
  const reads: string[] = [];
  ownerTab.once('chat:read', () => reads.push('first'));
  ownerOtherTab.once('chat:read', () => reads.push('second'));
  assert.equal((await close(admin, 2)).status, 204);
  for (const socket of [ownerTab, ownerOtherTab, peerTab]) await socket.timeout(1000).emitWithAck('chat:focused-dm', null);
  assert.deepEqual(reads.sort(), ['first', 'second']);
  assert.equal(peerReads, 0);

  assert.deepEqual(await direct(admin), []);
  assert.deepEqual((await call('/chat/conversations', { cookie: admin })).data.order, ['crew', 'announcements']);
  assert.deepEqual(await threads(admin), []);
  assert.equal((await direct(peer))[0].memberId, 1);
  assert.deepEqual(await threads(peer), [{ memberId: 1, displayName: 'crew-admin' }]);
  assert.deepEqual((await call('/chat/dm/2/read', { cookie: admin })).data, { firstUnreadId: null, hasOlder: false });
  assert.equal(messageBody((await call(history, { cookie: admin })).data[0]), 'before-close');
  assert.deepEqual((await call(`/chat/dm/message-links/${first.data.id}`, { cookie: admin })).data, { peerId: 2 });
  assert.equal((await call(`${history}?from=${first.data.id}`, { cookie: admin })).data[0].id, first.data.id);
  assert.equal((await send(peer, '/chat/dm/1/messages', 'before-close')).status, 201);
  assert.deepEqual(await threads(admin), []);

  assert.equal((await send(admin, history, 'owner-reopened')).status, 201);
  assert.equal((await direct(admin))[0].unreadCount, 0);
  assert.deepEqual(await threads(admin), [{ memberId: 2, displayName: 'Close Peer' }]);
  assert.equal((await close(admin, 2)).status, 204);
  assert.equal((await close(peer, 1)).status, 204);
  assert.equal((await send(peer, '/chat/dm/1/messages', 'peer-reopened')).status, 201);
  assert.equal((await direct(admin))[0].unreadCount, 1);
  assert.equal((await direct(peer))[0].unreadCount, 0);
  assert.equal((await threads(admin))[0].memberId, 2);
  assert.equal((await threads(peer))[0].memberId, 1);
});

test('closing a direct chat accepts blocked peers and empty drafts and validates the member and peer', async t => {
  const { call, admin } = await fixture(t);
  await register(call, await invite(call, admin), 'close-blocked', 'Close Blocked');
  await register(call, await invite(call, admin), 'close-empty', 'Close Empty');
  const close = (id: number, headers?: Record<string, string>) =>
    call(`/chat/dm/${id}/close`, { method: 'PUT', cookie: admin, headers });
  assert.equal((await close(3)).status, 204);
  assert.equal((await close(3)).status, 204);
  assert.deepEqual((await call('/chat/dm/3/messages', { cookie: admin })).data, []);
  assert.equal((await call('/chat/dm/2/messages', {
    method: 'POST', cookie: admin, body: { clientId: 'before-block', body: 'Before blocking' },
  })).status, 201);
  assert.equal((await call('/me/blocks/2', { method: 'PUT', cookie: admin, body: { ownerId: 1 } })).status, 204);
  assert.equal((await close(2)).status, 204);
  assert.deepEqual((await call('/chat/threads', { cookie: admin })).data, []);
  assert.equal((await close(1)).status, 400);
  assert.equal((await close(99)).status, 404);
  assert.equal((await close(3, { 'X-Chat-Member-Id': '2' })).status, 409);
  assert.equal((await call('/admin/members/3', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await close(3)).status, 404);
});

test('conversation mutes cancel queued push and retain unread messages independently', async t => {
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const peer = required((await register(call, await invite(call, admin), 'muting-peer', 'Muting Peer')).cookie);
  const jobs = await pushOutbox(path, [peer], ['crew', 'mention', 'direct', 'reaction']);
  const crew = '/chat/crew/messages';
  const dm = '/chat/dm/2/messages';
  const send = (url: ChatPath, cookie: Session, clientId: string, body = clientId) =>
    call(url, { method: 'POST', cookie, body: { clientId, body } });
  const mute = (url: string, muted: boolean, ownerId = 2) =>
    call(url, { method: 'PUT', cookie: peer, body: { ownerId, muted } });
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { displayName: 'Muting Peer' } })).status, 200);
  const shared = await send(crew, peer, 'peer-crew');
  const privateMessage = await send('/chat/dm/1/messages', peer, 'peer-dm');
  await send(dm, admin, 'direct-before-mute');
  assert.equal((await mute('/chat/dm/1/mute', true, 1)).status, 409);
  assert.equal((await mute('/chat/dm/1/mute', true)).status, 204);
  assert.equal((await send(dm, admin, 'direct-muted')).status, 201);
  assert.equal((await call(`${dm}/${privateMessage.data.id}/reactions/👍`, { method: 'PUT', cookie: admin })).status, 200);
  const handle = required((await call('/crew', { cookie: admin })).data.find(person => person.id === 2)?.mentionHandle);
  await send(crew, admin, 'crew-unmuted', `@${handle}`);
  assert.deepEqual((await jobs()).map(job => job.category), ['mention']);
  assert.equal((await mute('/chat/crew/mute', true)).status, 204);
  assert.equal((await send(crew, admin, 'crew-muted', `@${handle}`)).status, 201);
  assert.equal((await call(`${crew}/${shared.data.id}/reactions/👍`, { method: 'PUT', cookie: admin })).status, 200);
  assert.deepEqual(await jobs(), []);
  const overview = (await call('/chat/conversations', { cookie: peer })).data;
  assert.equal(overview.crew.unreadCount, 2);
  assert.equal(overview.direct[0].unreadCount, 2);
  assert.equal((await mute('/chat/dm/1/mute', false)).status, 204);
  assert.equal((await send(dm, admin, 'direct-unmuted')).status, 201);
  assert.deepEqual((await jobs()).map(job => job.category), ['direct']);
});

test('meetup photo reports preserve legacy message evidence and its sequence during migration', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-meetup-photo-report-migration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'reports.sqlite');
  const legacy = await new DataSource({
    type: 'better-sqlite3', database: path, migrationsRun: true,
    migrations: Object.values(migrationTypes).filter(migration => Number(migration.name.slice(-13)) < 1760000000034),
  }).initialize();
  const submittedAt = Date.now() - day;
  const image = Buffer.from([42, 20]);
  try {
    await legacy.query(`INSERT INTO members(username, display_name, password_hash)
      VALUES ('reporter', 'Reporter', ''), ('sender', 'Sender', '')`);
    await legacy.query(`INSERT INTO message_reports(id, reporter_id, sender_id, source_message_id, reporter_name,
      sender_name, is_direct, announcement, body, jpeg, reason, sent_at, submitted_at, resolved_at)
      VALUES (3, 1, 2, 9, 'Reporter then', 'Sender then', 0, 1, 'Old announcement', ?, 'Old reason', ?, ?, ?),
        (19, 2, 1, 22, 'Sender', 'Reporter', 1, 0, 'Expired', NULL, '', 0, 0, NULL)`,
    [image, submittedAt - 30, submittedAt, submittedAt + 30]);
    await legacy.query('DELETE FROM message_reports WHERE id = 19');
  } finally {
    await legacy.destroy();
  }
  const upgraded = await openDatabase(path);
  try {
    await upgraded.run(async db => {
      assert.deepEqual(await db.query('SELECT * FROM message_reports'), [{
        id: 3, reporter_id: 1, sender_id: 2, source_type: 'message', source_id: 9, meetup_id: null, meetup_title: null,
        reporter_name: 'Reporter then', sender_name: 'Sender then', is_direct: 0, announcement: 1, body: 'Old announcement',
        jpeg: image, reason: 'Old reason', sent_at: submittedAt - 30, submitted_at: submittedAt, resolved_at: submittedAt + 30,
        shared_meetup_photo_id: null,
      }]);
      assert.deepEqual(await db.query("SELECT seq FROM sqlite_sequence WHERE name = 'message_reports'"), [{ seq: 19 }]);
    });
  } finally {
    await upgraded.onApplicationShutdown();
  }
});

test('meetup photo reports share the chat budget, preserve evidence, and allow independent moderated removal', async t => {
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const { cookie: host } = await register(call, await invite(call, admin), 'report-photo-host');
  const { cookie: reporter } = await register(call, await invite(call, admin), 'report-photo-peer');
  const { cookie: uploader } = await register(call, await invite(call, admin), 'report-photo-uploader');
  await call('/me', { method: 'PATCH', cookie: uploader, body: { displayName: 'Photo Uploader' } });
  await call('/me', { method: 'PATCH', cookie: reporter, body: { displayName: 'Photo Reporter' } });
  const created = await call('/meetups', { method: 'POST', cookie: host, body: {
    title: 'Reported meetup', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60,
  } });
  await setPhotoFixtureStart(path, created.data.id);
  const route = `/meetups/${created.data.id}` as const;
  const photos = `${route}/photos`;
  assert.equal((await call(route, { method: 'PATCH', cookie: host, body: { photosOpen: true } })).status, 204);
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toBuffer();
  const upload = (clientId: string) => call(photos, { method: 'POST', cookie: uploader, body: {
    clientId, photo: bytes.toString('base64'), consent: true,
  } });
  const uploaded = await upload('reported');
  assert.equal(uploaded.status, 201);
  const { id: photoId } = uploaded.data as { id: number };
  const second = (await upload('second')).data as { id: number };
  const photoPath = `${photos}/${photoId}`;
  const photoReport = (cookie: Session, reason: unknown) => call(`${photoPath}/report`, { method: 'POST', cookie, body: { reason } });
  const liveBytes = imageBytes((await call(`${photoPath}/image`, { cookie: reporter })).data);
  assert.equal((await call(route, { method: 'PATCH', cookie: host, body: { photosOpen: false } })).status, 204);
  assert.equal((await photoReport(null, '')).status, 401);
  assert.equal((await photoReport(uploader, '')).status, 400);
  assert.equal((await photoReport(reporter, 'x'.repeat(1001))).status, 400);
  const report = await photoReport(reporter, 'I did not consent');
  assert.equal(report.status, 201);
  assert.deepEqual((await photoReport(reporter, 'Replace evidence')).data, report.data);
  const reportPath = `/admin/reports/${(report.data as { id: number }).id}` as const;
  const db = await openDatabase(path);
  try {
    await db.run(async sql => {
      await sql.query(`INSERT INTO chat_messages(id, sender_id, client_id, body, created_at)
        VALUES (?, 1, 'collides-with-photo', 'Same numeric ID', ?)`, [photoId + 100, now]);
      // Give the photo and a real chat message the same numeric ID without relying on join notice counts.
      await sql.query('UPDATE meetup_photos SET id = ? WHERE id = ?', [photoId + 100, second.id]);
    });
    // Report one chat message and eight more, filling the same budget as the first photo report.
    const chat = '/chat/crew/messages';
    const chatReport = async (id: number) => call(`${chat}/${id}/report`, { method: 'POST', cookie: reporter, body: {} });
    const chatEvidence = await chatReport(photoId + 100);
    assert.equal(chatEvidence.status, 201);
    const alternateReporter = await call(`${photos}/${photoId + 100}/report`, { method: 'POST', cookie: reporter, body: {} });
    assert.equal(alternateReporter.status, 201);
    assert.notDeepEqual(alternateReporter.data, chatEvidence.data);
    for (let i = 0; i < 8; i++) {
      const message = await call(chat, { method: 'POST', cookie: admin, body: { clientId: `photo-budget-${i}`, body: 'Crew message' } });
      assert.equal((await chatReport(message.data.id)).status, i < 7 ? 201 : 429);
    }
    assert.equal((await call(reportPath, { cookie: host })).status, 403);
    assert.equal((await call(`${reportPath}/photo`, { cookie: host })).status, 403);
    assert.equal((await call(`${reportPath}/photo`, { cookie: admin })).headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(imageBytes((await call(`${reportPath}/photo`, { cookie: admin })).data), liveBytes);
    assert.equal((await call(reportPath, { method: 'PATCH', cookie: admin })).status, 204);
    assert.equal((await call(`${photoPath}/image`, { cookie: reporter })).status, 200);
    assert.equal((await call(photoPath, { method: 'DELETE', cookie: admin, body: { reason: 'account_request' } })).status, 204);
    assert.equal((await call(`${photoPath}/image`, { cookie: reporter })).status, 404);
    assert.deepEqual((await photoReport(reporter, '')).data, report.data);
    assert.match(JSON.stringify((await call('/admin/activity/search', { method: 'POST', cookie: admin, body: {} })).data),
      /meetup_photo_removed.*Photo Uploader.*account_request/);
    assert.equal((await call('/me', { method: 'DELETE', cookie: host, body: { currentPassword: peerPassword } })).status, 204);
    assert.equal((await call(photos, { cookie: uploader })).status, 404);
    assert.deepEqual(await db.run(sql => sql.query('SELECT COUNT(*) AS count FROM meetup_photos')), [{ count: 0 }]);
    assert.equal((await call('/me', { method: 'DELETE', cookie: uploader, body: { currentPassword: peerPassword } })).status, 204);
    assert.equal((await call('/me', { method: 'DELETE', cookie: reporter, body: { currentPassword: peerPassword } })).status, 204);
    assert.deepEqual(await db.run(sql => sql.query('SELECT sender_id, reporter_id FROM message_reports WHERE id = ?', [(report.data as { id: number }).id])),
      [{ sender_id: null, reporter_id: null }]);
    clock.mock.mockImplementation(() => now + 90 * day - 1);
    const login = await call('/auth/login', { method: 'POST', body: adminCredentials });
    const detail = (await call(reportPath, { cookie: login.cookie })).data;
    assert.deepEqual(detail, {
      id: (report.data as { id: number }).id, sourceType: 'meetup_photo', sourceId: photoId, meetupId: created.data.id,
      meetupTitle: 'Reported meetup', sourceRemoved: 1, reporterName: 'Photo Reporter', senderName: 'Photo Uploader',
      isDirect: 0, announcement: 0, sentAt: now, submittedAt: now, resolvedAt: now, body: '', reason: 'I did not consent', hasPhoto: 1,
    });
    assert.deepEqual(imageBytes((await call(`${reportPath}/photo`, { cookie: login.cookie })).data), liveBytes);
    clock.mock.mockImplementation(() => now + 90 * day);
    assert.equal((await call(`${reportPath}/photo`, { cookie: login.cookie })).status, 404);
    const reopened = await openDatabase(path);
    try { assert.deepEqual(await reopened.run(sql => sql.query('SELECT id FROM message_reports')), []); }
    finally { await reopened.onApplicationShutdown(); }
  } finally {
    await db.onApplicationShutdown();
  }
});

test('demo cleanup retains meetups and seeded members with meetup photos, and full reset clears them', async t => {
  const password = 'root-test-password';
  const { call, admin, path } = await rootFixture(t, password);
  const root = required((await call('/auth/login', { method: 'POST', body: { username: 'dylanh', password } })).cookie);
  const { cookie: peer } = await register(call, await invite(call, admin), 'demo-photo-peer');
  const { id: peerId } = (await call('/me', { cookie: peer })).data;
  const created = await call('/meetups', { method: 'POST', cookie: admin, body: {
    title: 'Seeded photo collection', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60,
  } });
  await setPhotoFixtureStart(path, created.data.id);
  const route = `/meetups/${created.data.id}` as const;
  const db = await openDatabase(path);
  try {
    await db.run(async sql => {
      await sql.query('UPDATE meetups SET is_seeded = 1, photos_open = 1 WHERE id = ?', [created.data.id]);
      await sql.query('UPDATE members SET is_seeded = 1 WHERE id = ?', [peerId]);
      await sql.query('DELETE FROM access_links WHERE used_by = ?', [peerId]);
    });
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).jpeg().toBuffer();
    const uploaded = await call(`${route}/photos`, { method: 'POST', cookie: peer, body: {
      clientId: 'keep', photo: bytes.toString('base64'), consent: true,
    } });
    assert.equal(uploaded.status, 201);
    const photoId = (uploaded.data as { id: number }).id;
    const cleanup = await call('/admin/database/remove-seeded', { method: 'POST', cookie: root, body: { currentPassword: password } });
    assert.equal(cleanup.status, 200);
    assert.deepEqual(cleanup.data.retained.meetups, [{ id: created.data.id, title: 'Seeded photo collection', reason: 'meetup photos' }]);
    assert.deepEqual(cleanup.data.retained.members, [{
      username: 'demo-photo-peer', reasons: ['meetup photos'], needsPasswordReset: false,
    }]);
    assert.equal((await call(`${route}/photos/${photoId}/image`, { cookie: peer })).status, 200);
    assert.equal((await call(`${route}/photos/${photoId}/report`, { method: 'POST', cookie: admin, body: {} })).status, 201);
    assert.equal((await call('/admin/database/reset', { method: 'POST', cookie: root, body: { currentPassword: password } })).status, 204);
    for (const table of ['meetup_photos', 'message_reports']) {
      assert.deepEqual(await db.run(sql => sql.query(`SELECT id FROM ${table}`)), []);
    }
  } finally {
    await db.onApplicationShutdown();
  }
});

test('message reports capture one authorized immutable snapshot and enforce reporter limits', async t => {
  const { call, admin } = await fixture(t);
  const peer = required((await register(call, await invite(call, admin), 'report-peer', 'Report Peer')).cookie);
  const outsider = required((await register(call, await invite(call, admin), 'report-outsider')).cookie);
  assert.equal((await call('/me', { method: 'PATCH', cookie: peer, body: { displayName: 'Report Peer' } })).status, 200);
  const dm = '/chat/dm/2/messages';
  const send = (clientId: string, body: string, replyToId?: number, photo?: string) =>
    call(dm, { method: 'POST', cookie: admin, body: { clientId, body, replyToId, photo } });
  const photo = (await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).jpeg().toBuffer()).toString('base64');
  const transparentPhoto = (await sharp({ create: { width: 2, height: 2, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } } })
    .webp().toBuffer()).toString('base64');
  const original = await send('report-unrelated', 'Unrelated quoted text');
  const selected = await send('report-selected', 'Selected text', original.data.id, transparentPhoto);
  const selectedPath = `${dm}/${selected.data.id}` as const;
  const image = await call(`/chat/photos/${selected.data.id}`, { cookie: peer });
  const report = (messageId: number, cookie: Session = peer, reason: unknown = 'Concern', path = '/chat/dm/1/messages') =>
    call(`${path}/${messageId}/report`, { method: 'POST', cookie, body: { reason } });
  const ownReport = await report(selected.data.id, admin, '', dm);
  assert.equal(ownReport.status, 400);
  assert.ok(ownReport.data && typeof ownReport.data === 'object' && 'message' in ownReport.data);
  assert.equal(ownReport.data.message, 'You cannot report your own messages.');
  assert.deepEqual((await call('/admin/reports', { cookie: admin })).data, []);
  assert.equal((await report(selected.data.id, outsider)).status, 404);
  assert.equal((await report(selected.data.id, peer, '', '/chat/crew/messages')).status, 404);
  assert.equal((await report(selected.data.id, peer, 'x'.repeat(1001))).status, 400);
  assert.equal((await call(`/chat/dm/1/messages/${selected.data.id}/report`, {
    method: 'POST', cookie: peer, body: { reason: '', body: 'Forged evidence' },
  })).status, 400);
  assert.equal((await call('/me/blocks/1', { method: 'PUT', cookie: peer, body: { ownerId: 2 } })).status, 204);
  const submitted = await report(selected.data.id);
  assert.equal(submitted.status, 201);
  assert.deepEqual((await report(selected.data.id, peer, 'Replacement')).data, submitted.data);
  assert.ok(submitted.data && typeof submitted.data === 'object' && 'id' in submitted.data);
  const reportPath = `/admin/reports/${submitted.data.id}`;
  assert.equal((await call('/admin/reports', { cookie: peer })).status, 403);
  for (const path of [reportPath, `${reportPath}/photo`]) {
    assert.equal((await call(path, { cookie: outsider })).status, 403);
  }
  assert.equal((await call(reportPath, { method: 'PATCH', cookie: peer })).status, 403);
  assert.equal((await call('/admin/members/3', { method: 'PATCH', cookie: admin, body: { isAdmin: true } })).status, 200);
  assert.equal((await call(`/chat/photos/${selected.data.id}`, { cookie: outsider })).status, 404);
  assert.equal((await call(`${reportPath}/photo`, { cookie: outsider })).status, 200);
  assert.equal((await call(`${reportPath}/photo`, { cookie: admin })).headers.get('content-type')?.split(';')[0], 'image/webp');
  const detail = (await call(reportPath, { cookie: admin })).data;
  assert.match(JSON.stringify(detail), /Selected text/);
  assert.match(JSON.stringify(detail), /Concern/);
  assert.doesNotMatch(JSON.stringify(detail), /Unrelated quoted text|replyTo|Replacement/);
  assert.deepEqual(imageBytes((await call(`${reportPath}/photo`, { cookie: admin })).data), imageBytes(image.data));
  assert.equal((await call(selectedPath, { method: 'DELETE', cookie: admin })).status, 200);
  assert.deepEqual((await call(reportPath, { cookie: admin })).data, detail);
  assert.deepEqual((await report(selected.data.id)).data, submitted.data);

  assert.equal((await call('/me/blocks/1', { method: 'DELETE', cookie: peer, body: { ownerId: 2 } })).status, 204);
  for (let i = 0; i < 10; i++) {
    const message = await send(`rate-${i}`, 'Reportable');
    assert.equal((await report(message.data.id, peer, '')).status, i < 9 ? 201 : 429);
  }
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await call(reportPath, { cookie: admin })).status, 200);
  assert.equal((await call('/admin/members/2', { method: 'PATCH', cookie: admin, body: { active: true } })).status, 200);
  const restored = await call('/auth/login', { method: 'POST', body: { username: 'report-peer', password: peerPassword } });
  assert.equal((await call('/me', { method: 'DELETE', cookie: restored.cookie, body: { currentPassword: peerPassword } })).status, 204);
  assert.equal((await call(reportPath, { method: 'PATCH', cookie: admin })).status, 204);
  assert.deepEqual(imageBytes((await call(`${reportPath}/photo`, { cookie: admin })).data), imageBytes(image.data));
  assert.match(JSON.stringify((await call('/admin/reports?status=resolved', { cookie: admin })).data), /Report Peer/);
});

test('demo cleanup and account deletion preserve report evidence until 90 days after submission', async t => {
  const submittedAt = Date.now();
  const clock = t.mock.method(Date, 'now', () => submittedAt);
  const { call, admin, path } = await fixture(t, { pausePush: true });
  const demoCredentials = { username: 'seeded-reporter', password: peerPassword };
  assert.equal((await call('/admin/members', {
    method: 'POST', cookie: admin, body: { ...demoCredentials, displayName: 'Demo Reporter' },
  })).status, 201);
  const seededReporter = required((await call('/auth/login', { method: 'POST', body: demoCredentials })).cookie);
  const sender = required((await register(call, await invite(call, admin), 'report-sender')).cookie);
  const dm = await call('/chat/dm/2/messages', { method: 'POST', cookie: sender, body: { body: 'Retained evidence', clientId: 'retained' } });
  assert.equal(dm.status, 201);
  const submitted = await call(`/chat/dm/3/messages/${dm.data.id}/report`, { method: 'POST', cookie: seededReporter, body: {} });
  assert.equal(submitted.status, 201);
  assert.ok(submitted.data && typeof submitted.data === 'object' && 'id' in submitted.data);
  const reportPath = `/admin/reports/${submitted.data.id}`;
  assert.equal((await call('/me', { method: 'DELETE', cookie: sender, body: { currentPassword: peerPassword } })).status, 204);
  const db = await openDatabase(path);
  try {
    await db.run(tx => tx.query('UPDATE members SET is_seeded = 1 WHERE id = 2'));
    const cleaned = await db.run(tx => tx.transaction(removeSeededData));
    assert.deepEqual(cleaned.retained.members, [{ username: 'seeded-reporter', reasons: ['message reports'], needsPasswordReset: false }]);
    assert.deepEqual(await db.run(tx => tx.query('SELECT sender_id, body FROM message_reports')),
      [{ sender_id: null, body: 'Retained evidence' }]);
  } finally { await db.onApplicationShutdown(); }

  clock.mock.mockImplementation(() => submittedAt + 90 * day - 1);
  const login = () => call('/auth/login', { method: 'POST', body: adminCredentials });
  const before = await login();
  assert.equal((await call(reportPath, { cookie: before.cookie })).status, 200);
  clock.mock.mockImplementation(() => submittedAt + 90 * day);
  assert.equal((await call(reportPath, { cookie: before.cookie })).status, 404);
  assert.deepEqual((await call('/admin/reports', { cookie: before.cookie })).data, []);
  assert.equal((await call(reportPath, { method: 'PATCH', cookie: before.cookie })).status, 404);
  const reopened = await openDatabase(path);
  try {
    assert.deepEqual(await reopened.run(tx => tx.query('SELECT id FROM message_reports')), []);
  } finally { await reopened.onApplicationShutdown(); }
});

test('one-time exceptions persist independently, stay private, and expire from storage', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-03-09T07:30:00.000Z') });
  const { call, admin, path } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'exception-peer')).cookie;
  const window = { start: '2026-03-09T07:00:00.000Z', end: '2026-03-12T09:00:00.000Z' };
  const created = await call('/me/availability-exceptions', { method: 'POST', cookie: peer, body: window });
  assert.equal(created.status, 201);
  assert.deepEqual(await call('/me/availability-exceptions', { cookie: admin }).then(r => r.data), []);
  const list = (await call('/me/availability-exceptions', { cookie: peer })).data as { id: number; start: string; end: string }[];
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { id: list[0].id, ...window });
  assert.equal((await call(`/me/availability-exceptions/${list[0].id}`, { method: 'DELETE', cookie: admin })).status, 404);
  assert.equal((await call('/me/availability', { method: 'PUT', cookie: peer, body: { windows: [], weekly: [] } })).status, 204);
  assert.deepEqual((await call('/me/availability-exceptions', { cookie: peer })).data, list);
  for (const body of [{ start: window.end, end: window.start }, { start: window.end, end: window.end },
    { start: 'invalid', end: window.end }, { start: '2026-03-01T01:00Z', end: '2026-03-02T01:00Z' }]) {
    assert.equal((await call('/me/availability-exceptions', { method: 'POST', cookie: peer, body })).status, 400);
  }
  assert.equal((await call(`/me/availability-exceptions/${list[0].id}`, { method: 'DELETE', cookie: peer })).status, 204);
  assert.deepEqual((await call('/me/availability-exceptions', { cookie: peer })).data, []);
  await call('/me/availability-exceptions', { method: 'POST', cookie: peer, body: window });
  t.mock.timers.setTime(Date.parse(window.end));
  assert.deepEqual((await call('/me/availability-exceptions', { cookie: peer })).data, []);
  const database = await openDatabase(path);
  try {
    assert.deepEqual(await database.run(db => db.query('SELECT * FROM member_availability_exceptions')), []);
  } finally {
    await database.onApplicationShutdown();
  }
});

test('one-time exceptions subtract weekly and specific hours for chat, suggestions, and proposal fits', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-03-09T08:00:00.000Z') });
  const { call, admin, path } = await fixture(t);
  const peer = (await register(call, await invite(call, admin), 'unblocked-peer')).cookie;
  const hours = {
    windows: [{ start: '2026-03-09T09:00:00.000Z', end: '2026-03-09T18:00:00.000Z' }],
    weekly: [{ days: [1], start: '09:00', end: '17:00', exceptions: [] }], homeTimeZone: 'UTC',
  };
  for (const cookie of [admin, peer]) {
    assert.equal((await call('/me/availability', { method: 'PUT', cookie, body: hours })).status, 204);
    await call('/me', { method: 'PATCH', cookie, body: { shareChat: true } });
  }
  for (const [start, end] of [['10:00', '11:00'], ['10:30', '12:00']]) {
    assert.equal((await call('/me/availability-exceptions', { method: 'POST', cookie: admin,
      body: { start: `2026-03-09T${start}:00.000Z`, end: `2026-03-09T${end}:00.000Z` } })).status, 201);
  }
  const { activeAvailability, availableMembers, fullDurationMembers, meetupSuggestions }:
    typeof import('../src/availability.js') = require('../dist/availability.js');
  const database = await openDatabase(path);
  try {
    await database.run(async db => {
      const members = await db.query<{ id: number; weekly_availability: string; home_time_zone: string }[]>(
        'SELECT id, weekly_availability, home_time_zone FROM members ORDER BY id');
      const bounds = { start: Date.parse('2026-03-09T09:00Z'), end: Date.parse('2026-03-09T18:00Z') };
      const schedules = await activeAvailability(db, members, bounds);
      const range = (start: string, end: string) => ({ start: Date.parse(`2026-03-09T${start}Z`), end: Date.parse(`2026-03-09T${end}Z`) });
      assert.deepEqual([...availableMembers(schedules, range('10:00', '12:00'))], [2]);
      for (const window of [range('09:00', '10:00'), range('12:00', '18:00')]) {
        assert.deepEqual([...fullDurationMembers(schedules, window)], [1, 2]);
      }
      assert.deepEqual([...fullDurationMembers(schedules, range('09:00', '18:00'))], [2]);
      assert.deepEqual([...availableMembers(schedules, range('10:00', '10:00'))], []);
      const proposals = [range('09:00', '10:00'), range('10:00', '11:00'), range('12:00', '18:00')]
        .map((window, id) => ({ ...window, id }));
      assert.deepEqual([...await proposalScheduleFits(db, members[0], proposals)], [[0, true], [1, false], [2, true]]);
      const suggestions = await meetupSuggestions(schedules, bounds, 1, 60 * minute, Date.now(), 2);
      assert.deepEqual(suggestions.map(suggestion => suggestion.start), [
        '2026-03-09T09:00:00.000Z', '2026-03-09T12:00:00.000Z', '2026-03-09T13:00:00.000Z',
      ]);
      // Reusing the original schedules must not lose or extend windows during subtraction.
      assert.deepEqual([...fullDurationMembers(schedules, range('09:00', '10:00'))], [1, 2]);
    });
  } finally {
    await database.onApplicationShutdown();
  }
  t.mock.timers.setTime(Date.parse('2026-03-09T10:30Z'));
  const crew = (await call('/crew', { cookie: peer })).data;
  assert.equal(required(crew.find(member => member.id === 1)).availableToChat, false);
  assert.equal(required(crew.find(member => member.id === 2)).availableToChat, true);
});

test('one-time exceptions are pruned on startup and every minute without deleting future ranges', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: new Date('2026-03-09T08:00:00.000Z') });
  const directory = await mkdtemp(join(tmpdir(), 'virtue-exception-cleanup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'crew.sqlite');
  const first = await openDatabase(path);
  const now = Date.now();
  try {
    await first.run(async db => {
      await db.query("INSERT INTO members(username, display_name, password_hash) VALUES ('cleanup', 'Cleanup', '')");
      await db.query('INSERT INTO member_availability_exceptions(member_id, start, end) VALUES (1, ?, ?), (1, ?, ?)',
        [now - 1000, now, now, now + 120_000]);
    });
  } finally {
    await first.onApplicationShutdown();
  }
  const reopened = await openDatabase(path);
  try {
    assert.deepEqual(await reopened.run(db => db.query('SELECT start, end FROM member_availability_exceptions')),
      [{ start: now, end: now + 120_000 }]);
    reopened.onApplicationBootstrap();
    await reopened.run(db => db.query('INSERT INTO member_availability_exceptions(member_id, start, end) VALUES (1, ?, ?)',
      [now, now + 60_000]));
    t.mock.timers.tick(60_000);
    assert.deepEqual(await reopened.run(db => db.query('SELECT start, end FROM member_availability_exceptions')),
      [{ start: now, end: now + 120_000 }]);
    await reopened.run(db => db.query('DELETE FROM members WHERE id = 1'));
    assert.deepEqual(await reopened.run(db => db.query('SELECT * FROM member_availability_exceptions')), []);
  } finally {
    await reopened.onApplicationShutdown();
  }
});
