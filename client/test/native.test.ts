import assert from 'node:assert/strict';
import test from 'node:test';
import { androidAppLink, androidBackAction, appUrls } from '../src/native-urls.ts';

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

test('Android opens only canonical HTTPS app links for supported routes', () => {
  const token = 'A_0-z'.repeat(8) + 'xyz';
  const origin = 'https://www.virtue-crew.com';
  for (const path of [`/join/${token}`, `/reset/${token}`, '/meetups/42', '/meetups/anyone-free/42', '/chat', '/chat/announcements', '/chat/dm/9']) {
    assert.equal(androidAppLink(`${origin}${path}`), path);
  }
  assert.equal(androidAppLink(`${origin}:443/chat`), '/chat');
  for (const path of ['/chat?message=42', '/chat/announcements?message=42', '/chat/dm/9?message=42']) {
    assert.equal(androidAppLink(`${origin}${path}`), path);
  }
  for (const url of [
    '', '//www.virtue-crew.com/chat', 'http://www.virtue-crew.com/chat', 'virtuecrew://notification/chat',
    'https://virtue-crew.com/chat', 'https://www.virtue-crew.com.evil.example/chat',
    'https://www.virtue-crew.com@evil.example/chat', 'https://user:pass@www.virtue-crew.com/chat',
    'https://www.virtue-crew.com:444/chat', `${origin}\\chat`, `${origin}//chat`,
    `${origin}/join/invalid`, `${origin}/reset/${token}=`, `${origin}/unknown`, `${origin}/meetups`,
    `${origin}/meetups/0`, `${origin}/meetups/9007199254740992`, `${origin}/chat/dm/-1`,
    `${origin}/meetups/anyone-free/01`, `${origin}/meetups/anyone-free/new`,
    `${origin}/profile`, `${origin}/chat/`, `${origin}/chat?returnTo=https://example.com`, `${origin}/chat#`,
    `${origin}/ignored/../chat`, `${origin}/ignored/%2e%2e/chat`, `${origin}/ch%61t`, `${origin}/chat%2fdm%2f9`,
    `${origin}/chat%5Cdm%5C9`, `${origin}/ch\tat`, `${origin}/chat\n`,
    `${origin}/chat/announcements/extra`, `${origin}/chat/ann%6Funcements`, `${origin}/chat/announcements?other=1`,
    `${origin}/chat?message=0`, `${origin}/chat?message=9007199254740992`, `${origin}/chat?message=42&other=1`,
    `${origin}/meetups/42?message=42`,
  ]) assert.equal(androidAppLink(url), undefined, url);
});
