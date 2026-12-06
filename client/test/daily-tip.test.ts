import assert from 'node:assert/strict';
import test from 'node:test';
import { pacificDate } from '../src/time.ts';
import * as tips from '../src/daily-tips.ts';
import { dailyTip, dailyTips } from '../src/daily-tips.ts';

test('daily tips rotate by Pacific calendar date, including across daylight saving', () => {
  assert.equal(pacificDate(new Date('2026-03-08T07:59:00Z')), '2026-03-07');
  assert.equal(pacificDate(new Date('2026-03-08T08:00:00Z')), '2026-03-08');
});

test('the catalog cycles in order and repeats after twenty Pacific dates', () => {
  assert.equal(dailyTips.length, 20);
  assert.equal(dailyTip('1970-01-01').title, 'Put Virtue Crew on your Home Screen');
  assert.equal(dailyTip('1970-01-02').title, 'Give an activity idea a little momentum');
  assert.equal(dailyTip('1970-01-21'), dailyTip('1970-01-01'));
  assert.equal(dailyTip('1969-12-31'), dailyTips[19]);
});

test('Home switches to the new Pacific tip at 8:30 in standard and daylight time', () => {
  const date = (tips as typeof tips & { homeTipDate?: (instant: Date) => string }).homeTipDate;
  assert.ok(date);
  assert.equal(date(new Date('2026-01-15T16:29:59Z')), '2026-01-14');
  assert.equal(date(new Date('2026-01-15T16:30:00Z')), '2026-01-15');
  assert.equal(date(new Date('2026-07-15T15:29:59Z')), '2026-07-14');
  assert.equal(date(new Date('2026-07-15T15:30:00Z')), '2026-07-15');
});
