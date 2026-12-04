import assert from 'node:assert/strict';
import test from 'node:test';
import { setupDestination, signInDestination } from '../src/navigation.ts';

const freshMember = { hasEditedProfile: false };
const from = (path: string) => signInDestination(new URLSearchParams({ next: path }), freshMember);

test('sign-in restores local protected destinations with search and fragment', () => {
  assert.equal(from('/meetups/42?view=day#suggestions'), '/meetups/42?view=day#suggestions');
  assert.equal(from('/meetups'), '/meetups');
  assert.equal(from('/free-time'), '/free-time');
  assert.equal(from('/crew'), '/crew');
  assert.equal(from('/privacy'), '/privacy');
  assert.equal(from('/crew/42'), '/crew/42');
  assert.equal(from('/crew/feedback'), '/crew/feedback');
  assert.equal(from('/Crew'), '/Crew');
  assert.equal(from('/chat'), '/chat');
  assert.equal(from('/chat/announcements'), '/chat/announcements');
  assert.equal(from('/chat/dm/42'), '/chat/dm/42');
  assert.equal(from('/admin/members'), '/admin/members');
  assert.equal(from('/admin/actions?from=login#content'), '/admin/actions?from=login#content');
  assert.equal(from('/admin/users'), '/admin/users');
  assert.equal(from('/admin/changelog'), '/admin/changelog');
  assert.equal(from('/admin/developer'), '/admin/developer');
});

test('sign-in falls back to the member’s landing page for external references and public routes', () => {
  for (const path of ['/', '//', '//outside.example/crew', 'https://outside.example/crew', '/\\outside.example/crew', '/login', '/join/x', '/reset/x', '/chat/dm/0', '/chat/dm/word']) {
    assert.equal(from(path), '/profile');
  }
  assert.equal(signInDestination(new URLSearchParams(), freshMember), '/profile');
  assert.equal(signInDestination(new URLSearchParams(), { hasEditedProfile: true }), '/');
});

test('setup offers a safe return destination as an explicit choice', () => {
  const member = { setupRequired: true, setupSkippedFreeTime: true };
  const next = '/meetups/42?view=day#suggestions';
  const pending = signInDestination(new URLSearchParams({ next }), member);
  const url = new URL(pending, 'https://virtue-crew.invalid');
  assert.equal(url.pathname, '/setup');
  assert.deepEqual(setupDestination(url.searchParams), { to: next, isMeetup: true });
  assert.equal(signInDestination(new URLSearchParams({ next: pending }), member), pending);
  assert.deepEqual(setupDestination(new URLSearchParams({ next: '/crew?from=setup#crew' })),
    { to: '/crew?from=setup#crew', isMeetup: false });
  for (const unsafe of ['//outside.example/meetups/42', 'https://outside.example/meetups/42', '/\outside.example/meetups/42',
    '/setup?next=/meetups/42', '/meetups/0', '/meetups/word', '/meetups']) {
    assert.equal(setupDestination(new URLSearchParams({ next: unsafe })), null, unsafe);
  }
  assert.equal(setupDestination(new URLSearchParams()), null);
});
