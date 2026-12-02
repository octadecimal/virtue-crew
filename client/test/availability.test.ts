import assert from 'node:assert/strict';
import test from 'node:test';
import { availabilityInput, availabilityWindow } from '../src/availability.ts';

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
