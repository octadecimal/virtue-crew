import assert from 'node:assert/strict';
import test from 'node:test';
import { signInDestination } from '../src/navigation.js';

const from = (path) => signInDestination(new URLSearchParams({ next: path }));

test('sign-in restores local protected destinations with search and fragment', () => {
  assert.equal(from('/meetups/42?view=day#suggestions'), '/meetups/42?view=day#suggestions');
  assert.equal(from('/free-time'), '/free-time');
  assert.equal(from('/crew'), '/crew');
  assert.equal(from('/Crew'), '/Crew');
  assert.equal(from('/admin/members'), '/admin/members');
  assert.equal(from('/admin/users'), '/admin/users');
  assert.equal(from('/admin/developer'), '/admin/developer');
});

test('sign-in falls back for external references and public routes', () => {
  for (const path of ['//', '//outside.example/crew', 'https://outside.example/crew', '/\\outside.example/crew', '/login', '/join/x', '/reset/x']) {
    assert.equal(from(path), '/');
  }
  assert.equal(signInDestination(new URLSearchParams()), '/');
});
