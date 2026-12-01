import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays, pacificInput, pacificInstants, pacificTimestamp } from '../src/time.ts';

test('Las Vegas wall times map to UTC regardless of the browser time zone', () => {
  assert.deepEqual(pacificInstants('2026-08-02', '09:17'), ['2026-08-02T16:17:00.000Z']);
  assert.deepEqual(pacificInstants('2026-12-06', '23:30'), ['2026-12-07T07:30:00.000Z']);
  assert.deepEqual(pacificInput('2026-12-07T07:30:00.000Z'), { date: '2026-12-06', time: '23:30' });
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.deepEqual(pacificInstants('2026-02-30', '09:00'), []);
});

test('spring gaps and autumn repeats are represented explicitly', () => {
  assert.deepEqual(pacificInstants('2026-03-08', '02:30'), []);
  const repeated = ['2026-11-01T08:30:00.000Z', '2026-11-01T09:30:00.000Z'];
  assert.deepEqual(pacificInstants('2026-11-01', '01:30'), repeated);
  for (const instant of repeated) {
    assert.deepEqual(pacificInput(instant), { date: '2026-11-01', time: '01:30' });
  }
});

test('Pacific timestamps can omit the zone while keeping winter and summer wall time', () => {
  const winter = Date.parse('2026-01-15T07:30:00Z');
  const summer = Date.parse('2026-07-15T07:30:00Z');
  assert.equal(pacificTimestamp(winter), 'Jan 14, 2026, 11:30 PM PST');
  assert.equal(pacificTimestamp(summer), 'Jul 15, 2026, 12:30 AM PDT');
  assert.equal(pacificTimestamp(winter, { showZone: false }), 'Jan 14, 2026, 11:30 PM');
  assert.equal(pacificTimestamp(summer, { showZone: false }), 'Jul 15, 2026, 12:30 AM');
});
