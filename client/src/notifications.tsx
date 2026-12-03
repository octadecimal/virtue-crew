import { Fragment, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { requestError, requireJson, useAction, type ApiRequest } from './api';
import { isAndroid, nativeResume } from './native';
import { loadAndroidPreferences, loadNativeNotificationStatus, saveAndroidPreference } from './native-notifications';
import { automaticDialogBlockers, Button, Feedback, Setting } from './ui';

const workerPath = '/notification-worker.js';
const androidNotificationsUnavailable = 'Android notifications are currently unavailable.';
export const notificationSummary = 'Want a heads-up when someone messages you, needs your RSVP, or a meetup is about to start? Choose what you’d like to hear about. You can change these anytime in Profile Settings.';

const groups = [
  ['Chat', [
    ['direct', 'Direct messages', 'When someone sends you a direct message while you’re away from that conversation.'],
    ['crew', 'Crew chat', 'New Crew chat messages, with one alert for messages sent close together.'],
    ['mention', 'Chat mentions', 'Get notified when someone mentions you or uses @all in Crew chat.'],
    ['reaction', 'Chat reactions', 'When someone reacts to your message in Crew chat or a direct conversation.'],
  ]],
  ['Meetups', [
    ['invitation', 'Meetup invitations', 'When a new meetup is posted for the crew.'],
    ['proposal', 'Meetup times to vote on', 'When you can vote on a new or changed meetup time.'],
    ['confirmed', 'Confirmed meetup updates', 'When a meetup is confirmed or canceled, or its time or meeting spot changes.'],
    ['rsvp', 'RSVPs for meetups I organize', 'When someone adds, changes, or removes an RSVP for a meetup you organize.'],
    ['reminder', 'Starting-soon reminders (1 hour)', 'One hour before confirmed meetups you organize or mark as “Can make it” or “Maybe”.'],
  ]],
  ['Daily Check-in', [
    ['checkin', 'Daily check-in reminders', 'Reminders to check in with your crew at 8:30 am and 6:30 pm in your local time.'],
  ]],
] as const;

type NotificationCategory = typeof groups[number][1][number][0];
type NotificationPreference = NotificationCategory | 'all';
type NotificationStatus = { categories: NotificationCategory[]; occupied?: boolean };
type NotificationDevice = { publicKey: string; registration: ServiceWorkerRegistration; subscription: PushSubscription | null };

const minute = 60_000;
const hour = 60 * minute;
const week = 7 * 24 * hour;

export function NotificationPrompt({ api, memberId, paused }: { api: ApiRequest; memberId: number; paused: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const schedule = useRef({ nextCheck: 0, claimed: false });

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
          if (isAndroid && !(await loadNativeNotificationStatus(api, memberId, signal)).available) {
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
        } catch {
          if (!signal.aborted) prompt.nextCheck = now + minute;
        } finally {
          checking = false;
        }
      }
      if (prompt.claimed && canShow()) {
        prompt.claimed = false;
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

  return paused ? null : (
    <dialog className="dialog" ref={dialog} aria-labelledby="notification-prompt-title" aria-describedby="notification-prompt-copy">
      <h2 id="notification-prompt-title" className="text-lg font-semibold">Stay in touch</h2>
      <p id="notification-prompt-copy" className="mt-2">
        Turn on notifications to keep up with your crew. Choose what you’d like to hear about in your profile.
      </p>
      <form method="dialog" className="dialog-actions">
        <Button type="submit" variant="quiet">Not now</Button>
        <Link className="button primary" to="/profile#notifications" onClick={() => dialog.current?.close()}>Choose notifications</Link>
      </form>
    </dialog>
  );
}

declare global {
  interface Navigator {
    readonly standalone?: boolean;
  }
}

export function pushUnavailable() {
  if (isAndroid) return '';
  if (navigator.standalone === false && !matchMedia('(display-mode: standalone)').matches) {
    return 'To get notifications on this device, add Virtue Crew to your Home Screen and open it from there.';
  }
  if (!window.isSecureContext || !navigator.serviceWorker || !window.PushManager || !window.Notification) {
    return 'This browser does not support notifications here. On iPhone or iPad, add Virtue Crew to your Home Screen and open it from there.';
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

export function useNotifications(api: ApiRequest, memberId: number, active = true, onSaved?: () => void) {
  const [android, setAndroid] = useState<{ available: boolean; bindingId?: string; permissionWarning: string }>();
  const webUnavailable = active && !isAndroid ? pushUnavailable() : '';
  const unavailable = active && android?.available === false ? androidNotificationsUnavailable : webUnavailable;
  const [device, setDevice] = useState<NotificationDevice | null>(null);
  const [categories, setCategories] = useState<NotificationCategory[]>([]);
  const [loadError, setLoadError] = useState('');
  const [revision, setRevision] = useState(0);
  const [changedCategory, setChangedCategory] = useState<NotificationPreference>();
  const change = useAction();

  useEffect(() => {
    if (!active || webUnavailable) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      if (isAndroid) {
        const settings = await loadAndroidPreferences<NotificationCategory>(api, memberId, signal);
        if (!signal.aborted && settings) {
          setAndroid({ ...settings.status, permissionWarning: settings.permissionWarning });
          setCategories(settings.categories);
        }
        return;
      }
      const [key, registration] = await Promise.all([
        api<{ publicKey: string }>('/notifications/key', { signal }),
        navigator.serviceWorker.register(workerPath).then(() => navigator.serviceWorker.ready),
      ]);
      const subscription = await registration.pushManager.getSubscription();
      const { publicKey } = requireJson(key);
      const { categories, occupied }: NotificationStatus = subscription ? requireJson(await api<NotificationStatus>('/notifications/status', {
        method: 'POST', body: { endpoint: subscription.endpoint }, signal,
      })) : { categories: [] };
      if (occupied) throw new Error('Notifications on this browser are registered to another session. Sign out of that session to use this device.');
      if (signal.aborted) return;
      setDevice({ publicKey, registration, subscription });
      setCategories(Notification.permission === 'granted' ? categories : []);
    }
    load().catch((error: unknown) => {
      if (!signal.aborted) setLoadError(requestError(error).message);
    });
    return () => controller.abort();
  }, [active, api, memberId, webUnavailable, revision]);

  useEffect(() => {
    if (!active || !isAndroid) return;
    const refresh = () => { setLoadError(''); setRevision(value => value + 1); };
    window.addEventListener(nativeResume, refresh);
    return () => window.removeEventListener(nativeResume, refresh);
  }, [active]);

  function setCategory(category: NotificationPreference, enabled: boolean) {
    if (!device && !android) return;
    change.run(async () => {
      setChangedCategory(category);
      if (android) {
        try {
          await saveAndroidPreference<NotificationCategory>(api, memberId, category, enabled, android.bindingId);
          onSaved?.();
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
        if (permission === 'denied') throw new Error('Notifications are blocked. Allow them in your browser or device settings and try again.');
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
        body: { subscription: subscription.toJSON(), category, enabled, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      }));
      setCategories(saved.categories);
      onSaved?.();
    });
  }

  return {
    categories, setCategory, changedCategory, action: change, unavailable, loadError,
    loading: !device && !android && !unavailable && !loadError,
    permissionWarning: android?.permissionWarning,
    canDisableUnavailable: Boolean(android?.bindingId),
    retry() {
      setLoadError('');
      setRevision(revision + 1);
    },
  };
}

export function NotificationSettings({ notifications, title, disabled }: { notifications: ReturnType<typeof useNotifications>; title?: boolean; disabled?: boolean }) {
  const { categories, setCategory, changedCategory, action, unavailable, loadError, loading, retry,
    permissionWarning, canDisableUnavailable } = notifications;
  const controlsDisabled = disabled || Boolean(loadError) || loading || action.pending;
  const GroupHeading = title ? 'h3' : 'h2';
  return (
    <section className={title ? 'mt-6' : undefined} aria-labelledby={title ? 'notifications' : 'setup-title'}>
      {title && <>
        <h2 id="notifications" tabIndex={-1}>Notifications</h2>
        <p className="subtitle mt-2">{notificationSummary}</p>
      </>}
      {unavailable && <p className="note mt-3">{unavailable}</p>}
      {permissionWarning && <p className="note mt-3">{permissionWarning}</p>}
      {loadError && <div className="mt-3">
        <p role="alert" className="text-error">{loadError}</p>
        <Button className="mt-2" variant="quiet" onClick={retry}>Try again</Button>
      </div>}
      <div className="notification-settings mt-3">
        <div className="flex flex-wrap gap-2">
          <Button variant="quiet" disabled={controlsDisabled || Boolean(unavailable && !canDisableUnavailable)} onClick={() => setCategory('all', false)}>Disable all notifications</Button>
          <Button disabled={controlsDisabled || Boolean(unavailable)} onClick={() => setCategory('all', true)}>Enable all notifications</Button>
        </div>
        {changedCategory === 'all' && <Feedback action={action} className="empty:mt-0 empty:min-h-0" />}
        {groups.map(([name, settings]) => <div key={name} role="group" aria-label={name} className="mt-4">
          <GroupHeading className="mb-2 text-primary">{name}</GroupHeading>
          {settings.map(([category, label, description]) => <Fragment key={category}>
            <Setting title={label}
              description={title && action.pending && category === changedCategory ? `${description} Saving…` : description}
              checked={categories.includes(category)} onCheckedChange={enabled => setCategory(category, enabled)}
              disabled={controlsDisabled || Boolean(unavailable)} />
            {title && category === changedCategory && <Feedback action={action} showPending={false} className="empty:mt-0 empty:min-h-0" />}
          </Fragment>)}
        </div>)}
      </div>
      {!title && changedCategory !== 'all' && <Feedback action={action} />}
    </section>
  );
}
