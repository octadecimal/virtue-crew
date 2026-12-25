import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useAction, useResource, type ApiRequest } from './api';
import { automaticDialogBlockers, Button, Spinner } from './ui';

export type ReminderKind = 'schedule' | 'notifications' | 'sobriety';
type Reminder = { id: number; kind: ReminderKind; memberId: number };

const messages = {
  sobriety: {
    title: 'Add your sober date',
    description: 'Add your sober date and choose how to share it so your crew can celebrate your milestones.',
    label: 'Add Sober Date',
    destination: '/profile#privacy',
  },
  schedule: {
    title: 'Review your schedule',
    description: 'Keep your availability up to date so your crew can find meetup times that work for you.',
    label: 'Review Free Time',
    destination: '/free-time',
  },
  notifications: {
    title: 'Review your notifications',
    description: 'Check your notification settings so you don’t miss messages, meetup plans, and updates from your crew.',
    label: 'Review Notifications',
    destination: '/profile#notifications',
  },
};

export function MemberReminder({ api, memberId, hasSobrietyDate, focusContent }: {
  api: ApiRequest; memberId: number; hasSobrietyDate: boolean; focusContent: () => void;
}) {
  const { data, refresh, refreshing } = useResource<{ reminder: Reminder | null }>('/me/reminders', api);
  const [active, setActive] = useState<Reminder | null>(null);
  const shownId = useRef<number>();
  const followed = useRef(false);
  const action = useAction();
  const [following, setFollowing] = useState(false);
  const navigate = useNavigate();
  const candidate = !refreshing && data?.reminder?.memberId === memberId
    && !(hasSobrietyDate && data.reminder.kind === 'sobriety') ? data.reminder : null;

  useEffect(() => {
    if (hasSobrietyDate && data?.reminder?.kind === 'sobriety') shownId.current = data.reminder.id;
    if (hasSobrietyDate && active?.kind === 'sobriety') setActive(null);
  }, [active, data, hasSobrietyDate]);

  useEffect(() => {
    if (active) return;
    const check = () => { if (document.visibilityState === 'visible') refresh(); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) check(); };
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', restored);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.removeEventListener('focus', check);
      window.removeEventListener('pageshow', restored);
      document.removeEventListener('visibilitychange', check);
    };
  }, [active, refresh]);

  useEffect(() => {
    if (active || !candidate || candidate.id === shownId.current) return;
    let cancelled = false;
    const show = () => {
      if (cancelled || document.visibilityState !== 'visible'
        || document.querySelector(automaticDialogBlockers)) return;
      observer.disconnect();
      shownId.current = candidate.id;
      followed.current = false;
      // Let other dialog observers see this modal before they try to open.
      flushSync(() => setActive(candidate));
    };
    const observer = new MutationObserver(show);
    observer.observe(document.body, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-state', 'data-release-editing'],
    });
    queueMicrotask(show);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [active, candidate]);

  if (!active || (hasSobrietyDate && active.kind === 'sobriety')) return null;
  const { title, description, label, destination } = messages[active.kind];

  function acknowledge(reminder: Reminder, next?: string) {
    void action.run(async () => {
      setFollowing(Boolean(next));
      await api(`/me/reminders/${reminder.id}`, { method: 'DELETE' });
      followed.current = Boolean(next);
      setActive(null);
      if (next) navigate(next);
    });
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) acknowledge(active); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" onCloseAutoFocus={event => {
          event.preventDefault();
          if (!followed.current) focusContent();
        }}>
          <Dialog.Title asChild><h2 className="pr-10">{title}</h2></Dialog.Title>
          <Dialog.Description className="subtitle mt-2">{description}</Dialog.Description>
          <Dialog.Close asChild>
            <button type="button" aria-label="Close reminder" disabled={action.pending} aria-busy={(action.pending && !following) || undefined}
              className="reminder-close absolute right-2 top-2 grid size-10 place-items-center rounded-lg bg-transparent text-muted hover:text-foreground">
              {action.pending && !following ? <Spinner /> : <X size={20} aria-hidden="true" />}
            </button>
          </Dialog.Close>
          {action.error && <p role="alert" className="mt-3 text-error">{action.error}</p>}
          <div className="dialog-actions">
            <Button disabled={action.pending} pending={action.pending && following} onClick={() => acknowledge(active, destination)}>{label}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
