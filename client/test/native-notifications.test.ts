import assert from 'node:assert/strict';
import test from 'node:test';
import { Capacitor } from '@capacitor/core';
import type { ApiRequest, RequestOptions } from '../src/api.ts';
import { matchesNotificationTap, NotificationSession } from '../src/native-notification-state.ts';

test('a tap requires an allowed route and live matching authenticated binding', () => {
  const binding = { bindingId: 'current-binding', memberId: '17', expiresAt: 4000 };
  const tap = { ...binding, expiresAt: 3000, url: '/chat/dm/2' };
  assert.equal(matchesNotificationTap(tap, binding, 17, 2000), true);
  assert.equal(matchesNotificationTap({ ...tap, url: '/chat/announcements' }, binding, 17, 2000), true);
  assert.equal(matchesNotificationTap({ ...tap, url: '/crew/my-reminders' }, binding, 17, 2000), true);
  assert.equal(matchesNotificationTap({ ...tap, url: '/crew/my-reminders' }, binding, 18, 2000), false);
  assert.equal(matchesNotificationTap({ ...tap, url: '/crew/my-reminders/1' }, binding, 17, 2000), false);
  assert.equal(matchesNotificationTap({ ...tap, url: '/chat/announcements' }, binding, 18, 2000), false);
  assert.equal(matchesNotificationTap({ ...tap, url: '/chat/announcements/extra' }, binding, 17, 2000), false);
  assert.equal(matchesNotificationTap(tap, binding, 18, 2000), false);
  assert.equal(matchesNotificationTap(tap, { ...binding, bindingId: 'other-session' }, 17, 2000), false);
  assert.equal(matchesNotificationTap(tap, binding, 17, 3000), false);
  assert.equal(matchesNotificationTap(tap, { ...binding, expiresAt: 1900 }, 17, 2000), false);
  assert.equal(matchesNotificationTap({ ...tap, url: '//outside.example/chat' }, binding, 17, 2000), false);
  assert.equal(matchesNotificationTap({ ...tap, url: '/chat\n' }, binding, 17, 2000), false);
  assert.equal(matchesNotificationTap({ ...tap, url: '/meetups/04' }, binding, 17, 2000), false);
  assert.equal(matchesNotificationTap({ ...tap, url: '/meetups/anyone-free/4' }, binding, 17, 2000), true);
  assert.equal(matchesNotificationTap({ ...tap, url: '/meetups/anyone-free/new' }, binding, 17, 2000), false);
});

test('auth transition blocks writes and invalidates async work even after it finishes', () => {
  const session = new NotificationSession();
  const beforeLogout = session.version;
  const finish = session.startTransition();
  assert.equal(session.isCurrent(beforeLogout), false);
  assert.equal(session.isCurrent(session.version), false);
  const duringLogout = session.version;
  const finishSecond = session.startTransition();
  finish();
  assert.equal(session.isCurrent(session.version), false);
  finishSecond();
  assert.equal(session.isCurrent(beforeLogout), false);
  assert.equal(session.isCurrent(duringLogout), false);
  assert.equal(session.isCurrent(session.version), true);
});
const capacitor = Capacitor as typeof Capacitor & {
  PluginHeaders: { name: string; methods: { name: string; rtype: 'promise' }[] }[];
  nativePromise: (plugin: string, method: string, options: unknown) => Promise<unknown>;
};
capacitor.PluginHeaders = [{ name: 'NativeNotifications', methods: [
  'permission', 'askPermission', 'token', 'getBinding', 'saveBinding', 'clear',
].map(name => ({ name, rtype: 'promise' })) }];
const { clearNativeNotifications, loadAndroidPromptState, refreshNativeNotifications, saveAndroidPreference } = await import('../src/native-notifications.ts');

test('a native clear happens before an auth request and a delayed opt-in cannot restore the old binding', async () => {
  const calls: string[] = [];
  let entered!: () => void;
  const apiEntered = new Promise<void>(resolve => { entered = resolve; });
  let respond!: (value: unknown) => void;
  const response = new Promise<unknown>(resolve => { respond = resolve; });
  capacitor.nativePromise = async (_plugin, method) => {
    calls.push(method);
    if (method === 'askPermission') return { state: 'granted' };
    if (method === 'token') return { token: 'device-token' };
  };
  const api: ApiRequest = async <T>(path: string, options?: RequestOptions) => {
    assert.equal(path, '/notifications/native/preferences');
    assert.equal(options?.headers?.['X-Notification-Member-Id'], '17');
    entered();
    return await response as T;
  };
  const optIn = saveAndroidPreference(api, 17, 'direct', true);
  await apiEntered;
  await clearNativeNotifications(async () => { calls.push('auth request'); });
  respond({ available: true, categories: ['direct'], bindingId: 'previous-binding', expiresAt: Date.now() + 60000 });
  await assert.rejects(optIn, /Your sign-in changed/);
  assert.deepEqual(calls, ['askPermission', 'token', 'clear', 'auth request']);
});

test('native permission denial skips token registration and resume cannot opt in', async () => {
  const calls: string[] = [];
  capacitor.nativePromise = async (_plugin, method) => {
    calls.push(method);
    return method === 'askPermission' ? { state: 'denied' } : {};
  };
  const api: ApiRequest = async () => assert.fail('Unexpected notification request');
  await assert.rejects(saveAndroidPreference(api, 17, 'all', true), /blocked in Android settings/);
  await refreshNativeNotifications(api, 17, new AbortController().signal);
  assert.deepEqual(calls, ['askPermission', 'getBinding']);
});

test('essentials on Android sends the current registration and prompt state respects permission and availability', async () => {
  const requests: unknown[] = [];
  let permissionState = 'prompt';
  let available = true;
  let bindingId: string | undefined = 'existing-binding';
  capacitor.nativePromise = async (_plugin, method) => {
    if (method === 'permission') return { state: permissionState };
    if (method === 'askPermission') return { state: 'granted' };
    if (method === 'token') return { token: 'android-token' };
    return {};
  };
  const api: ApiRequest = async <T>(path: string, options?: RequestOptions) => {
    if (path === '/notifications/native/status') {
      return { available, categories: [], bindingId } as T;
    }
    if (path === '/notifications/native/preferences') {
      requests.push(options?.body);
      return {
        available: true,
        categories: ['direct', 'mention', 'invitation', 'proposal', 'confirmed', 'reminder'],
        bindingId: 'existing-binding',
        expiresAt: Date.now() + 60_000,
      } as T;
    }
    return assert.fail(`Unexpected path ${path}`);
  };

  const promptReady = await loadAndroidPromptState(api, 17);
  assert.deepEqual(promptReady, { available: true, canEnable: true, bindingId: 'existing-binding' });

  permissionState = 'denied';
  const promptDenied = await loadAndroidPromptState(api, 17);
  assert.deepEqual(promptDenied, { available: true, canEnable: false, bindingId: 'existing-binding' });

  available = false;
  permissionState = 'prompt';
  const promptUnavailable = await loadAndroidPromptState(api, 17);
  assert.deepEqual(promptUnavailable, { available: false, canEnable: false, bindingId: 'existing-binding' });

  await saveAndroidPreference(api, 17, 'essentials', true, promptReady.bindingId);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], {
    token: 'android-token',
    category: 'essentials',
    enabled: true,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    bindingId: 'existing-binding',
  });
});
