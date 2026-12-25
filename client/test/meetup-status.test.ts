import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareMeetupDates, groupMeetupsByWeek, matchesMeetupFilter, meetupDay, meetupStatusChip, meetupTimeLine,
  type MeetupStatusSource,
} from '../src/meetup-status.ts';

process.env.TZ = 'America/Los_Angeles';
const zone = 'America/Los_Angeles';
const viewer = 7;
// Tuesday, December 29, 2026 at noon Pacific.
const now = Date.parse('2026-12-29T20:00:00Z');
const meetup = (values: Partial<MeetupStatusSource> = {}): MeetupStatusSource => ({
  startDate: '2027-01-02', endDate: '2027-01-02', durationMinutes: 60, planningTimeZone: zone, organizerId: 1,
  meetupType: 'inPerson', confirmedStart: null, proposedStart: null, rsvp: null, ...values,
});
const label = (values: Partial<MeetupStatusSource>, at = now) => meetupStatusChip(meetup(values), at, viewer).label;
const tone = (values: Partial<MeetupStatusSource>) => meetupStatusChip(meetup(values), now, viewer).tone;
const underWay = '2026-12-29T19:30:00Z';
const ahead = '2027-01-02T18:00:00Z';

test('a meetup in the past keeps its history label', () => {
  assert.equal(label({ confirmedStart: '2026-12-28T18:00:00Z', rsvp: 'yes' }), 'Completed');
  assert.equal(label({ proposedStart: '2026-12-28T18:00:00Z' }), 'Proposal Time Passed');
  assert.equal(label({ startDate: '2026-12-28', endDate: '2026-12-28', organizerId: viewer }), 'Expired');
});

test('a started meetup says whether it was confirmed, even with no reply', () => {
  assert.equal(label({ confirmedStart: underWay }), 'Happening now');
  assert.equal(label({ confirmedStart: underWay, rsvp: 'yes' }), 'Happening now');
  assert.equal(label({ proposedStart: underWay }), 'Proposal time passed');
  // The moment of the start already counts as started.
  assert.equal(label({ confirmedStart: new Date(now).toISOString() }), 'Happening now');
});

test('a meetup with no time says what it still needs from the viewer', () => {
  assert.equal(label({ organizerId: viewer, freeTimeCounted: false }), 'Pick a time');
  assert.equal(label({ organizerId: viewer, freeTimeCounted: true, rsvp: 'yes' }), 'Pick a time');
  assert.equal(label({ freeTimeCounted: true }), 'Finding a time');
  assert.equal(label({ freeTimeCounted: false }), 'Add free time');
  assert.equal(label({}), 'Add free time');
});

test('a meetup with a time says where the viewer stands', () => {
  assert.equal(label({ proposedStart: ahead }), 'Reply needed');
  assert.equal(label({ confirmedStart: ahead, organizerId: viewer }), 'Reply needed');
  assert.equal(label({ proposedStart: ahead, rsvp: 'yes' }), 'Going');
  assert.equal(label({ proposedStart: ahead, rsvp: 'maybe' }), 'Maybe');
  assert.equal(label({ confirmedStart: ahead, rsvp: 'no' }), 'Can’t make it');
});

test('the chip’s tone marks what needs the viewer, what they are part of, and what waits', () => {
  assert.equal(tone({ organizerId: viewer }), 'need');
  assert.equal(tone({ proposedStart: ahead }), 'need');
  assert.equal(tone({ confirmedStart: underWay }), 'go');
  assert.equal(tone({ proposedStart: ahead, rsvp: 'yes' }), 'go');
  assert.equal(tone({ proposedStart: ahead, rsvp: 'maybe' }), 'go');
  assert.equal(tone({ proposedStart: ahead, rsvp: 'no' }), 'wait');
  assert.equal(tone({ proposedStart: underWay }), 'wait');
  assert.equal(tone({ freeTimeCounted: true }), 'wait');
  assert.equal(tone({ freeTimeCounted: false }), 'wait');
  assert.equal(tone({ confirmedStart: '2026-12-28T18:00:00Z' }), 'wait');
});

test('a meetup dated in another time zone expires by its own calendar', () => {
  const tokyo = { startDate: '2026-12-29', endDate: '2026-12-29', planningTimeZone: 'Asia/Tokyo', freeTimeCounted: true };
  // It is already December 30 in Tokyo.
  assert.equal(label(tokyo), 'Expired');
  assert.equal(label({ ...tokyo, planningTimeZone: zone }), 'Finding a time');
});

test('the filters count replies still owed and Yes or Maybe answers', () => {
  const matching = (filter: 'all' | 'replyNeeded' | 'going', values: Partial<MeetupStatusSource>) =>
    matchesMeetupFilter(meetup(values), filter, now);
  assert.equal(matching('replyNeeded', { proposedStart: ahead }), true);
  assert.equal(matching('replyNeeded', { confirmedStart: ahead }), true);
  assert.equal(matching('replyNeeded', { proposedStart: ahead, rsvp: 'no' }), false);
  assert.equal(matching('replyNeeded', { confirmedStart: underWay }), false);
  assert.equal(matching('replyNeeded', {}), false);
  assert.equal(matching('going', { proposedStart: ahead, rsvp: 'yes' }), true);
  assert.equal(matching('going', { confirmedStart: underWay, rsvp: 'maybe' }), true);
  assert.equal(matching('going', { proposedStart: underWay, rsvp: 'yes' }), false);
  assert.equal(matching('going', { confirmedStart: ahead, rsvp: 'no' }), false);
  // An organizer's implicit Yes means nothing before there is a time.
  assert.equal(matching('going', { rsvp: 'yes' }), false);
  assert.equal(matching('all', {}), true);
});

test('This Week covers seven days counting today, and Later the rest', () => {
  const on = (date: string) => meetup({ startDate: date, endDate: date });
  const lastDayLate = meetup({ confirmedStart: '2027-01-05T07:30:00Z' }); // January 4, 11:30 PM
  const nextDayEarly = meetup({ confirmedStart: '2027-01-05T08:00:00Z' }); // January 5, midnight
  const running = meetup({ startDate: '2026-12-20', endDate: '2027-01-20' });
  const { thisWeek, later } = groupMeetupsByWeek(
    [running, on('2026-12-29'), on('2027-01-04'), lastDayLate, on('2027-01-05'), nextDayEarly], now, zone);
  assert.deepEqual(thisWeek, [running, on('2026-12-29'), on('2027-01-04'), lastDayLate]);
  assert.deepEqual(later, [on('2027-01-05'), nextDayEarly]);
});

test('one meetup can fall in This Week for one viewer and Later for another', () => {
  // January 4 at 11:30 PM in Los Angeles is January 5 in New York.
  const edge = meetup({ confirmedStart: '2027-01-05T07:30:00Z' });
  assert.deepEqual(groupMeetupsByWeek([edge], now, zone), { thisWeek: [edge], later: [] });
  assert.deepEqual(groupMeetupsByWeek([edge], now, 'America/New_York'), { thisWeek: [], later: [edge] });
});

test('a meetup under way across midnight stays in This Week on the day it started', () => {
  const overnight = meetup({ confirmedStart: '2026-12-29T07:30:00Z', durationMinutes: 120 }); // December 28, 11:30 PM
  const afterMidnight = Date.parse('2026-12-29T08:30:00Z');
  assert.equal(meetupStatusChip(overnight, afterMidnight, viewer).label, 'Happening now');
  assert.equal(meetupDay(overnight, zone), '2026-12-28');
  assert.deepEqual(groupMeetupsByWeek([overnight], afterMidnight, zone).thisWeek, [overnight]);
});

test('a timed meetup takes its day from the viewer’s zone, not its planning zone', () => {
  // January 5 at 2 PM in Tokyo is still January 4 in Los Angeles.
  const tokyo = meetup({ proposedStart: '2027-01-05T05:00:00Z', planningTimeZone: 'Asia/Tokyo' });
  assert.equal(meetupDay(tokyo, zone), '2027-01-04');
  assert.equal(meetupDay(tokyo, 'Asia/Tokyo'), '2027-01-05');
  assert.deepEqual(groupMeetupsByWeek([tokyo], now, zone).thisWeek, [tokyo]);
  // Tokyo is a day ahead, so its week ends a day later too.
  assert.deepEqual(groupMeetupsByWeek([tokyo], now, 'Asia/Tokyo').thisWeek, [tokyo]);
});

test('the list runs in date order, with timed meetups first on a day', () => {
  const untimed = meetup({ startDate: '2027-01-02', endDate: '2027-01-09' });
  const evening = meetup({ proposedStart: '2027-01-03T02:00:00Z' });
  const morning = meetup({ confirmedStart: ahead });
  const earlier = meetup({ startDate: '2027-01-01', endDate: '2027-01-01' });
  assert.deepEqual([untimed, evening, morning, earlier].sort((a, b) => compareMeetupDates(a, b, zone)),
    [earlier, morning, evening, untimed]);
});

test('the time line marks proposals, series, and virtual meetups', () => {
  const line = (values: Partial<MeetupStatusSource>) => meetupTimeLine(meetup(values), { now, timeZone: zone });
  assert.equal(line({ confirmedStart: ahead }), 'Sat · 10:00 AM');
  assert.equal(line({ proposedStart: ahead }), 'Sat · 10:00 AM · proposed');
  assert.equal(line({ proposedStart: ahead, seriesFrequency: 'weekly', meetupType: 'virtual' }),
    'Sat · 10:00 AM · proposed · Virtual · Recurs Weekly');
  assert.equal(line({}), 'Sat · Time to come');
  assert.match(line({ endDate: '2027-01-04' }), /^Sat, Jan 2\s–\sMon, Jan 4 · Time to come$/);
  assert.match(line({ proposedStart: ahead, planningTimeZone: 'America/New_York' }), /^Sat · 10:00 AM PST · proposed$/);
  // A year the date block cannot show stays on the line.
  assert.equal(line({ confirmedStart: '2024-01-02T18:00:00Z' }), 'Tue, Jan 2, 2024 · 10:00 AM');
});

test('the brief time line names today and tomorrow, and leaves out the type and series', () => {
  const line = (values: Partial<MeetupStatusSource>) => meetupTimeLine(meetup(values), { now, timeZone: zone, brief: true });
  assert.equal(line({ confirmedStart: '2026-12-30T02:00:00Z', meetupType: 'virtual', seriesFrequency: 'weekly' }), 'Today · 6:00 PM');
  assert.equal(line({ proposedStart: '2026-12-31T02:00:00Z' }), 'Tomorrow · 6:00 PM · proposed');
  assert.equal(line({ confirmedStart: ahead }), 'Sat · 10:00 AM');
  assert.equal(line({ startDate: '2026-12-29', endDate: '2026-12-29' }), 'Today · Time to come');
  // A range that starts today is not only today.
  assert.match(line({ startDate: '2026-12-29', endDate: '2026-12-30' }), /^Tue, Dec 29\s–\sWed, Dec 30 · Time to come$/);
  assert.equal(line({ confirmedStart: '2026-12-31T02:00:00Z', planningTimeZone: 'America/New_York' }), 'Tomorrow · 6:00 PM PST');
});
