import assert from 'node:assert/strict';
import test from 'node:test';
import { availabilityInput, availabilityWindow, weeklySummary } from '../src/availability.ts';

const pacificZone = 'America/Los_Angeles';

test('date and time controls preserve a saved overnight or multi-day range', () => {
  for (const end of ['2026-12-07T10:00:00.000Z', '2026-12-09T07:00:00.000Z']) {
    const window = { start: '2026-12-07T07:00:00.000Z', end };
    const input = availabilityInput(window, pacificZone);
    assert.equal(input.date, '2026-12-06');
    assert.equal(input.start, '23:00');
    assert.deepEqual(availabilityWindow(input, pacificZone), window);
  }
});

test('the repeated hour needs an occurrence choice and saves the chosen UTC offsets', () => {
  const input = { date: '2026-11-01', endDate: '', start: '01:10', end: '01:10', startInstant: '', endInstant: '' };
  assert.throws(() => availabilityWindow(input, pacificZone), /first or second occurrence/i);
  const window = { start: '2026-11-01T08:10:00.000Z', end: '2026-11-01T09:10:00.000Z' };
  assert.deepEqual(availabilityWindow({ ...input, startInstant: window.start, endInstant: window.end }, pacificZone), window);
  assert.deepEqual(availabilityWindow(availabilityInput(window, pacificZone), pacificZone), window);
});

test('an unchanged legacy window retains seconds and milliseconds during a save', () => {
  const window = { start: '2026-11-01T08:10:12.345Z', end: '2026-11-01T09:10:15.678Z' };
  assert.deepEqual(availabilityWindow(availabilityInput(window, pacificZone), pacificZone), window);
});

test('weekly summary groups draft ranges by starting day and flags overnight hours', () => {
  assert.deepEqual(weeklySummary([
    { days: [2], start: '18:00', end: '20:00' },
    { days: [1, 2], start: '09:00', end: '11:00' },
    { days: [0], start: '22:30', end: '01:00' },
    { days: [3], start: '09:00', end: '' },
    { days: [4], start: '09:00', end: '09:00' },
    { days: [], start: '09:00', end: '11:00' },
  ]), [
    { day: 'Monday', times: [{ start: '9:00 AM', end: '11:00 AM', overnight: false }] },
    { day: 'Tuesday', times: [{ start: '9:00 AM', end: '11:00 AM', overnight: false }, { start: '6:00 PM', end: '8:00 PM', overnight: false }] },
    { day: 'Sunday', times: [{ start: '10:30 PM', end: '1:00 AM', overnight: true }] },
  ]);
});
