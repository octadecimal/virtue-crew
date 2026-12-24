import { Fragment, useEffect, useId, useRef, useState, type RefObject } from 'react';
import { Bell, CalendarCheck, CalendarDays, Check, Clock, MessageCircle, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { requestError, requireJson, useAction, type ApiRequest } from './api';
import { chatSoundsEnabled, chatSoundsKey, previewChatSound } from './chat-sounds';
import { isAndroid, nativeResume } from './native';
import { loadAndroidPreferences, loadAndroidPromptState, loadNativeNotificationStatus, saveAndroidPreference, saveAndroidTiming } from './native-notifications';
import { automaticDialogBlockers, Button, Feedback, Field, Setting, Spinner } from './ui';
import { deviceTimeZone } from './time';

const notificationsUpdatedEvent = 'virtue-crew-notifications-updated';

const workerPath = '/notification-worker.js';
const androidNotificationsUnavailable = 'Android notifications are currently unavailable.';
export const notificationSummary = 'Want a heads-up when someone messages you, needs your RSVP, or a meetup is about to start? Choose what you’d like to hear about. You can change these anytime in Profile Settings.';

const groups = [
  ['Chat', [
    ['direct', 'Direct messages', 'When someone sends you a direct message while you’re away from that conversation.'],
    ['mention', 'Chat mentions', 'When someone mentions you or uses @all in Crew Chat or Announcements.'],
    ['crew', 'Crew chat', 'New Crew chat messages, with one alert for messages sent close together.'],
    ['announcements', 'Announcements', 'When the Operator posts an announcement.'],
    ['reaction', 'Chat reactions', 'When someone reacts to your message in Crew Chat, Announcements, or a direct conversation.'],
  ]],
  ['Meetups', [
    ['invitation', 'Meetup invitations', 'When a new meetup or quick invite is posted for the crew.'],
    ['proposal', 'Meetup times to vote on', 'When you can vote on a new or changed meetup time.'],
    ['confirmed', 'Confirmed meetup updates', 'When a meetup is confirmed or canceled, its time or location changes, you have a welcome update, or a quick invite you’re interested in changes or is canceled.'],
    ['reminder', 'Starting-soon reminders (1 hour)', 'One hour before confirmed meetups you organize or mark as “Yes” or “Maybe”.'],
    ['rsvp', 'RSVPs for meetups I organize', 'When someone adds, changes, or removes an RSVP for a meetup you organize, or adds or withdraws interest in your quick invite.'],
  ]],
  ['Daily Check-in', [
    ['checkin', 'Daily check-in reminders', 'Two reminders to check in with your crew each day.'],
  ]],
  ['Personal', [
    ['connection-reminder', 'Personal connection reminders', 'When a private reminder you set is due.'],
  ]],
] as const;

export type NotificationCategory = typeof groups[number][1][number][0];
type NotificationPreference = NotificationCategory | 'all' | 'essentials';
export const essentialCategories: readonly NotificationCategory[] = ['direct', 'mention', 'invitation', 'proposal', 'confirmed', 'reminder'];
type TimingSchedule = { quietHours: { from: string; until: string } | null; checkinTimes: [string, string] };
export type NotificationTiming = TimingSchedule & { snoozeUntil: number | null };
export type TimingUpdate = Partial<NotificationTiming> & { pauseHours?: 1 | 24 };
type NotificationStatus = { categories: NotificationCategory[]; timing?: NotificationTiming; occupied?: boolean };
const defaultTiming: NotificationTiming = { quietHours: null, checkinTimes: ['08:30', '18:30'], snoozeUntil: null };
type NotificationDevice = { publicKey: string; registration: ServiceWorkerRegistration; subscription: PushSubscription | null };

function timingError(first: string, second: string, incomplete: string, same: string) {
  if (![first, second].every(time => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) return incomplete;
  return first === second ? same : '';
}

const minute = 60_000;
const hour = 60 * minute;
const week = 7 * 24 * hour;

export function NotificationPrompt({ api, memberId, paused, showSaveSuccess }: {
  api: ApiRequest; memberId: number; paused: boolean; showSaveSuccess?: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const schedule = useRef({ nextCheck: 0, claimed: false });
  const enableAction = useAction();
  const [promptMode, setPromptMode] = useState<{ canEnable: boolean }>({ canEnable: false });
  const [promptOpen, setPromptOpen] = useState(false);

  const canShowPrompt = () => document.visibilityState === 'visible' && !document.querySelector(automaticDialogBlockers);

  useEffect(() => {
    if (paused) setPromptOpen(false);
    return () => setPromptOpen(false);
  }, [paused]);

  useEffect(() => {
    const node = dialog.current;
    if (!node || paused || !promptOpen) return;
    if (!node.open && canShowPrompt()) node.showModal();
  }, [paused, promptOpen]);

  useEffect(() => {
    const node = dialog.current;
    if (paused || !node) return;
    const controller = new AbortController();
    const { signal } = controller;
    const prompt = schedule.current;
    let checking = false;
    const canShow = () => document.visibilityState === 'visible' && !document.querySelector(automaticDialogBlockers);
    const check = async () => {
      if (checking || (!prompt.claimed && Date.now() < prompt.nextCheck) || !canShow()) return;
      if (!prompt.claimed) {
        checking = true;
        const now = Date.now();
        try {
          if (isAndroid) {
            const androidState = await loadAndroidPromptState(api, memberId, signal);
            if (!androidState.available) {
              if (!signal.aborted) prompt.nextCheck = now + hour;
              return;
            }
            if (signal.aborted) return;
            const result = await api<{ show: boolean }>('/notifications/prompt', {
              method: 'POST', headers: { 'X-Notification-Member-Id': String(memberId) }, signal,
            });
            if (signal.aborted) return;
            prompt.claimed = Boolean(result?.show);
            prompt.nextCheck = now + (prompt.claimed ? week : hour);
            if (prompt.claimed) {
              setPromptMode({ canEnable: androidState.canEnable });
            }
          } else {
            const result = await api<{ show: boolean }>('/notifications/prompt', {
              method: 'POST', headers: { 'X-Notification-Member-Id': String(memberId) }, signal,
            });
            if (signal.aborted) return;
            prompt.claimed = Boolean(result?.show);
            prompt.nextCheck = now + (prompt.claimed ? week : hour);
            if (prompt.claimed) {
              let canEnable = !pushUnavailable() && window.Notification?.permission !== 'denied';
              if (canEnable) {
                try {
                  const registration = await navigator.serviceWorker?.getRegistration(workerPath);
                  const subscription = await registration?.pushManager?.getSubscription();
                  if (subscription) {
                    const status = requireJson(await api<NotificationStatus>('/notifications/status', {
                      method: 'POST', body: { endpoint: subscription.endpoint }, signal,
                    }));
                    if (status.occupied) canEnable = false;
                  }
                } catch {
                  canEnable = false;
                }
              }
              if (signal.aborted) return;
              setPromptMode({ canEnable });
            }
          }
        } catch {
          if (!signal.aborted) prompt.nextCheck = now + minute;
        } finally {
          checking = false;
        }
      }
      if (prompt.claimed && canShow()) {
        prompt.claimed = false;
        enableAction.clear();
        setPromptOpen(true);
      } else if (promptOpen && !node.open && canShow()) {
        node.showModal();
      }
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-state', 'data-release-editing'],
    });
    window.addEventListener('focus', check, { signal });
    document.addEventListener('visibilitychange', check, { signal });
    const interval = window.setInterval(check, minute);
    void check();
    return () => {
      controller.abort();
      observer.disconnect();
      window.clearInterval(interval);
    };
  }, [api, memberId, paused]);

  function enableEssentials() {
    enableAction.run(async () => {
      if (isAndroid) {
        const status = await loadNativeNotificationStatus(api, memberId);
        await saveAndroidPreference<NotificationCategory>(api, memberId, 'essentials', true, status.bindingId);
      } else {
        let permission = Notification.permission;
        if (permission === 'default') permission = await Notification.requestPermission();
        if (permission === 'denied') throw new Error(deniedGuidance());
        if (permission !== 'granted') throw new Error('Allow notifications when prompted to turn on this option.');
        const [key, registration] = await Promise.all([
          api<{ publicKey: string }>('/notifications/key'),
          navigator.serviceWorker.register(workerPath).then(() => navigator.serviceWorker.ready),
        ]);
        const { publicKey } = requireJson(key);
        const subscription = (await registration.pushManager.getSubscription()) ?? await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: publicKey,
        });
        requireJson(await api<NotificationStatus>('/notifications/preferences', {
          method: 'POST', headers: { 'X-Notification-Member-Id': String(memberId) },
          body: { subscription: subscription.toJSON(), category: 'essentials', enabled: true, timeZone: deviceTimeZone() },
        }));
      }
      setPromptOpen(false);
      dialog.current?.close();
      showSaveSuccess?.('Notification settings saved.');
      window.dispatchEvent(new Event(notificationsUpdatedEvent));
    });
  }

  return paused ? null : (
    <dialog className="dialog" ref={dialog} aria-labelledby="notification-prompt-title" aria-describedby="notification-prompt-copy"
      onClose={() => setPromptOpen(false)}
      onCancel={event => { if (enableAction.pending) event.preventDefault(); }}>
      {promptMode.canEnable ? <>
        <h2 id="notification-prompt-title" className="text-lg font-semibold">Want a heads-up when plans change?</h2>
        <p id="notification-prompt-copy" className="mt-2 text-sm text-muted">
          Get messages to you, meetup plans, and reminders on this device. Everything else stays off.
        </p>
        <Feedback action={enableAction} className="empty:mt-0 empty:min-h-0" />
        <div className="mt-4 grid gap-2">
          <Button className="w-full" pending={enableAction.pending} disabled={enableAction.pending} onClick={enableEssentials}>
            <Bell aria-hidden="true" className="size-4 shrink-0" />Turn On the Essentials
          </Button>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="quiet" disabled={enableAction.pending} onClick={() => dialog.current?.close()}>Not Now</Button>
            <Link className={`button quiet${enableAction.pending ? ' pointer-events-none opacity-60' : ''}`}
              aria-disabled={enableAction.pending || undefined} tabIndex={enableAction.pending ? -1 : undefined}
              to="/profile#notifications" onClick={event => {
                if (enableAction.pending) {
                  event.preventDefault();
                  return;
                }
                dialog.current?.close();
              }}>Customize</Link>
          </div>
        </div>
      </> : <>
        <h2 id="notification-prompt-title" className="text-lg font-semibold">Stay in touch</h2>
        <p id="notification-prompt-copy" className="mt-2">
          Turn on notifications to keep up with your crew. Choose what you’d like to hear about in your profile.
        </p>
        <form method="dialog" className="dialog-actions">
          <Button type="submit" variant="quiet">Not Now</Button>
          <Link className="button primary" to="/profile#notifications" onClick={() => dialog.current?.close()}>Choose notifications</Link>
        </form>
      </>}
    </dialog>
  );
}

declare global {
  interface Navigator {
    readonly standalone?: boolean;
  }
}

export function notificationPlatform() {
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/i.test(navigator.userAgent)) return 'android';
  return 'desktop';
}

function needsIosInstall() {
  return notificationPlatform() === 'ios' && navigator.standalone !== true && !matchMedia('(display-mode: standalone)').matches;
}

function deniedGuidance() {
  if (notificationPlatform() === 'ios') return 'Notifications are blocked. Open Settings > Notifications > Virtue Crew and allow notifications, then try again.';
  if (notificationPlatform() === 'android') return 'Notifications are blocked. In Chrome, open … > Settings > Site settings > Notifications and allow this site. In Android Settings > Apps > Chrome > Notifications, allow notifications, then try again.';
  return 'Notifications are blocked. Allow them in your browser or device settings and try again.';
}

export function pushUnavailable() {
  if (isAndroid) return '';
  if (!window.isSecureContext) return 'Notifications require a secure connection. Open this site using HTTPS and try again.';
  if (needsIosInstall()) return 'To get notifications on this device, add Virtue Crew to your Home Screen and open it from there.';
  if (!navigator.serviceWorker || !window.PushManager || !window.Notification) {
    if (notificationPlatform() === 'android') return 'This browser does not support notifications here. Open this site in a current version of Chrome, outside an in-app browser and Incognito, then try notifications again. Android does not require adding it to your Home Screen.';
    return 'This browser does not support notifications here.';
  }
  return '';
}

export async function clearDeviceNotifications() {
  if (isAndroid) return;
  const registration = await navigator.serviceWorker?.getRegistration(workerPath);
  if (!registration) return;
  await Promise.allSettled([
    registration.getNotifications?.().then(notifications => notifications.forEach(notification => notification.close())),
    registration.pushManager?.getSubscription().then(subscription => subscription?.unsubscribe()),
  ]);
}

export function useNotifications(api: ApiRequest, memberId: number, showSaveSuccess: (message: string) => void, active = true) {
  const [android, setAndroid] = useState<{ available: boolean; bindingId?: string; permissionWarning: string }>();
  const webUnavailable = active && !isAndroid ? pushUnavailable() : '';
  const unavailable = active && android?.available === false ? androidNotificationsUnavailable : webUnavailable;
  const [device, setDevice] = useState<NotificationDevice | null>(null);
  const [categories, setCategories] = useState<NotificationCategory[]>([]);
  const [timing, setTiming] = useState(defaultTiming);
  const [draft, setDraft] = useState<Partial<TimingSchedule>>({});
  const lastTimingUpdate = useRef<TimingUpdate>();
  const [loadError, setLoadError] = useState('');
  const [revision, setRevision] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const saveRevision = useRef(0);
  const [changedPreference, setChangedPreference] = useState<{ category: NotificationPreference; enabled: boolean }>();
  const feedbackCategory = useRef<NotificationPreference>();
  const change = useAction();
  const timingAction = useAction();
  if (!change.pending) feedbackCategory.current = changedPreference?.category;
  const checkinEnabled = categories.includes('checkin');
  const quiet = draft.quietHours === undefined ? timing.quietHours : draft.quietHours;
  const times = draft.checkinTimes ?? timing.checkinTimes;
  const quietChanged = quiet?.from !== timing.quietHours?.from || quiet?.until !== timing.quietHours?.until;
  const timesChanged = checkinEnabled && (times[0] !== timing.checkinTimes[0] || times[1] !== timing.checkinTimes[1]);
  // A draft that matches the old timing may be a newer edit while a save is in flight.
  const keepQuietDraft = categories.length > 0 && (quietChanged || timingAction.pending);
  const keepTimesDraft = checkinEnabled && (timesChanged || timingAction.pending);
  if ((!keepQuietDraft && draft.quietHours !== undefined) || (!keepTimesDraft && draft.checkinTimes !== undefined)) {
    setDraft({
      quietHours: keepQuietDraft ? draft.quietHours : undefined,
      checkinTimes: keepTimesDraft ? draft.checkinTimes : undefined,
    });
  }
  const quietError = quietChanged && quiet ? timingError(quiet.from, quiet.until,
    'Enter a start and end time for Quiet Hours.', 'Quiet Hours must start and end at different times.') : '';
  const timesError = timesChanged ? timingError(times[0], times[1],
    'Enter both check-in times.', 'Choose two different check-in times.') : '';
  const quietUpdate = quietChanged && !quietError ? quiet : undefined;
  const timesUpdate = timesChanged && !timesError ? times : undefined;
  const scheduleReady = quietUpdate !== undefined || timesUpdate !== undefined;
  const scheduleFailed = scheduleReady && Boolean(timingAction.error) &&
    lastTimingUpdate.current?.quietHours === quietUpdate && lastTimingUpdate.current?.checkinTimes === timesUpdate;
  const subscription = device?.subscription;
  const bindingId = android?.bindingId;
  const canSaveSchedule = active && !unavailable && !loadError && categories.length > 0 &&
    Boolean(subscription || bindingId) && !change.pending && scheduleReady && !scheduleFailed;
  const saveImmediately = quietUpdate !== undefined && (quietUpdate === null || timing.quietHours === null);

  useEffect(() => {
    if (!active || webUnavailable) return;
    const controller = new AbortController();
    const { signal } = controller;
    const startedSaveRevision = saveRevision.current;
    async function load() {
      if (isAndroid) {
        const settings = await loadAndroidPreferences<NotificationCategory>(api, memberId, signal);
        if (!signal.aborted && startedSaveRevision === saveRevision.current && settings) {
          setAndroid({ ...settings.status, permissionWarning: settings.permissionWarning });
          setCategories(settings.categories);
          setTiming(settings.status.timing ?? defaultTiming);
        }
        return;
      }
      const [key, registration] = await Promise.all([
        api<{ publicKey: string }>('/notifications/key', { signal }),
        navigator.serviceWorker.register(workerPath).then(() => navigator.serviceWorker.ready),
      ]);
      const subscription = await registration.pushManager.getSubscription();
      const { publicKey } = requireJson(key);
      const { categories, occupied, timing }: NotificationStatus = subscription ? requireJson(await api<NotificationStatus>('/notifications/status', {
        method: 'POST', body: { endpoint: subscription.endpoint }, signal,
      })) : { categories: [] };
      if (occupied) throw new Error('Notifications on this browser are registered to another session. Sign out of that session to use this device.');
      if (signal.aborted || startedSaveRevision !== saveRevision.current) return;
      setDevice({ publicKey, registration, subscription });
      setCategories(Notification.permission === 'granted' ? categories : []);
      setTiming(timing ?? defaultTiming);
    }
    load().then(() => {
      if (!signal.aborted) setLoadError('');
    }).catch((error: unknown) => {
      if (!signal.aborted) setLoadError(requestError(error).message);
    }).finally(() => {
      if (!signal.aborted) setRetrying(false);
    });
    return () => controller.abort();
  }, [active, api, memberId, webUnavailable, revision]);

  useEffect(() => {
    if (!active) return;
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener(notificationsUpdatedEvent, refresh);
    window.addEventListener('focus', refresh);
    if (isAndroid) window.addEventListener(nativeResume, refresh);
    let permissionStatus: PermissionStatus | undefined;
    let activeListener = true;
    if (!isAndroid && navigator.permissions?.query) {
      void navigator.permissions.query({ name: 'notifications' }).then(status => {
        if (!activeListener) return;
        permissionStatus = status;
        status.addEventListener('change', refresh);
      }).catch(() => {});
    }
    return () => {
      activeListener = false;
      window.removeEventListener(notificationsUpdatedEvent, refresh);
      window.removeEventListener('focus', refresh);
      if (isAndroid) window.removeEventListener(nativeResume, refresh);
      permissionStatus?.removeEventListener('change', refresh);
    };
  }, [active]);

  function setCategory(category: NotificationPreference, enabled: boolean) {
    if (!device && !android) return;
    saveRevision.current++;
    change.run(async () => {
      setChangedPreference({ category, enabled });
      function confirmPreferenceSave(categories: NotificationCategory[]) {
        if (!enabled && !categories.length) {
          timingAction.clear();
          showSaveSuccess('Notifications are off. Timing was reset.');
        } else {
          showSaveSuccess('Notification settings saved.');
        }
      }
      if (android) {
        try {
          const saved = await saveAndroidPreference<NotificationCategory>(api, memberId, category, enabled, android.bindingId);
          if (!enabled) {
            setCategories(current => current.filter(category => saved.categories.includes(category)));
            setTiming(saved.timing ?? defaultTiming);
          }
          confirmPreferenceSave(saved.categories);
        } finally {
          setRevision(value => value + 1);
        }
        return;
      }
      if (!device) return;
      let subscription = device.subscription;
      if (enabled) {
        let permission = Notification.permission;
        if (permission === 'default') permission = await Notification.requestPermission();
        if (permission === 'denied') throw new Error(deniedGuidance());
        if (permission !== 'granted') throw new Error('Allow notifications when prompted to turn on this option.');
        subscription ??= await device.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: device.publicKey,
        });
      }
      if (!subscription && category === 'all' && !enabled) return;
      if (!subscription) throw new Error('This browser has no active notification subscription.');
      if (subscription !== device.subscription) setDevice({ ...device, subscription });
      const saved = requireJson(await api<NotificationStatus>('/notifications/preferences', {
        method: 'POST', headers: { 'X-Notification-Member-Id': String(memberId) },
        body: { subscription: subscription.toJSON(), category, enabled, timeZone: deviceTimeZone() },
      }));
      setCategories(saved.categories);
      setTiming(saved.timing ?? defaultTiming);
      confirmPreferenceSave(saved.categories);
    });
  }

  function saveTiming(update: TimingUpdate, message: string) {
    if (!subscription && !bindingId) return;
    timingAction.run(async () => {
      lastTimingUpdate.current = update;
      const saved = bindingId ? await saveAndroidTiming(api, memberId, bindingId, update) : requireJson(await api<NotificationStatus>('/notifications/timing', {
        method: 'POST', headers: { 'X-Notification-Member-Id': String(memberId) },
        body: { endpoint: subscription?.endpoint, ...update },
      }));
      setTiming(saved.timing ?? defaultTiming);
      showSaveSuccess(message);
    });
  }

  function saveSchedule() {
    saveTiming({ quietHours: quietUpdate, checkinTimes: timesUpdate }, 'Notification timing saved.');
  }

  useEffect(() => {
    if (!canSaveSchedule || timingAction.pending) return;
    const timer = window.setTimeout(saveSchedule, saveImmediately ? 0 : 300);
    return () => window.clearTimeout(timer);
  }, [canSaveSchedule, timingAction.pending, quietUpdate, timesUpdate, saveImmediately, subscription, bindingId, api, memberId]);

  return {
    categories, setCategory, changedPreference, feedbackCategory: feedbackCategory.current, action: change, unavailable, loadError,
    timing, timingAction, pendingTiming: timingAction.pending ? lastTimingUpdate.current : undefined,
    saveTiming, quiet, times, quietError, timesError, checkinEnabled,
    scheduleFailed, saveSchedule, timingDirty: quietChanged || timesChanged,
    timingSaving: canSaveSchedule || timingAction.pending,
    editTiming(update: Partial<TimingSchedule>) {
      if (!timingAction.pending) timingAction.clear();
      setDraft(current => ({ ...current, ...update }));
    },
    loading: !device && !android && !unavailable && !loadError,
    permissionWarning: android?.permissionWarning,
    canDisableUnavailable: Boolean(android?.bindingId),
    retrying,
    retry() {
      change.clear();
      setRetrying(true);
      setRevision(value => value + 1);
    },
  };
}

function ChatSoundsSetting({ disabled, showSaveSuccess }: { disabled?: boolean; showSaveSuccess: (message: string) => void }) {
  const [checked, setChecked] = useState(chatSoundsEnabled);
  const [previewError, setPreviewError] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === chatSoundsKey || event.key === null) setChecked(chatSoundsEnabled());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  return <>
    <Setting title="Chat sounds"
      description={isAndroid
        ? 'Hear new messages while the app is open. Android handles sound for enabled chat notifications. Allow notifications and sound in Android settings.'
        : 'Play a sound while the site is open, including in a background tab. When the site is closed or suspended, allow chat notifications on this device and check your system sound settings.'}
      checked={checked} disabled={disabled} onCheckedChange={enabled => {
        try {
          localStorage.setItem(chatSoundsKey, enabled ? 'on' : 'off');
          setChecked(enabled);
          setError('');
          showSaveSuccess(enabled ? 'Chat sounds turned on.' : 'Chat sounds turned off.');
        } catch {
          setError('Could not save chat sounds on this device. Try again.');
        }
      }} />
    <Button variant="quiet" disabled={disabled} onClick={() => {
      setPreviewError('');
      void previewChatSound().catch(() => setPreviewError('Could not play the sound. Check your browser audio settings and try again.'));
    }}>Play sound</Button>
    {previewError && <p className="text-sm text-error" role="alert">{previewError}</p>}
    {error && <p className="text-sm text-error" role="alert">{error}</p>}
  </>;
}

export function NotificationSettings({ notifications, title, disabled, showSaveSuccess, sectionRef }: {
  notifications: ReturnType<typeof useNotifications>; title?: boolean; disabled?: boolean;
  showSaveSuccess?: (message: string) => void; sectionRef?: RefObject<HTMLElement>;
}) {
  const { categories, setCategory, changedPreference, feedbackCategory, action, unavailable, loadError, loading, retry, retrying,
    permissionWarning, canDisableUnavailable, timing, timingAction, pendingTiming, saveTiming, quiet, times, quietError, timesError,
    checkinEnabled, scheduleFailed, saveSchedule, timingDirty, editTiming } = notifications;
  const changedCategory = changedPreference?.category;
  const allPending = action.pending && changedCategory === 'all';
  const essentialsPending = action.pending && changedCategory === 'essentials';
  const busy = disabled || Boolean(loadError) || loading || action.pending;
  const controlsDisabled = busy || timingAction.pending;
  const timingDisabled = busy || Boolean(unavailable) || !categories.length;
  const GroupHeading = title ? 'h3' : 'h2';
  const groupIcons = { Chat: MessageCircle, Meetups: CalendarDays, 'Daily Check-in': CalendarCheck, Personal: Users } as const;
  const resetDescription = useId();
  const checkinErrorId = useId();
  const quietErrorId = useId();
  const [, refreshClock] = useState(0);
  const zone = deviceTimeZone();
  const resumeAt = timing.snoozeUntil;
  const paused = resumeAt !== null && resumeAt > Date.now();

  useEffect(() => {
    if (!paused) return;
    const timer = window.setTimeout(() => refreshClock(clock => clock + 1), Math.max(0, resumeAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [paused, resumeAt]);

  return (
    <section ref={sectionRef} tabIndex={sectionRef ? -1 : undefined} className={title ? 'mt-6' : undefined} aria-labelledby={title ? 'notifications' : 'setup-title'}>
      {title && <>
        <h2 id="notifications" tabIndex={-1}>Notifications</h2>
        <p className="subtitle mt-2">{notificationSummary}</p>
      </>}
      {unavailable && <div className="note mt-3">
        <p>{unavailable}</p>
        {!isAndroid && window.isSecureContext && needsIosInstall() && <>
          <p className="mt-2">Notifications require iOS or iPadOS 16.4 or later.</p>
          <ol className="list-decimal ml-5 mt-2 space-y-1">
            <li>Open Virtue Crew in Safari.</li>
            <li>Tap Share (the square with an up arrow); it may be in the … menu.</li>
            <li>Tap Add to Home Screen. If it is missing, tap Edit Actions to add it.</li>
            <li>Leave Open as Web App on if shown, then tap Add.</li>
            <li>Return to your Home Screen and tap the Virtue Crew icon.</li>
            <li>Sign in if needed, enable notifications, and tap Allow when prompted.</li>
          </ol>
        </>}
      </div>}
      {permissionWarning && <p className="note mt-3">{permissionWarning}</p>}
      {!isAndroid && !unavailable && window.Notification?.permission === 'denied' && <p className="note mt-3">{deniedGuidance()}</p>}
      {loadError && <div className="mt-3">
        <p role="alert" className="text-error">{loadError}</p>
        <Button className="mt-2" variant="quiet" disabled={retrying} pending={retrying} onClick={retry}>Try again</Button>
      </div>}
      <div className="notification-settings mt-3" onKeyDown={event => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
      }}>
        <p id={resetDescription} className="text-sm text-muted mb-2">Turning off all notifications resets timing on this device.</p>
        <div className="flex flex-wrap gap-2">
          <Button pending={essentialsPending} disabled={controlsDisabled || Boolean(unavailable)}
            onClick={() => setCategory('essentials', true)}>Turn On the Essentials</Button>
          <Button variant="quiet" pending={allPending && changedPreference?.enabled === false}
            disabled={controlsDisabled || Boolean(unavailable && !canDisableUnavailable)} aria-describedby={resetDescription} onClick={() => setCategory('all', false)}>Disable all notifications</Button>
          <Button variant="quiet" pending={allPending && changedPreference?.enabled === true}
            disabled={controlsDisabled || Boolean(unavailable)} onClick={() => setCategory('all', true)}>Enable all notifications</Button>
        </div>
        {(feedbackCategory === 'all' || feedbackCategory === 'essentials') && <Feedback action={action} className="empty:mt-0 empty:min-h-0" />}
        {groups.map(([name, settings]) => {
          const Icon = groupIcons[name];
          return <div key={name} role="group" aria-label={name} className="panel mt-6">
          <GroupHeading className="mb-4 flex items-center gap-2 text-base font-semibold">
            <Icon aria-hidden="true" className="size-4 shrink-0 text-primary" />{name}
          </GroupHeading>
          {settings.map(([category, label, description]) => <Fragment key={category}>
            <Setting title={label} description={description} pending={action.pending && category === changedCategory}
              checked={categories.includes(category)} onCheckedChange={enabled => setCategory(category, enabled)}
              disabled={controlsDisabled || Boolean(unavailable)} />
            {title && category === feedbackCategory && <Feedback action={action} className="empty:mt-0 empty:min-h-0" />}
          </Fragment>)}
          {name === 'Chat' && showSaveSuccess && <ChatSoundsSetting disabled={disabled} showSaveSuccess={showSaveSuccess} />}
          {name === 'Daily Check-in' && <div role="group" aria-label="Check-in Times" aria-busy={Boolean(pendingTiming?.checkinTimes && !scheduleFailed) || undefined} className="space-y-2">
            <p className="relative pr-6 text-[13px] font-semibold">Check-in Times
              {pendingTiming?.checkinTimes && !scheduleFailed && <Spinner className="absolute inset-y-0 right-0 my-auto" />}
            </p>
            {checkinEnabled && <p className="hint">Choose two different times in this device’s local time.</p>}
            <div className="flex flex-wrap gap-3">
              <Field label="First Check-in Time" type="time" value={times[0]} disabled={timingDisabled || !checkinEnabled}
                aria-invalid={Boolean(timesError) || undefined}
                aria-errormessage={timesError ? checkinErrorId : undefined}
                onChange={event => editTiming({ checkinTimes: [event.target.value, times[1]] })} />
              <Field label="Second Check-in Time" type="time" value={times[1]} disabled={timingDisabled || !checkinEnabled}
                aria-invalid={Boolean(timesError) || undefined}
                aria-errormessage={timesError ? checkinErrorId : undefined}
                onChange={event => editTiming({ checkinTimes: [times[0], event.target.value] })} />
            </div>
            {timesError && <p id={checkinErrorId} className="text-sm text-error" role="alert">{timesError}</p>}
          </div>}
        </div>;
        })}
        <div role="group" aria-label="Notification Timing" className="panel mt-6"
          data-release-editing={timingDirty || timingAction.pending || undefined}>
          <GroupHeading className="mb-4 flex items-center gap-2 text-base font-semibold">
            <Clock aria-hidden="true" className="size-4 shrink-0 text-primary" />Notification Timing
          </GroupHeading>
          <div className="space-y-3 border-t border-border [&>.setting]:border-t-0">
            {!categories.length && <p className="pt-4 text-sm">Turn on a notification to set the timing for this device.</p>}
            <Setting title="Quiet Hours" description="Skip alerts during these hours each day." pending={pendingTiming?.quietHours !== undefined && !scheduleFailed}
              checked={quiet !== null} disabled={timingDisabled}
              onCheckedChange={enabled => editTiming({ quietHours: enabled ? timing.quietHours ?? { from: '22:00', until: '08:00' } : null })} />
            {quiet && <div className="flex flex-wrap gap-3">
              <Field label="From" type="time" value={quiet.from} disabled={timingDisabled}
                aria-invalid={Boolean(quietError) || undefined}
                aria-errormessage={quietError ? quietErrorId : undefined}
                onChange={event => editTiming({ quietHours: { ...quiet, from: event.target.value } })} />
              <Field label="Until" type="time" value={quiet.until} disabled={timingDisabled}
                aria-invalid={Boolean(quietError) || undefined}
                aria-errormessage={quietError ? quietErrorId : undefined}
                onChange={event => editTiming({ quietHours: { ...quiet, until: event.target.value } })} />
            </div>}
            {quietError && <p id={quietErrorId} className="text-sm text-error" role="alert">{quietError}</p>}
            <div role="group" aria-label="Pause Notifications" className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <p className="mr-auto text-[13px] font-semibold">Pause Notifications</p>
                <Button variant="quiet" className="w-fit shrink-0" pending={pendingTiming?.pauseHours === 1} disabled={timingDisabled || timingAction.pending}
                  onClick={() => saveTiming({ pauseHours: 1 }, 'Notifications paused.')}>1 Hour</Button>
                <Button variant="quiet" className="w-fit shrink-0" pending={pendingTiming?.pauseHours === 24} disabled={timingDisabled || timingAction.pending}
                  onClick={() => saveTiming({ pauseHours: 24 }, 'Notifications paused.')}>24 Hours</Button>
                {paused && <Button variant="quiet" className="w-fit shrink-0" pending={pendingTiming?.snoozeUntil === null} disabled={timingDisabled || timingAction.pending}
                  onClick={() => saveTiming({ snoozeUntil: null }, 'Notification pause ended.')}>Resume Now</Button>}
              </div>
              <div aria-live="polite">
                {paused && <p className="text-sm">Paused until <time dateTime={new Date(resumeAt).toISOString()}>
                  {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium', timeZone: zone }).format(resumeAt)}
                </time> ({zone})</p>}
              </div>
            </div>
            {timingAction.error && <Feedback action={timingAction} />}
            {scheduleFailed && <Button variant="quiet" disabled={timingDisabled || timingAction.pending} pending={timingAction.pending} onClick={saveSchedule}>Retry timing save</Button>}
          </div>
        </div>
      </div>
      {!title && feedbackCategory !== 'all' && feedbackCategory !== 'essentials' && <Feedback action={action} className="empty:mt-0 empty:min-h-0" />}
    </section>
  );
}

export function notificationStepHasGuidance(notifications: ReturnType<typeof useNotifications>) {
  const browserDenied = !isAndroid && !notifications.unavailable && window.Notification?.permission === 'denied';
  return Boolean(notifications.unavailable || notifications.loadError || notifications.permissionWarning || browserDenied);
}

export function SetupNotifications({ notifications, disabled, customized, onCustomize }: {
  notifications: ReturnType<typeof useNotifications>; disabled?: boolean; customized: boolean; onCustomize: () => void;
}) {
  const { categories, setCategory, changedPreference, action, unavailable, loadError, loading, retry, retrying, permissionWarning } = notifications;
  const browserDenied = !isAndroid && !unavailable && window.Notification?.permission === 'denied';
  const denied = Boolean(permissionWarning || browserDenied);
  const busy = disabled || loading || action.pending;
  const essentialsPending = action.pending && changedPreference?.category === 'essentials';
  const allEssentialsOn = essentialCategories.every(category => categories.includes(category));
  const settingsRef = useRef<HTMLElement>(null);
  const statusHeadingRef = useRef<HTMLParagraphElement>(null);
  const guidanceRef = useRef<HTMLParagraphElement>(null);
  const essentialsButtonRef = useRef<HTMLButtonElement>(null);
  const wasCustomized = useRef(customized);
  const wasDenied = useRef(denied);
  const focusAfterSave = useRef(false);
  const focusAfterRetry = useRef(false);

  useEffect(() => {
    if (customized && !wasCustomized.current) settingsRef.current?.focus();
    wasCustomized.current = customized;
  }, [customized]);

  useEffect(() => {
    if (focusAfterSave.current && !action.pending) {
      focusAfterSave.current = false;
      if (!customized && categories.length > 0) statusHeadingRef.current?.focus();
    }
  }, [action.pending, customized, categories.length]);

  useEffect(() => {
    if (denied && !wasDenied.current) {
      guidanceRef.current?.focus();
    } else if (!denied && wasDenied.current && focusAfterRetry.current) {
      focusAfterRetry.current = false;
      if (categories.length > 0) statusHeadingRef.current?.focus();
      else essentialsButtonRef.current?.focus();
    }
    wasDenied.current = denied;
  }, [denied, categories.length]);

  if (customized) return <NotificationSettings notifications={notifications} disabled={disabled} sectionRef={settingsRef} />;

  return (
    <section aria-labelledby="setup-title">
      {unavailable && <div className="note mt-3">
        <p>{unavailable}</p>
        {!isAndroid && window.isSecureContext && needsIosInstall() && <>
          <p className="mt-2">Notifications require iOS or iPadOS 16.4 or later.</p>
          <ol className="list-decimal ml-5 mt-2 space-y-1">
            <li>Open Virtue Crew in Safari.</li>
            <li>Tap Share (the square with an up arrow); it may be in the … menu.</li>
            <li>Tap Add to Home Screen. If it is missing, tap Edit Actions to add it.</li>
            <li>Leave Open as Web App on if shown, then tap Add.</li>
            <li>Return to your Home Screen and tap the Virtue Crew icon.</li>
            <li>Sign in if needed, enable notifications, and tap Allow when prompted.</li>
          </ol>
        </>}
      </div>}
      {denied && <div className="mt-3">
        <p ref={guidanceRef} tabIndex={-1} role="alert" className="note">{permissionWarning || deniedGuidance()}</p>
        <Button className="mt-2" variant="quiet" disabled={retrying} pending={retrying} onClick={() => {
          focusAfterRetry.current = true;
          retry();
        }}>Try again</Button>
      </div>}
      {loadError && <div className="mt-3">
        <p role="alert" className="text-error">{loadError}</p>
        <Button className="mt-2" variant="quiet" disabled={retrying} pending={retrying} onClick={retry}>Try again</Button>
      </div>}
      {!unavailable && !loadError && !denied && (
        categories.length > 0 ? (
          <div className="panel mt-3 grid gap-3">
            <div className="flex items-start gap-3">
              <Check aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
              <div>
                <p ref={statusHeadingRef} tabIndex={-1} className="text-base font-semibold">
                  {allEssentialsOn ? 'The essentials are on' : 'Notifications are on for this device'}
                </p>
                <p className="mt-1 text-sm text-muted">
                  {allEssentialsOn
                    ? 'You’ll hear about messages to you, meetup plans, and reminders on this device.'
                    : 'Some notifications are turned on. You can turn on the essentials or customize your settings.'}
                </p>
              </div>
            </div>
            {!allEssentialsOn && <>
              <Button ref={essentialsButtonRef} className="w-full" pending={essentialsPending} disabled={busy}
                onClick={() => {
                  focusAfterSave.current = true;
                  setCategory('essentials', true);
                }}>
                <Bell aria-hidden="true" className="size-4 shrink-0" />Turn On the Essentials
              </Button>
              <Feedback action={action} className="empty:mt-0 empty:min-h-0" />
            </>}
            <div className="text-center">
              <Button variant="quiet" disabled={busy} onClick={onCustomize}>Customize</Button>
            </div>
          </div>
        ) : (
          <div className="panel mt-3 grid gap-3">
            <div className="flex items-start gap-3">
              <MessageCircle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
              <div>
                <p className="text-base font-semibold">Messages to You</p>
                <p className="text-sm text-muted">Direct messages and mentions</p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <CalendarDays aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
              <div>
                <p className="text-base font-semibold">Meetup Plans</p>
                <p className="text-sm text-muted">Invitations, new times, and changes</p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Clock aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
              <div>
                <p className="text-base font-semibold">Reminders</p>
                <p className="text-sm text-muted">Before meetups you’re going to</p>
              </div>
            </div>
            <Button ref={essentialsButtonRef} className="mt-2 w-full" pending={essentialsPending} disabled={busy}
              onClick={() => {
                focusAfterSave.current = true;
                setCategory('essentials', true);
              }}>
              <Bell aria-hidden="true" className="size-4 shrink-0" />Turn On the Essentials
            </Button>
            <Feedback action={action} className="empty:mt-0 empty:min-h-0" />
            <div className="text-center">
              <Button variant="quiet" disabled={busy} onClick={onCustomize}>Customize</Button>
            </div>
          </div>
        )
      )}
      <p className="mt-4 text-sm text-muted">You can change this anytime in Profile, under Notifications.</p>
    </section>
  );
}
