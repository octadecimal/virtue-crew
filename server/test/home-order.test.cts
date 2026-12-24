const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { test }: typeof import('node:test') = require('node:test');
const { orderHomeMeetups }: typeof import('../src/home-order.js') = require('../dist/home-order.js');

type Row = Parameters<typeof orderHomeMeetups>[0][number];

const now = Date.parse('2027-01-01T18:00:00Z');
const zone = 'America/Los_Angeles';
const hour = 3_600_000;
const iso = (hours: number) => new Date(now + hours * hour).toISOString();

let ids = 0;
function row(fields: Partial<Row> & { hours?: number; confirmed?: boolean } = {}): Row {
  const { hours = 48, confirmed = false, ...rest } = fields;
  return {
    id: ++ids, startDate: '2027-01-03', endDate: '2027-01-03', durationMinutes: 60, planningTimeZone: zone, rsvp: null,
    confirmedStart: confirmed ? iso(hours) : null, proposedStart: iso(hours), ...rest,
  };
}
const untimed = (startDate: string, fields: Partial<Row> = {}) =>
  row({ startDate, endDate: startDate, confirmedStart: null, proposedStart: null, ...fields });
const order = (rows: Row[], timeZone = zone) => orderHomeMeetups(rows, now, timeZone);

test('a Yes or Maybe under way or within 24 hours comes before an earlier unanswered proposal', () => {
  const unanswered = row({ hours: 1 });
  for (const rsvp of ['yes', 'maybe'] as const) {
    const tonight = row({ hours: 6, rsvp });
    const home = order([unanswered, tonight]);
    assert.equal(home.featured?.meetup, tonight);
    assert.equal(home.featured?.replyNeeded, 1);
    assert.deepEqual(home.others, [unanswered]);
  }
  const underWay = row({ hours: -0.5, confirmed: true, rsvp: 'yes' });
  assert.equal(order([row({ hours: 3, rsvp: 'yes' }), underWay]).featured?.meetup, underWay);
  assert.equal(order([underWay]).featured?.reason, 'today');
  const exactly = row({ hours: 24, rsvp: 'yes' });
  assert.equal(order([unanswered, exactly]).featured?.meetup, exactly);
  const beyond = row({ hours: 24.01, rsvp: 'yes' });
  assert.equal(order([unanswered, beyond]).featured?.meetup, unanswered);
});

test('a meetup within 24 hours says Today only on the viewer’s own calendar day', () => {
  // 18:00 UTC is 10:00 on Jan 1 in Los Angeles, so 20 hours on is Jan 2 there.
  assert.equal(order([row({ hours: 8, rsvp: 'yes' })]).featured?.reason, 'today');
  assert.equal(order([row({ hours: 20, rsvp: 'yes' })]).featured?.reason, 'upNext');
  assert.equal(order([row({ hours: 8, rsvp: 'yes' })], 'Pacific/Auckland').featured?.reason, 'today');
  // The same start is today in one zone and tomorrow in the other.
  assert.equal(order([row({ hours: 15, rsvp: 'yes' })]).featured?.reason, 'upNext');
  assert.equal(order([row({ hours: 15, rsvp: 'yes' })], 'Pacific/Auckland').featured?.reason, 'today');
});

test('then the soonest reply needed, then the soonest Yes or Maybe, then the soonest still finding a time', () => {
  const later = row({ hours: 72 });
  const sooner = row({ hours: 48 });
  const going = row({ hours: 30, rsvp: 'yes' });
  const finding = untimed('2027-01-02');
  const asked = order([later, going, finding, sooner]);
  assert.deepEqual(asked.featured, { meetup: sooner, reason: 'replyNeeded', replyNeeded: 0 });
  assert.deepEqual(asked.others, [going, finding, later]);
  assert.deepEqual(order([finding, going]).featured, { meetup: going, reason: 'upNext', replyNeeded: 0 });
  const nextWeek = untimed('2027-01-09');
  assert.deepEqual(order([nextWeek, finding]).featured, { meetup: finding, reason: 'findingTime', replyNeeded: 0 });
  // The organizer of a meetup with no time starts with a Yes, and it is still finding a time.
  const organized = untimed('2027-01-02', { rsvp: 'yes' });
  assert.equal(order([organized]).featured?.reason, 'findingTime');
});

test('a No, a passed proposal, and finished or expired meetups never come first', () => {
  const declined = row({ rsvp: 'no' });
  const passed = row({ hours: -0.5, rsvp: 'yes' });
  const finished = row({ hours: -1, confirmed: true, rsvp: 'yes' });
  const expired = untimed('2026-12-31');
  assert.deepEqual(order([declined, passed, finished, expired]), { featured: null, others: [] });
  assert.deepEqual(order([]), { featured: null, others: [] });
  // A call under way that was never answered is listed, so it can still be joined, but is not first.
  const open = row({ hours: -0.5, confirmed: true });
  const declinedUnderWay = row({ hours: -0.5, confirmed: true, rsvp: 'no' });
  assert.deepEqual(order([open, declinedUnderWay]), { featured: null, others: [open] });
});

test('a recurring meetup counts once, by its next date', () => {
  const next = row({ hours: 48, seriesId: 1 });
  const after = row({ hours: 216, seriesId: 1 });
  assert.deepEqual(order([after, next]), {
    featured: { meetup: next, reason: 'replyNeeded', replyNeeded: 0 }, others: [],
  });
  // A No to the next date answers the series for now.
  assert.deepEqual(order([row({ hours: 48, seriesId: 2, rsvp: 'no' }), row({ hours: 216, seriesId: 2 })]),
    { featured: null, others: [] });
  // A date under way is the next one only for a member who is going.
  const going = row({ hours: -0.5, confirmed: true, rsvp: 'yes', seriesId: 3 });
  const following = row({ hours: 168, seriesId: 3 });
  assert.equal(order([going, following]).featured?.meetup, going);
  assert.deepEqual(order([going, following]).others, []);
  for (const rsvp of [null, 'no'] as const) {
    const missed = row({ hours: -0.5, confirmed: true, rsvp, seriesId: 4 });
    const upcoming = row({ hours: 168, seriesId: 4 });
    assert.equal(order([missed, upcoming]).featured?.meetup, upcoming);
  }
});

test('an unanswered call under way on the last date of a series stays listed', () => {
  const last = row({ hours: -0.5, confirmed: true, seriesId: 5 });
  assert.deepEqual(order([last]), { featured: null, others: [last] });
  assert.deepEqual(order([row({ hours: -0.5, confirmed: true, rsvp: 'no', seriesId: 6 })]), { featured: null, others: [] });
});
