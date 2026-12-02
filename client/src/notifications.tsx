import { Fragment, useEffect, useState } from 'react';
import { requestError, requireJson, useAction, type ApiRequest } from './api';
import { Button, Feedback, Setting } from './ui';

const workerPath = '/notification-worker.js';
export const notificationSummary = 'Want a heads-up when someone messages you, needs your RSVP, or a meetup is about to start? Choose what you’d like to hear about. You can change these anytime in Profile Settings.';

const settings = [
  ['direct', 'Direct messages', 'When someone sends you a direct message while you’re away from that conversation.'],
  ['crew', 'Crew chat', 'New Crew chat messages, with one alert for messages sent close together.'],
  ['mention', 'Chat mentions', 'Get notified when someone mentions you or uses @all in Crew chat.'],
  ['invitation', 'Meetup invitations', 'When a new meetup is posted for the crew.'],
  ['proposal', 'Meetup times to vote on', 'When you can vote on a new or changed meetup time.'],
  ['confirmed', 'Confirmed meetup updates', 'When a meetup is confirmed or canceled, or its time or meeting spot changes.'],
  ['rsvp', 'RSVPs for meetups I organize', 'When someone adds, changes, or removes an RSVP for a meetup you organize.'],
  ['reminder', 'Starting-soon reminders (1 hour)', 'One hour before confirmed meetups you organize or mark as “Can make it” or “Maybe”.'],
] as const;

type NotificationCategory = typeof settings[number][0];
type NotificationStatus = { categories: NotificationCategory[]; occupied?: boolean };
type NotificationDevice = { publicKey: string; registration: ServiceWorkerRegistration; subscription: PushSubscription | null };

declare global {
  interface Navigator {
    readonly standalone?: boolean;
  }
}

export function pushUnavailable() {
  if (navigator.standalone === false && !matchMedia('(display-mode: standalone)').matches) {
    return 'To get notifications on this device, add Virtue Crew to your Home Screen and open it from there.';
  }
  if (!window.isSecureContext || !navigator.serviceWorker || !window.PushManager || !window.Notification) {
    return 'This browser does not support notifications here. On iPhone or iPad, add Virtue Crew to your Home Screen and open it from there.';
  }
  return '';
}

export async function clearDeviceNotifications() {
  const registration = await navigator.serviceWorker?.getRegistration(workerPath);
  if (!registration) return;
  await Promise.allSettled([
    registration.getNotifications?.().then(notifications => notifications.forEach(notification => notification.close())),
    registration.pushManager?.getSubscription().then(subscription => subscription?.unsubscribe()),
  ]);
}

export function useNotifications(api: ApiRequest, memberId: number, active = true, onSaved?: () => void) {
  const unavailable = active ? pushUnavailable() : '';
  const [device, setDevice] = useState<NotificationDevice | null>(null);
  const [categories, setCategories] = useState<NotificationCategory[]>([]);
  const [loadError, setLoadError] = useState('');
  const [revision, setRevision] = useState(0);
  const [changedCategory, setChangedCategory] = useState<NotificationCategory>();
  const change = useAction();

  useEffect(() => {
    if (!active || unavailable) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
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
  }, [active, api, unavailable, revision]);

  function setCategory(category: NotificationCategory, enabled: boolean) {
    if (!device) return;
    change.run(async () => {
      if (onSaved) setChangedCategory(category);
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
      if (!subscription) throw new Error('This browser has no active notification subscription.');
      const saved = requireJson(await api<NotificationStatus>('/notifications/preferences', {
        method: 'POST', headers: { 'X-Notification-Member-Id': String(memberId) },
        body: { subscription: subscription.toJSON(), category, enabled },
      }));
      setDevice({ ...device, subscription });
      setCategories(saved.categories);
      onSaved?.();
    });
  }

  return {
    categories, setCategory, changedCategory, action: change, unavailable, loadError,
    loading: !device && !unavailable && !loadError,
    retry() {
      setLoadError('');
      setRevision(revision + 1);
    },
  };
}

export function NotificationSettings({ notifications, title, disabled }: { notifications: ReturnType<typeof useNotifications>; title?: boolean; disabled?: boolean }) {
  const { categories, setCategory, changedCategory, action, unavailable, loadError, loading, retry } = notifications;
  return (
    <section className={title ? 'mt-6' : undefined} aria-labelledby={title ? 'notifications' : 'setup-title'}>
      {title && <>
        <h2 id="notifications" tabIndex={-1}>Notifications</h2>
        <p className="subtitle mt-2">{notificationSummary}</p>
      </>}
      {unavailable && <p className="note mt-3">{unavailable}</p>}
      {loadError && <div className="mt-3">
        <p role="alert" className="text-error">{loadError}</p>
        <Button className="mt-2" variant="quiet" onClick={retry}>Try again</Button>
      </div>}
      <div className="notification-settings mt-3">
        {settings.map(([category, label, description]) => <Fragment key={category}>
          <Setting title={label}
            description={title && action.pending && category === changedCategory ? `${description} Saving…` : description}
            checked={categories.includes(category)} onCheckedChange={enabled => setCategory(category, enabled)}
            disabled={disabled || Boolean(unavailable || loadError) || loading || action.pending} />
          {title && category === changedCategory && <Feedback action={action} showPending={false} className="empty:mt-0 empty:min-h-0" />}
        </Fragment>)}
      </div>
      {!title && <Feedback action={action} />}
    </section>
  );
}
