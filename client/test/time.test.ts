import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays, canonicalTimeZone, dateRange, deviceTimeZone, localTimestamp, meetupDate, meetupDateTime, meetupHours, relativeTime, shortDate, sobrietyDuration, timeZoneOptions, zonedInput, zonedInstants } from '../src/time.ts';

test('sobriety duration shows only positive calendar units in order', () => {
  const today = new Date(2026, 6, 20, 12);
  assert.deepEqual(sobrietyDuration('2023-04-12', today), [['year', 3], ['month', 3], ['day', 8]]);
  assert.deepEqual(sobrietyDuration('2025-07-20', today), [['year', 1]]);
  assert.deepEqual(sobrietyDuration('2025-07-19', today), [['year', 1], ['day', 1]]);
  assert.deepEqual(sobrietyDuration('2026-07-04', today), [['day', 16]]);
  assert.deepEqual(sobrietyDuration('2026-07-20', today), []);
  assert.deepEqual(sobrietyDuration('2026-07-21', today), []);
});

test('sobriety anniversaries clamp to shorter months and retain the original day later', () => {
  assert.deepEqual(sobrietyDuration('2025-01-31', new Date(2025, 1, 28, 12)), [['month', 1]]);
  assert.deepEqual(sobrietyDuration('2025-01-31', new Date(2025, 2, 31, 12)), [['month', 2]]);
  assert.deepEqual(sobrietyDuration('2024-02-29', new Date(2025, 1, 27, 12)), [['month', 11], ['day', 29]]);
  assert.deepEqual(sobrietyDuration('2024-02-29', new Date(2025, 1, 28, 12)), [['year', 1]]);
  assert.deepEqual(sobrietyDuration('2024-02-29', new Date(2028, 1, 29, 12)), [['year', 4]]);
});

const pacificZone = 'America/Los_Angeles';
const easternZone = 'America/New_York';

test('sobriety duration uses the device date and counts across a spring clock change', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = pacificZone;
    assert.deepEqual(sobrietyDuration('2026-03-07', new Date('2026-03-10T02:00:00Z')), [['day', 2]]);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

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

test('meetup preview date ranges can show short weekdays and omit current year', () => {
  const now = new Date('2026-07-20T12:00:00Z');
  assert.equal(dateRange('2026-12-06', '2026-12-06', { now }), 'Dec 6');
  assert.equal(dateRange('2026-12-06', '2026-12-06', { showWeekday: true, now }), 'Sun, Dec 6');
  assert.match(dateRange('2026-12-06', '2026-12-07', { showWeekday: true, now }), /^Sun, Dec 6.*Mon, Dec 7/);
  assert.equal(dateRange('2027-07-01', '2027-07-01', { now }), 'Jul 1, 2027');
  assert.equal(dateRange('2027-01-02', '2027-01-02', { now: new Date('2026-12-31T20:00:00Z') }), 'Jan 2');
  assert.equal(dateRange('2026-12-30', '2027-01-02', { now: new Date('2026-12-23T12:00:00Z') }), 'Dec 30 – Jan 2');
  assert.equal(dateRange('2026-12-30', '2027-01-02', { showWeekday: true, now: new Date('2026-12-23T12:00:00Z') }), 'Wed, Dec 30 – Sat, Jan 2');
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

test('meetupDateTime omits current year and matching zone, and keeps them when they differ', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = pacificZone;
    const nye = new Date('2026-12-31T20:00:00Z');
    const jan2 = '2027-01-02T18:00:00Z';
    assert.equal(meetupDateTime(jan2, { planningTimeZone: pacificZone, now: nye }), 'Sat, Jan 2 · 10:00 AM');
    assert.equal(meetupDateTime(jan2, { planningTimeZone: easternZone, now: nye }), 'Sat, Jan 2 · 10:00 AM PST');
    assert.equal(meetupDateTime('2028-01-02T18:00:00Z', { planningTimeZone: pacificZone, now: nye }), 'Sun, Jan 2, 2028 · 10:00 AM');
    assert.equal(meetupDateTime('2026-06-15T17:00:00Z', { planningTimeZone: pacificZone, now: new Date('2027-01-02T18:00:00Z') }), 'Mon, Jun 15, 2026 · 10:00 AM');
    assert.equal(meetupDateTime('2027-07-04T17:00:00Z', { planningTimeZone: pacificZone, now: nye }), 'Sun, Jul 4, 2027 · 10:00 AM');
    assert.equal(meetupDateTime(jan2, { timeZone: easternZone, planningTimeZone: easternZone, now: nye }), 'Sat, Jan 2 · 1:00 PM EST');
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('shortDate omits year for current year and next six months around New Year', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = pacificZone;
    const nye = new Date('2026-12-31T20:00:00Z');
    assert.equal(shortDate('2026-12-12', { now: nye }), 'Dec 12');
    assert.equal(shortDate('2027-01-02', { now: nye }), 'Jan 2');
    assert.equal(shortDate('2027-01-02', { showWeekday: true, now: nye }), 'Sat, Jan 2');
    assert.equal(shortDate('2027-07-01', { now: nye }), 'Jul 1, 2027');
    assert.equal(shortDate('2025-12-12', { now: nye }), 'Dec 12, 2025');
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('relativeTime formats each step from Just now to calendar date', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = pacificZone;
    const now = new Date('2026-12-23T22:00:00Z'); // 2:00 PM PST
    assert.equal(relativeTime('2026-12-23T22:00:05Z', now), 'Just now');
    assert.equal(relativeTime('2026-12-23T22:00:59Z', now), 'Just now');
    assert.equal(relativeTime('2026-12-23T21:59:30Z', now), 'Just now');
    assert.equal(relativeTime('2026-12-23T21:48:00Z', now), '12 min ago');
    assert.equal(relativeTime('2026-12-23T19:00:00Z', now), '3 hr ago');
    assert.equal(relativeTime('2026-12-22T20:00:00Z', now), 'Yesterday');
    assert.equal(relativeTime('2026-12-12T20:00:00Z', now), 'Dec 12');
    assert.equal(relativeTime('2025-12-12T20:00:00Z', now), 'Dec 12, 2025');
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('meetupHours omits matching zone and shows both zones across clock changes', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = pacificZone;
    assert.match(meetupHours('2026-12-06T18:00:00Z', '2026-12-06T19:00:00Z'), /^10:00\s–\s11:00\sAM$/);
    assert.match(
      meetupHours('2026-12-06T18:00:00Z', '2026-12-06T19:00:00Z', pacificZone, { planningTimeZone: easternZone }),
      /^10:00\s–\s11:00\sAM PST$/,
    );
    // Spring forward: 2026-03-08 01:30 PST (09:30Z) to 03:30 PDT (10:30Z)
    assert.equal(
      meetupHours('2026-03-08T09:30:00Z', '2026-03-08T10:30:00Z', pacificZone),
      '1:30 AM PST – 3:30 AM PDT',
    );
    // Fall back: 2026-11-01 01:30 PDT (08:30Z) to 01:30 PST (09:30Z)
    assert.equal(
      meetupHours('2026-11-01T08:30:00Z', '2026-11-01T09:30:00Z', pacificZone),
      '1:30 AM PDT – 1:30 AM PST',
    );
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('time zone choices put common United States zones first by plain name and list each zone once', () => {
  const { common, other } = timeZoneOptions('America/Phoenix');
  assert.deepEqual(common.map(({ label }) => label), ['Eastern', 'Central', 'Mountain', 'Arizona', 'Pacific', 'Alaska', 'Hawaii']);
  assert.deepEqual(common.find(({ label }) => label === 'Arizona'), { value: 'America/Phoenix', label: 'Arizona' });
  const values = [...common, ...other].map(({ value }) => value);
  assert.equal(new Set(values.map(canonicalTimeZone)).size, values.length);
  assert.ok(other.some(({ value }) => value === 'UTC'));
});

test('a saved time zone keeps its saved value under an older name or outside the United States', () => {
  for (const [saved, label] of [['US/Pacific', 'Pacific'], ['US/Arizona', 'Arizona'], ['US/Hawaii', 'Hawaii']]) {
    const { common, other } = timeZoneOptions(saved);
    assert.equal(common.find(option => option.label === label)?.value, saved);
    assert.equal([...common, ...other].filter(({ value }) => canonicalTimeZone(value) === canonicalTimeZone(saved)).length, 1);
  }
  for (const saved of ['America/Indianapolis', 'America/Indiana/Indianapolis', 'Europe/London', 'Asia/Kolkata']) {
    const { common, other } = timeZoneOptions(saved);
    assert.deepEqual([...common, ...other].filter(({ value }) => canonicalTimeZone(value) === canonicalTimeZone(saved)),
      [{ value: saved, label: saved }]);
  }
});

test('a device that reports an older zone name adds no duplicate', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'US/Pacific';
    const { common, other } = timeZoneOptions('America/Chicago');
    assert.deepEqual([...common, ...other].filter(({ value }) => canonicalTimeZone(value) === 'America/Los_Angeles'),
      [{ value: 'America/Los_Angeles', label: 'Pacific' }]);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

const zoneValues = (selected: string) => {
  const { common, other } = timeZoneOptions(selected);
  return [...common, ...other].map(({ value }) => value);
};

test('a saved time zone this engine does not know stays listed and selected', () => {
  const { common, other } = timeZoneOptions('Mars/Olympus_Mons');
  assert.deepEqual(other.find(({ value }) => value === 'Mars/Olympus_Mons'), { value: 'Mars/Olympus_Mons', label: 'Mars/Olympus_Mons' });
  assert.equal(common.length, 7);
  assert.equal(canonicalTimeZone('Mars/Olympus_Mons'), 'Mars/Olympus_Mons');
});

test('a device without a usable time zone falls back to UTC', t => {
  const Real = Intl.DateTimeFormat;
  for (const reported of [undefined, 'Etc/Unknown']) {
    const mocked = t.mock.method(Intl, 'DateTimeFormat', function (locale?: string, options?: Intl.DateTimeFormatOptions) {
      return options ? new Real(locale, options) : { resolvedOptions: () => ({ timeZone: reported }) };
    });
    assert.equal(deviceTimeZone(), 'UTC');
    mocked.mock.restore();
  }
});

test('an older United States name replaces its zone instead of adding a second choice', () => {
  const baseline = zoneValues('America/Los_Angeles').length;
  for (const saved of ['US/Pacific', 'PST8PDT', 'EST5EDT', 'CST6CDT', 'MST7MDT', 'MST', 'HST', 'Navajo', 'US/East-Indiana']) {
    const values = zoneValues(saved);
    assert.equal(values.length, baseline, saved);
    assert.ok(values.includes(saved), saved);
  }
});

test('engines that keep older names list each renamed zone once', t => {
  const Real = Intl.DateTimeFormat;
  // Safari and Firefox can report a link name as it was given.
  t.mock.method(Intl, 'DateTimeFormat', function (locale?: string, options?: Intl.DateTimeFormatOptions) {
    return options?.timeZone ? { resolvedOptions: () => ({ timeZone: options.timeZone }) } : new Real(locale, options);
  });
  const baseline = zoneValues('America/Los_Angeles').length;
  for (const saved of ['Asia/Kolkata', 'Asia/Calcutta', 'Europe/Kyiv', 'Europe/Kiev', 'Etc/UTC', 'GMT', 'Etc/GMT', 'UTC',
    'Asia/Saigon', 'Asia/Ho_Chi_Minh', 'Asia/Katmandu', 'Asia/Kathmandu', 'Asia/Rangoon', 'Asia/Yangon',
    'America/Godthab', 'America/Nuuk', 'America/Buenos_Aires', 'America/Argentina/Buenos_Aires',
    'America/Indiana/Indianapolis', 'America/Indianapolis', 'US/Pacific', 'PST8PDT']) {
    const values = zoneValues(saved);
    assert.equal(values.length, baseline, saved);
    assert.ok(values.includes(saved), saved);
  }
});
