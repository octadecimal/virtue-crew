import { Bell, Check, MessageCircle, Pencil, Save, Trash2, X, type LucideIcon } from 'lucide-react';
import { Fragment, useCallback, useEffect, useId, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { requireJson, useAction, useResource, type ApiRequest } from './api';
import type { AppContext, CrewMember } from './app-types';
import { nativeResume } from './native';
import { useNotifications } from './notifications';
import { deviceTimeZone, localTimestamp, meetupDateTime, zonedInput, zonedInstants } from './time';
import { Button, ConfirmAction, Feedback, Loading, RequestError, Spinner } from './ui';

export const myRemindersPath = '/crew/my-reminders';
const endpoint = '/me/connection-reminders';
const headers = (viewerId: number) => ({ 'X-Reminder-Member-Id': String(viewerId) });
const week = 7 * 24 * 60 * 60 * 1000;
const inputValue = (dueAt: number, zone: string) => {
  const { date, time } = zonedInput(dueAt, zone);
  return `${date}T${time}`;
};

type ReminderPeer = Pick<CrewMember, 'id' | 'displayName' | 'blocked'>;
type Reminder = { id: number; peerId: number; displayName: string; dueAt: number; note: string };
type ReminderAccess = { api: ApiRequest; viewerId: number; showSaveSuccess: AppContext['showSaveSuccess'] };

export function RemindToConnect({ person, ...access }: ReminderAccess & { person: ReminderPeer }) {
  if (person.id === access.viewerId || person.blocked) return null;
  return <ProfileReminder key={`${access.viewerId}:${person.id}`} person={person} {...access} />;
}

function ProfileReminder({ person, ...access }: ReminderAccess & { person: ReminderPeer }) {
  const [open, setOpen] = useState(false);
  const [existing, setExisting] = useState<Reminder>();
  const read = useAction();
  return <>
    <Button variant="quiet" aria-busy={read.pending} disabled={open || read.pending}
      onClick={() => read.run(async () => {
        const reminders = requireJson(await access.api<Reminder[]>(`${endpoint}?peerId=${person.id}`, {
          headers: headers(access.viewerId),
        }));
        setExisting(reminders[0]);
        setOpen(true);
      })}><ActionIcon icon={Bell} pending={read.pending} /> Remind me to connect</Button>
    <Feedback action={read} />
    {open && <ReminderForm key={existing?.id ?? 'new'} {...access} peerId={person.id} displayName={person.displayName}
      reminder={existing} onClose={() => setOpen(false)} onExisting={setExisting} />}
  </>;
}

function ReminderForm({ api, viewerId, showSaveSuccess, peerId, displayName, reminder, onClose, onExisting, disabled }: ReminderAccess & {
  peerId: number; displayName: string; reminder?: Reminder; onClose: () => void;
  onExisting?: (reminder: Reminder) => void; disabled?: boolean;
}) {
  const heading = useId();
  const save = useAction();
  const [zone] = useState(deviceTimeZone);
  const [defaultDue] = useState(() => Math.floor((Date.now() + week) / 60_000) * 60_000);
  const [initial] = useState(() => inputValue(reminder?.dueAt ?? defaultDue, zone));
  const [local, setLocal] = useState(initial);
  const originalChoice = new Date(Math.floor((reminder?.dueAt ?? defaultDue) / 60_000) * 60_000).toISOString();
  const [choice, setChoice] = useState(originalChoice);
  const [note, setNote] = useState(reminder?.note ?? '');
  const notifications = useNotifications(api, viewerId, showSaveSuccess);
  const status = notifications.unavailable || notifications.permissionWarning ? 'Device alerts are unavailable.'
    : notifications.loading || notifications.loadError ? 'Device alert status is unavailable right now.'
      : notifications.categories.includes('connection-reminder') ? 'Device alerts are enabled. Pause and Quiet Hours still apply.'
        : 'Personal connection alerts are off on this device.';
  const unchanged = reminder && local === initial && choice === originalChoice;
  const [date, time] = local.split('T');
  const options = local ? zonedInstants(date, time, zone) : [];
  const dueAt = unchanged ? reminder.dueAt : Date.parse(choice || (options.length === 1 ? options[0] : ''));
  const dateError = unchanged ? '' : !local ? 'Choose a date and time.'
    : !options.length ? 'This local time does not exist. Choose another time.'
      : options.length > 1 && !choice ? 'This local time occurs twice. Choose which occurrence you want.'
        : dueAt <= Date.now() ? 'Choose a future date and time.' : '';

  return (
    <form className="reminder-form" aria-labelledby={heading} onSubmit={event => {
      event.preventDefault();
      if (disabled || dateError) return;
      void save.run(async () => {
        const options = { headers: headers(viewerId), body: { note, ...(unchanged ? {} : { dueAt }) } };
        if (reminder) await api(`${endpoint}/${reminder.id}`, { method: 'PATCH', ...options });
        else {
          const result = requireJson(await api<{ reminder: Reminder; created: boolean }>(endpoint, {
            ...options, method: 'POST', body: { ...options.body, peerId },
          }));
          if (!result.created) {
            onExisting?.(result.reminder);
            return;
          }
        }
        onClose();
        showSaveSuccess('Reminder saved.');
      });
    }}>
      <header className="space-y-1 break-words">
        <h3 id={heading} className="font-semibold">{reminder ? 'Edit reminder' : 'New reminder'} for {displayName}</h3>
        <p className="text-sm text-muted">Only you can see this reminder and its note. {displayName} won’t see it or be notified.</p>
      </header>
      <div className="space-y-2">
        <label className="block">
          <span>Due date and time</span>
          <input className="control mt-1" type="datetime-local" required value={local} disabled={save.pending}
            aria-describedby={`${heading}-time`} onChange={event => { setLocal(event.target.value); setChoice(''); }} />
        </label>
        {options.length > 1 && <label className="block">
          <span>Time occurrence</span>
          <select className="control mt-1" value={choice} onChange={event => setChoice(event.target.value)} disabled={save.pending}>
            <option value="">Choose an occurrence</option>
            {options.map((instant, index) => <option key={instant} value={instant}>
              {index === 0 ? 'First' : 'Second'} · {localTimestamp(instant, { timeZone: zone })}
            </option>)}
          </select>
        </label>}
        <div id={`${heading}-time`} className="grid gap-1 text-sm text-muted">
          {dateError ? <p className="text-error" role="status">{dateError}</p>
            : <p>{meetupDateTime(dueAt, { timeZone: zone, planningTimeZone: zone })}</p>}
          <p className="text-xs">{zone}</p>
        </div>
      </div>
      <label className="block">
        <span>Private note (optional)</span>
        <textarea className="control mt-1" rows={3} maxLength={240} value={note} disabled={save.pending}
          onChange={event => setNote(event.target.value)} />
      </label>
      <div className="reminder-guidance">
        <p>{status} <Link className="text-link" to="/profile#notifications">Notification settings</Link></p>
        <p>Paused notifications and Quiet Hours skip alerts. Your reminder stays in My Reminders until you remove it.</p>
      </div>
      <footer>
        <Feedback action={save} />
        <div className="reminder-form-actions">
          <Button type="submit" disabled={disabled || save.pending || Boolean(dateError)} aria-busy={save.pending}>
            <ActionIcon icon={Save} pending={save.pending} /> Save reminder
          </Button>
          <Button variant="quiet" disabled={save.pending} onClick={onClose}><ActionIcon icon={X} /> Cancel</Button>
        </div>
      </footer>
    </form>
  );
}

function ActionIcon({ icon: Icon, pending }: { icon: LucideIcon; pending?: boolean }) {
  return pending ? <Spinner /> : <Icon size={16} aria-hidden="true" />;
}

export function MyReminders() {
  const { api, member, chat, showSaveSuccess } = useOutletContext<AppContext>();
  const viewerId = member.id;
  const read = useCallback((path: string, options: { signal?: AbortSignal | null }) =>
    api<Reminder[]>(path, { ...options, headers: headers(viewerId) }), [api, viewerId]);
  const { data, error, refresh, refreshing } = useResource<Reminder[]>(endpoint, read);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const update = () => { setNow(Date.now()); refresh(); };
    window.addEventListener('focus', update);
    window.addEventListener(nativeResume, update);
    chat.updates.addEventListener('boundaries', update);
    return () => {
      window.removeEventListener('focus', update);
      window.removeEventListener(nativeResume, update);
      chat.updates.removeEventListener('boundaries', update);
    };
  }, [refresh, chat.updates]);
  const next = data?.find(reminder => reminder.dueAt > now)?.dueAt;
  useEffect(() => {
    if (next === undefined) return;
    const timeout = setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(next - Date.now(), 2 ** 31 - 1)));
    return () => clearTimeout(timeout);
  }, [next, now]);
  const access = { api, viewerId, showSaveSuccess };
  return <section className="space-y-4" aria-labelledby="my-reminders-heading">
    <h2 id="my-reminders-heading" className="flex items-center gap-2">My Reminders
      {refreshing && data && <Spinner />}
    </h2>
    <p className="text-sm text-muted">Private to you. Dismissing a reminder permanently removes it and its note.</p>
    {error ? <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError> : !data ? <Loading /> : !data.length
      ? <p className="panel">You have no reminders. <Link className="text-link" to="/crew">Find someone in the Crew directory</Link> to get started.</p>
      : data.map((reminder, index) => {
        const due = reminder.dueAt <= now;
        const startsGroup = index === 0 || (!due && data[index - 1].dueAt <= now);
        return <Fragment key={reminder.id}>
          {startsGroup && <h3 className="font-semibold">{due ? 'Due' : 'Upcoming'}</h3>}
          <ReminderCard {...access} reminder={reminder} due={due} refreshing={refreshing} refresh={refresh} />
        </Fragment>;
      })}
  </section>;
}

function ReminderCard({ reminder, due, refreshing, refresh, ...access }: ReminderAccess & {
  reminder: Reminder; due: boolean; refreshing: boolean; refresh: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [removal, setRemoval] = useState<'dismiss' | 'delete'>();
  const action = useAction();
  const disabled = refreshing || action.pending;
  const close = () => { setEditing(false); refresh(); };
  function remove(kind: 'dismiss' | 'delete') {
    setRemoval(kind);
    void action.run(async () => {
      await access.api(`${endpoint}/${reminder.id}${kind === 'dismiss' ? '/dismiss' : ''}`, {
        method: 'DELETE', headers: headers(access.viewerId),
      });
      refresh();
      access.showSaveSuccess(kind === 'dismiss' ? 'Reminder dismissed.' : 'Reminder deleted.');
    });
  }

  return <article className="panel reminder-card space-y-3">
    <h4 className="break-words font-semibold">Check in with {reminder.displayName}</h4>
    <time className="block text-sm text-muted" dateTime={new Date(reminder.dueAt).toISOString()}>{meetupDateTime(reminder.dueAt)}</time>
    {reminder.note && <p className="whitespace-pre-wrap break-words">{reminder.note}</p>}
    {editing ? <ReminderForm {...access} peerId={reminder.peerId} displayName={reminder.displayName} reminder={reminder}
      disabled={refreshing} onClose={close} /> : <div className="reminder-card-actions">
      {due && <>
        {disabled ? <Button disabled><ActionIcon icon={MessageCircle} /> <span>Message</span></Button>
          : <Link className="button primary" to={`/chat/dm/${reminder.peerId}`}><ActionIcon icon={MessageCircle} /> <span>Message</span></Link>}
        <Button variant="quiet" disabled={disabled} aria-busy={action.pending && removal === 'dismiss'} onClick={() => remove('dismiss')}>
          <ActionIcon icon={Check} pending={action.pending && removal === 'dismiss'} /> <span>Dismiss</span>
        </Button>
      </>}
      <Button variant="quiet" disabled={disabled} onClick={() => setEditing(true)}><ActionIcon icon={Pencil} /> <span>Edit</span></Button>
      <ConfirmAction title="Delete reminder?" description="This permanently deletes the reminder and its private note."
        action={action} disabled={disabled} pending={false} confirmLabel="Delete" confirmVariant="danger" onConfirm={() => remove('delete')}>
        <ActionIcon icon={Trash2} pending={action.pending && removal === 'delete'} /> <span>Delete</span>
      </ConfirmAction>
    </div>}
    <Feedback action={action} />
  </article>;
}
