import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays, dateRange, localTimestamp, meetupDate, meetupHours, zonedInput, zonedInstants } from '../src/time.ts';

const pacificZone = 'America/Los_Angeles';
const easternZone = 'America/New_York';

test('local displays follow device zone changes without reloading the app', () => {
  const previous = process.env.TZ;
  try {
    const start = '2027-01-01T20:00:00Z';
    process.env.TZ = pacificZone;
    assert.equal(zonedInput(start).time, '12:00');
    assert.match(localTimestamp(start, { showWeekday: true }), /^Fri, Jan 1, 2027, 12:00 PM /);
    process.env.TZ = 'Asia/Tokyo';
    assert.deepEqual(zonedInput(start), { date: '2027-01-02', time: '05:00' });
    assert.match(localTimestamp(start), /^Jan 2, 2027, 5:00 AM /);
    assert.match(localTimestamp(start, { showWeekday: true }), /^Sat, Jan 2, 2027, 5:00 AM /);
    assert.match(meetupDate(start), /January 2/);
    assert.match(meetupHours(start, '2027-01-01T21:00:00Z'), /5:00.*6:00/);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('Las Vegas wall times map to UTC regardless of the browser time zone', () => {
  assert.deepEqual(zonedInstants('2026-08-02', '09:17', pacificZone), ['2026-08-02T16:17:00.000Z']);
  assert.deepEqual(zonedInstants('2026-12-06', '23:30', pacificZone), ['2026-12-07T07:30:00.000Z']);
  assert.deepEqual(zonedInput('2026-12-07T07:30:00.000Z', pacificZone), { date: '2026-12-06', time: '23:30' });
  assert.deepEqual(zonedInput('2026-12-07T07:30:00.000Z', easternZone), { date: '2026-12-07', time: '02:30' });
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.deepEqual(zonedInstants('2026-02-30', '09:00', pacificZone), []);
});

test('meetup preview date ranges can show short weekdays', () => {
  assert.equal(dateRange('2026-12-06', '2026-12-06'), 'Dec 6, 2026');
  assert.equal(dateRange('2026-12-06', '2026-12-06', { showWeekday: true }), 'Sun, Dec 6, 2026');
  assert.match(dateRange('2026-12-06', '2026-12-07', { showWeekday: true }), /^Sun, Dec 6.*Mon, Dec 7/);
});

test('spring gaps and autumn repeats are represented explicitly', () => {
  assert.deepEqual(zonedInstants('2026-03-08', '02:30', pacificZone), []);
  assert.deepEqual(zonedInstants('2026-10-04', '02:15', 'Australia/Lord_Howe'), []);
  const repeated = ['2026-11-01T08:30:00.000Z', '2026-11-01T09:30:00.000Z'];
  assert.deepEqual(zonedInstants('2026-11-01', '01:30', pacificZone), repeated);
  for (const instant of repeated) {
    assert.deepEqual(zonedInput(instant, pacificZone), { date: '2026-11-01', time: '01:30' });
  }
});

test('a chat timestamp can omit the device zone without changing the wall time', () => {
  const instant = '2026-11-15T07:30:00Z';
  assert.ok(localTimestamp(instant).startsWith(localTimestamp(instant, { showZone: false }) + ' '));
});
