import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, Fragment } from 'react';
import { matchesFaq } from '../src/help-search.ts';

test('FAQ search matches questions and nested answer text without markup or hidden URLs', () => {
  const answer = createElement(Fragment, null, 'Open ',
    createElement('a', { href: '/private-destination' }, 'Notifications'),
    createElement('p', null, 'Select ', createElement('strong', null, 'Quiet Hours'), '.'));
  assert.equal(matchesFaq('How do I keep alerts quiet overnight?', answer, '  ALERTS  '), true);
  assert.equal(matchesFaq('How do I keep alerts quiet overnight?', answer, 'quiet hours'), true);
  assert.equal(matchesFaq('How do I keep alerts quiet overnight?', answer, ''), true);
  assert.equal(matchesFaq('How do I keep alerts quiet overnight?', answer, 'private-destination'), false);
  assert.equal(matchesFaq('How do I keep alerts quiet overnight?', answer, 'missing answer'), false);
});
