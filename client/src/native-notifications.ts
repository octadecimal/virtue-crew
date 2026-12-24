import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { ApiRequest } from './api';
import type { NotificationTiming, TimingUpdate } from './notifications';
import { matchesNotificationTap, NotificationSession, type NotificationBinding, type NotificationTap } from './native-notification-state.ts';

type PermissionState = 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale';
type NoBinding = { bindingId?: undefined; memberId?: undefined; expiresAt?: undefined };
type NativeStatus<Category extends string = string> = {
  available: boolean; categories: Category[]; bindingId?: string; expiresAt?: number; timing?: NotificationTiming;
};

export const nativeNotificationSession = new NotificationSession();
const NativeNotifications = registerPlugin<{
  permission(): Promise<{ state: PermissionState }>;
  askPermission(): Promise<{ state: PermissionState }>;
  token(): Promise<{ token: string }>;
  getBinding(): Promise<NotificationBinding | NoBinding>;
  saveBinding(binding: NotificationBinding): Promise<void>;
  clear(): Promise<void>;
  addListener(eventName: 'tap', listener: () => void): Promise<PluginListenerHandle>;
  consumeTap(): Promise<NotificationTap | { url?: undefined }>;
}>('NativeNotifications');

const headersFor = (memberId: number) => ({ 'X-Notification-Member-Id': String(memberId) });
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export const androidPermissionBlocked = 'Notifications are blocked in Android settings. Allow them there to turn on notifications.';
let preferencesRevision = 0;
let savingPreferences = false;

export async function clearNativeNotifications<T = void>(afterClear?: () => Promise<T>) {
  const finish = nativeNotificationSession.startTransition();
  try {
    await NativeNotifications.clear();
    return await afterClear?.();
  } finally {
    finish();
  }
}

export async function loadNativeNotificationStatus<Category extends string>(api: ApiRequest, memberId: number, signal?: AbortSignal) {
  const status = await api<NativeStatus<Category>>('/notifications/native/status', { headers: headersFor(memberId), signal });
  if (!status) throw new Error('The server did not return Android notification settings. Try again.');
  return status;
}

export async function saveAndroidTiming(api: ApiRequest, memberId: number, bindingId: string, update: TimingUpdate) {
  const version = nativeNotificationSession.version;
  const assertCurrent = () => {
    if (!nativeNotificationSession.isCurrent(version)) throw new Error('Your sign-in changed. Open notification settings again.');
  };
  assertCurrent();
  const saved = await api<NativeStatus>('/notifications/native/timing', {
    method: 'POST', headers: headersFor(memberId), body: { ...update, bindingId },
  });
  assertCurrent();
  if (!saved) throw new Error('The server did not return updated Android notification settings. Try again.');
  return saved;
}

function statusBinding(status: NativeStatus, memberId: number): NotificationBinding | null {
  const { bindingId, expiresAt } = status;
  return bindingId && expiresAt && expiresAt > Date.now() && status.categories.length
    ? { bindingId, memberId: String(memberId), expiresAt } : null;
}

export async function loadAndroidPreferences<Category extends string>(api: ApiRequest, memberId: number, signal?: AbortSignal) {
  const version = nativeNotificationSession.version;
  const revision = preferencesRevision;
  const [status, { state }, localBinding] = await Promise.all([
    loadNativeNotificationStatus<Category>(api, memberId, signal), NativeNotifications.permission(), NativeNotifications.getBinding(),
  ]);
  if (!nativeNotificationSession.isCurrent(version) || revision !== preferencesRevision || savingPreferences) return null;
  const active = localBinding.bindingId && localBinding.memberId === String(memberId) &&
    localBinding.bindingId === status.bindingId && localBinding.expiresAt > Date.now();
  return {
    status,
    categories: active && state === 'granted' ? status.categories : [],
    permissionWarning: state === 'denied' ? androidPermissionBlocked : '',
  };
}

export async function loadAndroidPromptState(api: ApiRequest, memberId: number, signal?: AbortSignal) {
  const [status, { state }] = await Promise.all([
    loadNativeNotificationStatus(api, memberId, signal),
    NativeNotifications.permission(),
  ]);
  return {
    available: status.available,
    canEnable: status.available && state !== 'denied',
    bindingId: status.bindingId,
  };
}

export async function saveAndroidPreference<Category extends string>(
  api: ApiRequest, memberId: number, category: Category | 'all' | 'essentials', enabled: boolean, bindingId?: string,
) {
  const version = nativeNotificationSession.version;
  const assertCurrent = () => {
    if (!nativeNotificationSession.isCurrent(version)) throw new Error('Your sign-in changed. Open notification settings again.');
  };
  assertCurrent();
  if (savingPreferences) throw new Error('Another notification setting is being saved. Try again.');
  savingPreferences = true;
  preferencesRevision++;
  try {
    let token: string | undefined;
    if (enabled) {
      const { state } = await NativeNotifications.askPermission();
      assertCurrent();
      if (state === 'denied') throw new Error(androidPermissionBlocked);
      if (state !== 'granted') throw new Error('Allow notifications when prompted to turn on this option.');
      ({ token } = await NativeNotifications.token());
    }
    assertCurrent();
    const status = await api<NativeStatus<Category>>('/notifications/native/preferences', {
      method: 'POST', headers: headersFor(memberId), body: { token, category, enabled, timeZone: timeZone(), bindingId },
    });
    assertCurrent();
    if (!status) throw new Error('The server did not return updated Android notification settings. Try again.');
    const binding = statusBinding(status, memberId);
    if (binding && enabled) await NativeNotifications.saveBinding(binding);
    else if (!binding) await NativeNotifications.clear();
    assertCurrent();
    return status;
  } finally {
    preferencesRevision++;
    savingPreferences = false;
  }
}

export async function refreshNativeNotifications(api: ApiRequest, memberId: number, signal: AbortSignal) {
  const version = nativeNotificationSession.version;
  const revision = preferencesRevision;
  const current = () => !signal.aborted && !savingPreferences &&
    nativeNotificationSession.isCurrent(version) && revision === preferencesRevision;
  if (!current()) return;
  const localBinding = await NativeNotifications.getBinding();
  if (!current() || !localBinding.bindingId) return;
  if (localBinding.memberId !== String(memberId) || localBinding.expiresAt <= Date.now()) {
    await NativeNotifications.clear();
    return;
  }
  const status = await loadNativeNotificationStatus(api, memberId, signal);
  if (!current()) return;
  const binding = statusBinding(status, memberId);
  if (!binding || binding.bindingId !== localBinding.bindingId) {
    await NativeNotifications.clear();
    return;
  }
  if (!status.available) return;
  const { token } = await NativeNotifications.token();
  if (!current()) return;
  try {
    const refreshed = await api<NativeStatus>('/notifications/native/refresh', {
      method: 'POST', headers: headersFor(memberId), body: { token, bindingId: binding.bindingId, timeZone: timeZone() }, signal,
    });
    const updated = refreshed && statusBinding(refreshed, memberId);
    if (current() && updated?.bindingId === binding.bindingId) await NativeNotifications.saveBinding(updated);
  } catch (error) {
    if (current() && error instanceof Error && 'status' in error && error.status === 409) await NativeNotifications.clear();
    throw error;
  }
}

export async function consumeNativeNotificationTap(api: ApiRequest, memberId: number, signal: AbortSignal) {
  const version = nativeNotificationSession.version;
  const revision = preferencesRevision;
  const current = () => !signal.aborted && nativeNotificationSession.isCurrent(version) && revision === preferencesRevision;
  if (!current()) return;
  const tap = await NativeNotifications.consumeTap();
  if (!current() || !tap.url || tap.memberId !== String(memberId)) return;
  const status = await loadNativeNotificationStatus(api, memberId, signal);
  const binding = await NativeNotifications.getBinding();
  if (current() && tap.bindingId === status.bindingId && statusBinding(status, memberId) &&
    matchesNotificationTap(tap, binding.bindingId ? binding : null, memberId, Date.now())) return tap.url;
}

export const listenForNotificationTap = (listener: () => void) => NativeNotifications.addListener('tap', listener);
