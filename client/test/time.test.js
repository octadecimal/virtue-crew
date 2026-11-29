import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays, pacificInput, pacificInstants } from '../src/time.js';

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
