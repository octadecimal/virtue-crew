import assert from 'node:assert/strict';
import test from 'node:test';
import { meetupDraftKey, planStep, type PlanState } from '../src/meetup-plan.ts';

const start = '2027-01-02T18:00:00.000Z';
const chosen: PlanState = {
  hasDate: true, validLength: true, start, checking: false, failed: false, needsOccurrence: false, needsAcknowledgment: false,
};
const step = (values: Partial<PlanState> = {}) => planStep({ ...chosen, ...values }, instant => `name of ${instant}`);
const propose = `Propose name of ${start}`;

test('before a time is chosen the button asks for the question that holds it up', () => {
  const pick = 'Pick a Time to Continue';
  assert.deepEqual(step({ hasDate: false, start: undefined }), { label: pick, kind: 'ask', question: 'day' });
  assert.deepEqual(step({ validLength: false, start: undefined }), { label: pick, kind: 'ask', question: 'length' });
  assert.deepEqual(step({ start: undefined }), { label: pick, kind: 'ask', question: 'time' });
  // A time left over from before the day or length was cleared does not count.
  assert.deepEqual(step({ hasDate: false }), { label: pick, kind: 'ask', question: 'day' });
  assert.deepEqual(step({ validLength: false }), { label: pick, kind: 'ask', question: 'length' });
  assert.deepEqual(step({ start: undefined, review: 'dates' }), { label: pick, kind: 'ask', question: 'time' });
});

test('a chosen time is named on the button, which proposes it', () => {
  assert.deepEqual(step(), { label: propose, kind: 'propose' });
});

test('the button walks through what the time still needs', () => {
  assert.deepEqual(step({ needsOccurrence: true, needsAcknowledgment: true }), { label: propose, kind: 'ask', question: 'occurrence' });
  assert.deepEqual(step({ failed: true }), { label: propose, kind: 'ask', question: 'retry' });
  assert.deepEqual(step({ checking: true, needsAcknowledgment: true }), { label: propose, kind: 'wait' });
  assert.deepEqual(step({ needsAcknowledgment: true }), { label: propose, kind: 'ask', question: 'acknowledgment' });
});

test('a repeating meetup and a duplicate open their review', () => {
  assert.deepEqual(step({ review: 'dates' }), { label: 'Review Dates', kind: 'review' });
  assert.deepEqual(step({ review: 'meetup' }), { label: 'Review Meetup', kind: 'review' });
  assert.deepEqual(step({ review: 'dates', needsOccurrence: true }), { label: 'Review Dates', kind: 'ask', question: 'occurrence' });
  assert.deepEqual(step({ review: 'meetup', checking: true }), { label: 'Review Meetup', kind: 'wait' });
  assert.deepEqual(step({ review: 'meetup', needsAcknowledgment: true }),
    { label: 'Review Meetup', kind: 'ask', question: 'acknowledgment' });
});

test('drafts are kept apart for each member, new meetup, duplicate and activity idea', () => {
  const keys = [meetupDraftKey(1), meetupDraftKey(2), meetupDraftKey(1, { duplicate: 5 }), meetupDraftKey(1, { duplicate: 6 }),
    meetupDraftKey(1, { idea: 5 }), meetupDraftKey(2, { idea: 5 })];
  assert.equal(new Set(keys).size, keys.length);
});

test('a retry in progress waits instead of asking again', () => {
  assert.equal(step({ checking: true, failed: true }).kind, 'wait');
});
