import assert from 'node:assert/strict';
import test from 'node:test';
import type { CrewMember } from '../src/app-types.ts';
import { matchesName, placeCrew } from '../src/crew-list.ts';

const person = (id: number, availableToChat = false): CrewMember =>
  ({ id, displayName: `Member ${id}`, photoUrl: null, phone: null, email: null, availableToChat });

test('members free to call group apart from everyone else, never the viewer', () => {
  const placed = placeCrew([person(1, true), person(2), person(3, true)], 1);
  assert.deepEqual(placed.ids, [1, 2, 3]);
  assert.deepEqual([...placed.free], [3]);
});

test('a refresh while rows are in use keeps their order and group', () => {
  const before = placeCrew([person(1), person(2, true), person(3)], 9);
  const held = placeCrew([person(4, true), person(3, true), person(1), person(2)], 9, before);
  assert.deepEqual(held.ids, [1, 2, 3, 4], 'newcomers join at the end');
  assert.deepEqual([...held.free], [2]);
  assert.deepEqual(placeCrew([person(1), person(3)], 9, before).ids, [1, 3], 'members who left go');
});

test('a refresh with no rows in use regroups', () => {
  const placed = placeCrew([person(1), person(2), person(3, true)], 9);
  assert.deepEqual([...placed.free], [3]);
});

test('search matches part of a name, ignoring case and surrounding spaces', () => {
  assert.equal(matchesName('Dana Brooks', '  bROO '), true);
  assert.equal(matchesName('Dana Brooks', ''), true);
  assert.equal(matchesName('Dana Brooks', '   '), true);
  assert.equal(matchesName('Dana Brooks', 'luis'), false);
});
