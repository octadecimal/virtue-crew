import assert from 'node:assert/strict';
import test from 'node:test';
import { signInDestination } from '../src/navigation.ts';

const freshMember = { hasEditedProfile: false };
const from = (path: string) => signInDestination(new URLSearchParams({ next: path }), freshMember);

test('sign-in restores local protected destinations with search and fragment', () => {
  assert.equal(from('/meetups/42?view=day#suggestions'), '/meetups/42?view=day#suggestions');
  assert.equal(from('/meetups'), '/meetups');
  assert.equal(from('/meetups/history'), '/meetups/history');
  assert.equal(from('/meetups/anyone-free/12'), '/meetups/anyone-free/12');
  assert.equal(from('/meetups/anyone-free/new'), '/meetups/anyone-free/new');
  assert.equal(from('/meetups/anyone-free/01'), '/profile#about');
  assert.equal(from('/meetups/ideas?closed=1'), '/meetups/ideas?closed=1');
  assert.equal(from('/meetups/ideas/new'), '/meetups/ideas/new');
  assert.equal(from('/meetups/ideas/12'), '/meetups/ideas/12');
  assert.equal(from('/free-time'), '/free-time');
  assert.equal(from('/crew'), '/crew');
  assert.equal(from('/crew/code'), '/crew/code');
  assert.equal(from('/crew/open-source'), '/crew/open-source');
  assert.equal(from('/crew/about#our-commitment'), '/crew/about#our-commitment');
  assert.equal(from('/privacy'), '/privacy');
  assert.equal(from('/help#meetups'), '/help#meetups');
  assert.equal(from('/crew/42'), '/crew/42');
  assert.equal(from('/crew/my-reminders'), '/crew/my-reminders');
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
  for (const path of ['/', '//', '//outside.example/crew', 'https://outside.example/crew', '/\\outside.example/crew', '/login', '/join/x', '/reset/x', '/chat/dm/0', '/chat/dm/word', '/meetups/history/1']) {
    assert.equal(from(path), '/profile#about');
  }
  assert.equal(signInDestination(new URLSearchParams(), freshMember), '/profile#about');
  assert.equal(signInDestination(new URLSearchParams(), { hasEditedProfile: true }), '/');
});

test('sign-in keeps a link to a Profile section', () => {
  assert.equal(from('/profile'), '/profile');
  assert.equal(from('/profile#notifications'), '/profile#notifications');
  assert.equal(from('/profile#privacy'), '/profile#privacy');
});

test('sign-in redirects members with pending setup to the wizard', () => {
  const member = { setupRequired: true, setupSkippedFreeTime: true };
  const next = '/meetups/42?view=day#suggestions';
  const pending = signInDestination(new URLSearchParams({ next }), member);
  const url = new URL(pending, 'https://virtue-crew.invalid');
  assert.equal(url.pathname, '/setup');
  assert.equal(url.searchParams.get('next'), next);
  assert.equal(signInDestination(new URLSearchParams({ next: pending }), member), pending);
});
