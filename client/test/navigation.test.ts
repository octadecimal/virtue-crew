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
  assert.equal(from('/chat/dm/42'), '/chat/dm/42');
  assert.equal(from('/admin/members'), '/admin/members');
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

test('onboarding preserves a signed-in destination and uses a free-time fallback', () => {
  const member = { setupRequired: true, setupSkippedFreeTime: true };
  const next = '/meetups/42?view=day#suggestions';
  const pending = signInDestination(new URLSearchParams({ next }), member);
  const url = new URL(pending, 'https://virtue-crew.invalid');
  assert.equal(url.pathname, '/setup');
  assert.equal(setupDestination(url.searchParams, member), next);
  assert.equal(signInDestination(new URLSearchParams({ next: pending }), member), pending);
  assert.equal(setupDestination(new URLSearchParams({ next: '//outside.example/crew' }), member), '/crew');
  assert.equal(setupDestination(new URLSearchParams(), { setupSkippedFreeTime: false }), '/');
});
