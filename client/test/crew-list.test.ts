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
});

test('a member who leaves while rows are in use keeps their place, without contact details', () => {
  const gone = { ...person(1, true), phone: '415-555-0106', email: 'one@example.com' };
  const held = placeCrew([person(2)], 9, placeCrew([gone, person(2)], 9));
  assert.deepEqual(held.ids, [1, 2]);
  assert.deepEqual([...held.left], [1]);
  assert.deepEqual(held.people.get(1), person(1));
  assert.deepEqual(placeCrew([person(2)], 9).ids, [2], 'and goes once the rows are free');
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

test('search ignores accents, how they are encoded, and repeated spaces', () => {
  assert.equal(matchesName('José García', 'jose'), true);
  assert.equal(matchesName('José García', 'jose garcia'), true);
  assert.equal(matchesName('Jos\u00e9', 'Jose\u0301'), true);
  assert.equal(matchesName('Jose\u0301', 'jos\u00e9'), true);
  assert.equal(matchesName('José García', 'josé    gar'), true);
  assert.equal(matchesName('Dana   Brooks', 'dana brooks'), true);
  assert.equal(matchesName('José García', 'josegarcia'), false);
});
