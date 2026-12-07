const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { test }: typeof import('node:test') = require('node:test');
const { openDatabase }: typeof import('../src/database.js') = require('../dist/database.js');

test('weekly refill keeps local time and skips canceled, elapsed, stopped and inactive dates', async () => {
  const database = await openDatabase(':memory:');
  try {
    await database.run(async db => {
      const columns = await db.query<{ name: string }[]>('PRAGMA table_info(meetups)');
      assert.ok(columns.some(column => column.name === 'series_ordinal'), 'Meetups store immutable weekly ordinals');
      const { refillSeries } = require('../dist/meetup-series.js');
      await db.query("INSERT INTO members(id, username, display_name, password_hash) VALUES (1, 'weekly', 'Weekly', '')");
      await db.query(`INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id)
        VALUES ('Legacy', '2027-03-07', '2027-03-07', 60, 1)`);
      assert.deepEqual(await db.query("SELECT series_id, series_ordinal FROM meetups WHERE title = 'Legacy'"),
        [{ series_id: null, series_ordinal: null }]);
      await db.query(`INSERT INTO meetup_series(id, organizer_id, creation_key, creation_hash, title, planning_time_zone,
        duration_minutes, meetup_type, first_date, anchor_wall)
        VALUES (1, 1, 'key', 'hash', 'Weekly', 'America/Los_Angeles', 60, 'inPerson', '2027-03-07', ?)`,
      [Date.parse('2027-03-07T09:00:00Z')]);
      const rows = () => db.query<{ series_ordinal: number; proposed_start: number }[]>(
        'SELECT series_ordinal, proposed_start FROM meetups WHERE series_id = 1 ORDER BY series_ordinal');
      await refillSeries(db, Date.parse('2027-03-01T00:00:00Z'));
      const initial = await rows();
      assert.equal(initial.length, 8);
      assert.deepEqual(initial.slice(0, 2).map(row => new Date(row.proposed_start).toISOString()),
        ['2027-03-07T17:00:00.000Z', '2027-03-14T16:00:00.000Z']);
      await assert.rejects(db.query('UPDATE meetups SET series_ordinal = 0 WHERE series_id = 1 AND series_ordinal = 1'));
      await db.query('DELETE FROM meetups WHERE series_id = 1 AND series_ordinal = 1');
      await refillSeries(db, Date.parse('2027-03-02T00:00:00Z'));
      assert.deepEqual((await rows()).map(row => row.series_ordinal), [0, 2, 3, 4, 5, 6, 7]);
      await refillSeries(db, Date.parse('2037-05-01T00:00:00Z'));
      const resumed = await rows();
      assert.equal(resumed.length, 15);
      assert.ok(resumed[7].series_ordinal > 500);
      await db.query('UPDATE members SET active = 0 WHERE id = 1');
      await refillSeries(db, Date.parse('2038-05-01T00:00:00Z'));
      assert.deepEqual(await rows(), resumed);
      await db.query('UPDATE members SET active = 1 WHERE id = 1');
      await db.query('UPDATE meetup_series SET stop_before_ordinal = next_ordinal WHERE id = 1');
      await refillSeries(db, Date.parse('2038-05-01T00:00:00Z'));
      assert.deepEqual(await rows(), resumed);
    });
  } finally {
    await database.onApplicationShutdown();
  }
});

test('weekly refill rolls back the entire failed batch and still processes other series', async t => {
  const database = await openDatabase(':memory:');
  try {
    await database.run(async db => {
      const { refillSeries }: typeof import('../src/meetup-series.js') = require('../dist/meetup-series.js');
      await db.query("INSERT INTO members(id, username, display_name, password_hash) VALUES (1, 'weekly', 'Weekly', '')");
      await db.query(`INSERT INTO meetup_series(id, organizer_id, creation_key, creation_hash, title, planning_time_zone,
        duration_minutes, meetup_type, first_date, anchor_wall) VALUES
        (1, 1, 'a', 'a', 'First', 'UTC', 60, 'inPerson', '2027-03-07', ?),
        (2, 1, 'b', 'b', 'Second', 'UTC', 60, 'inPerson', '2027-03-07', ?)`,
      [Date.parse('2027-03-07T09:00:00Z'), Date.parse('2027-03-07T10:00:00Z')]);
      await db.query(`CREATE TRIGGER fail_refill BEFORE INSERT ON meetups WHEN NEW.series_id = 1 AND NEW.series_ordinal = 3
        BEGIN SELECT RAISE(ABORT, 'test refill failure'); END`);
      const logged = t.mock.method(console, 'error', () => {});
      const now = Date.parse('2027-03-01T00:00:00Z');
      assert.equal((await refillSeries(db, now)).length, 8);
      assert.equal(logged.mock.callCount(), 1);
      const counts = () => db.query(`SELECT id, next_ordinal, (SELECT COUNT(*) FROM meetups m WHERE m.series_id = s.id) AS count
        FROM meetup_series s ORDER BY id`);
      assert.deepEqual(await counts(), [{ id: 1, next_ordinal: 0, count: 0 }, { id: 2, next_ordinal: 8, count: 8 }]);
      await db.query('DROP TRIGGER fail_refill');
      assert.equal((await refillSeries(db, now)).length, 8);
      assert.equal((await refillSeries(db, now)).length, 0);
      assert.deepEqual(await counts(), [{ id: 1, next_ordinal: 8, count: 8 }, { id: 2, next_ordinal: 8, count: 8 }]);
    });
  } finally {
    await database.onApplicationShutdown();
  }
});

test('weekly slots resolve gaps and overlaps, keep elapsed duration and include the end date', async () => {
  const database = await openDatabase(':memory:');
  try {
    await database.run(async db => {
      const columns = await db.query<{ name: string }[]>('PRAGMA table_info(meetups)');
      assert.ok(columns.some(column => column.name === 'series_adjusted'), 'Gap adjustments are visible on meetups');
      const { seriesSlot } = require('../dist/meetup-series.js');
      const template = {
        anchor_wall: Date.parse('2027-09-26T02:15:00Z'), anchor_ordinal: 0,
        planning_time_zone: 'Australia/Lord_Howe', duration_minutes: 90, end_date: '2027-10-03',
      };
      const gap = seriesSlot(template, 1);
      assert.equal(new Date(gap.start).toISOString(), '2027-10-02T15:45:00.000Z');
      assert.equal(gap.end - gap.start, 90 * 60_000);
      assert.equal(gap.adjusted, true);
      assert.equal(seriesSlot(template, 2), null);
      const overlap = seriesSlot({
        ...template, anchor_wall: Date.parse('2027-11-07T01:30:00Z'),
        planning_time_zone: 'America/Los_Angeles', end_date: null,
      }, 0);
      assert.equal(new Date(overlap.start).toISOString(), '2027-11-07T08:30:00.000Z');
    });
  } finally {
    await database.onApplicationShutdown();
  }
});

test('daily slots keep local time through the DST gap and use the full eight-week horizon', () => {
  const { upcomingSlots, isUngeneratedSlot } = require('../dist/meetup-series.js');
  const rule = {
    frequency: 'daily', anchor_wall: Date.parse('2027-03-13T02:30:00Z'), anchor_ordinal: 0,
    first_date: '2027-03-13', next_ordinal: 0, stop_before_ordinal: null,
    planning_time_zone: 'America/Los_Angeles', duration_minutes: 60, end_date: null,
  };
  const now = Date.parse('2027-03-12T00:00:00Z');
  const { slots, nextOrdinal } = upcomingSlots(rule, now);
  assert.equal(slots.length, 56);
  assert.equal(nextOrdinal, 56);
  assert.deepEqual(slots.slice(0, 3).map((slot: { start: number }) => new Date(slot.start).toISOString()), [
    '2027-03-13T10:30:00.000Z', '2027-03-14T10:30:00.000Z', '2027-03-15T09:30:00.000Z',
  ]);
  assert.equal(slots[1].adjusted, true);
  assert.equal(upcomingSlots({ ...rule, end_date: '2027-03-15' }, now).slots.length, 3);
  assert.equal(isUngeneratedSlot({ ...rule, next_ordinal: 56 }, Date.parse('2027-05-08T09:30:00Z')), true);
});
