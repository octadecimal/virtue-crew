import assert from 'node:assert/strict';
import test from 'node:test';
import { joinsPreviousGroup } from '../src/chat-grouping.ts';

const at = (hours: number, minutes: number, seconds = 0, day = 2) => new Date(2027, 0, day, hours, minutes, seconds).getTime();
const first = { senderId: 1, createdAt: at(17, 16) };
const next = (changes: object = {}) => ({ senderId: 1, createdAt: at(17, 18), ...changes });

test('one author within five minutes of the previous message shares a group', () => {
  assert.equal(joinsPreviousGroup(first, next(), false), true);
  assert.equal(joinsPreviousGroup(first, next({ createdAt: at(17, 21) }), false), true);
  assert.equal(joinsPreviousGroup(first, next({ createdAt: at(17, 21, 1) }), false), false);
});

test('the oldest loaded message and another author start a group', () => {
  assert.equal(joinsPreviousGroup(undefined, first, false), false);
  assert.equal(joinsPreviousGroup(first, next({ senderId: 2 }), false), false);
});

test('a new day and the New Messages line start a group', () => {
  const late = { senderId: 1, createdAt: at(23, 59) };
  assert.equal(joinsPreviousGroup(late, next({ createdAt: at(0, 1, 0, 3) }), false), false);
  assert.equal(joinsPreviousGroup(first, next(), true), false);
});

test('a system message, a reply, or a poll starts a group', () => {
  assert.equal(joinsPreviousGroup({ kind: 'member-joined', createdAt: at(17, 17) }, next(), false), false);
  assert.equal(joinsPreviousGroup(first, next({ kind: 'sobriety-celebration' }), false), false);
  assert.equal(joinsPreviousGroup(next({ kind: 'system', createdAt: at(17, 17) }), next(), false), false);
  assert.equal(joinsPreviousGroup(first, next({ replyTo: { id: 1 } }), false), false);
  assert.equal(joinsPreviousGroup(first, next({ poll: { options: [] } }), false), false);
});

test('editing or deleting the first message of a group leaves the group as it was', () => {
  const edited = { ...first, editedAt: at(9, 0, 0, 3) };
  const deleted = { ...first, deletedAt: at(9, 0, 0, 3) };
  assert.equal(joinsPreviousGroup(edited, next(), false), true);
  assert.equal(joinsPreviousGroup(deleted, next(), false), true);
});

test('a deleted reply or poll still starts its group', () => {
  // The server drops the quote and the poll on deletion and only says the row started a group.
  const deleted = next({ deletedAt: at(17, 19), startsGroup: true });
  assert.equal(joinsPreviousGroup(first, deleted, false), false);
});
