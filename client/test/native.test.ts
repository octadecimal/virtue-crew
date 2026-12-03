import assert from 'node:assert/strict';
import test from 'node:test';
import { androidBackAction, appUrls } from '../src/native-urls.ts';

test('browser keeps relative API and photos and shares its own website', () => {
  const urls = appUrls('https://preview.example', false);
  assert.equal(urls.api('/api/me'), '/api/me');
  assert.equal(urls.photo('/api/crew/1/photo/hash'), '/api/crew/1/photo/hash');
  assert.equal(urls.share('/join/token'), 'https://preview.example/join/token');
});

test('Android targets the configured backend and shares the public website', () => {
  const urls = appUrls('https://android.virtue-crew.com', true);
  assert.equal(urls.api('/api/me'), 'https://www.virtue-crew.com/api/me');
  assert.equal(urls.photo('/api/chat/photos/42'), 'https://www.virtue-crew.com/api/chat/photos/42');
  assert.equal(urls.photo('data:image/jpeg;base64,test'), 'data:image/jpeg;base64,test');
  for (const path of ['/join/token', '/reset/token', '/meetups/42']) {
    assert.equal(urls.share(path), `https://www.virtue-crew.com${path}`);
  }
  assert.equal(appUrls('http://localhost', true, 'http://localhost:38473').api('/api/me'), 'http://localhost:38473/api/me');
  for (const origin of ['javascript:alert(1)', 'file:///', 'http://example.com', 'http://localhost:38473',
    'https://user@example.com', 'https://example.com/api', 'https://example.com?x=1', '//example.com', '']) {
    assert.throws(() => appUrls('https://android.virtue-crew.com', true, origin), /origin/);
  }
  for (const path of ['//other.example', '/\\other.example', 'https://other.example']) {
    assert.throws(() => urls.share(path), /path/);
  }
});

test('Android back uses app router history and safely backgrounds at the root', () => {
  assert.equal(androidBackAction(true, 2), 'back');
  assert.equal(androidBackAction(true, 0), 'minimize');
  assert.equal(androidBackAction(false, 2), 'minimize');
  assert.equal(androidBackAction(true, undefined), 'minimize');
});
