import { useHookstate, type State } from '@hookstate/core';
import { ArrowRight, CalendarDays, ChevronRight, Clock, Copy, Pencil, Plus, Share2, Trash2, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { meetupDescriptionMaxLength, virtualMeetupWindow, type MeetupType } from '../../server/src/meetup-limits.ts';
import { AddToCalendar } from './add-to-calendar';
import { newClientId, requestError, requireJson, useAction, useResource, type ApiRequest } from './api';
import type { AppContext, Member } from './app-types';
import { BioReminder } from './bio-reminder';
import type { Availability } from './free-time';
import { ConfirmModeration } from './moderation';
import { useRandomReminder, useReminderDismissal } from './reminders';
import { dateRange, durationLabel, localTimestamp, meetupDate, meetupHours, timeZoneOptions, zonedInput } from './time.ts';
import { Button, ConfirmAction, Feedback, Field, Intro, Loading, RequestError } from './ui';

type Rsvp = 'yes' | 'maybe' | 'no';
const meetupTypeLabels: Record<MeetupType, string> = { inPerson: 'In Person', virtual: 'Virtual' };
export type MeetupSummary = {
  id: number; title: string; startDate: string; endDate: string; durationMinutes: number; planningTimeZone: string;
  organizerId: number; organizerName: string; confirmedStart: string | null; meetingSpot: string | null;
  meetupType: MeetupType;
  proposedStart: string | null; proposalVersion: number; rsvp: Rsvp | null; proposalFitsSchedule: boolean | null;
};
type MeetupSuggestion = { start: string; end: string; count: number };
type MeetupDetails = MeetupSummary & {
  description: string | null; canManage: boolean; suggestions: MeetupSuggestion[]; responded: number; total: number;
  rsvpTally?: { canMakeIt: number; maybe: number; cantMakeIt: number; awaitingReply: number };
};
type MeetupResource = Pick<ReturnType<typeof useMeetupResource>, 'refresh' | 'refreshing' | 'error'>;
type MeetupAction = ReturnType<typeof useAction>;
type MeetupForm = {
  title: string; description: string; meetingSpot: string; meetupType: MeetupType; date: string; durationMinutes: string;
};

function useMeetupResource<T>(id?: string) {
  const { api, member } = useOutletContext<AppContext>();
  const path = id === undefined ? '/meetups' : `/meetups/${encodeURIComponent(id)}`;
  const resource = useResource<T>(path, api);
  useMeetupEvents(resource.refresh, member.id, id);
  return { path, ...resource };
}

export function useMeetupEvents(refresh: () => void, memberId: number, id?: string, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const events = new EventSource('/api/meetups/events');
    events.onopen = () => refresh();
    events.onmessage = (event) => {
      if (id === undefined || event.data === id) refresh();
    };
    events.onerror = () => {
      // A rejected connection can mean the session ended. Let the resource request handle the 401.
      if (events.readyState === EventSource.CLOSED) refresh();
    };
    return () => events.close();
  }, [enabled, id, memberId, refresh]);
}

export function Meetups() {
  const { api, member, focusContent } = useOutletContext<AppContext>();
  const { data, error, refresh, refreshing } = useResource<Availability>('/me/availability', api);
  const setupDismissalKey = `setup-reminder-dismissed:${member.id}`;
  const [setupDismissed, setSetupDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(setupDismissalKey) === 'true';
    } catch {
      return false;
    }
  });
  const [freeTimeDismissed, dismissFreeTime] = useReminderDismissal('free-time', member, 1);
  const [bioDismissed, dismissBio] = useReminderDismissal('bio', member, 7);
  const hasFreeTime = data && (data.weekly.length > 0 ||
    data.windows.some((window) => Date.parse(window.end) > Date.now()));
  const eligible: ('setup' | 'free-time' | 'bio')[] = [];
  if (data && !error) {
    if (!member.displayName.trim() && !setupDismissed) eligible.push('setup');
    if (!hasFreeTime && !freeTimeDismissed) eligible.push('free-time');
    if (!member.aboutMe.trim() && !bioDismissed) eligible.push('bio');
  }
  const reminder = useRandomReminder(eligible);

  return (
    <>
      {reminder === 'setup' && <ProfileReminder memberId={member.id} onDismiss={() => {
        setSetupDismissed(true);
        focusContent();
      }} />}
      <Intro eyebrow="Find time together" title="Meetups"
        summary="See what’s coming up and find a time that works for the crew." />
      {refreshing ? <Loading /> : error ? <RequestError onRetry={refresh}>{error}</RequestError> : hasFreeTime ? (
        <>{reminder === 'bio' && <BioReminder onDismiss={() => { dismissBio(); focusContent(); }} />}<MeetupList /></>
      ) : (
        <>
          <FreeTimeReminder card={reminder === 'free-time'} dismiss={dismissFreeTime} />
          {reminder === 'bio' && <BioReminder onDismiss={() => { dismissBio(); focusContent(); }} />}
        </>
      )}
    </>
  );
}

function FreeTimeReminder({ card, dismiss }: { card: boolean; dismiss: () => void }) {
  const setupLink = useRef<HTMLAnchorElement>(null);

  return (
    <section className={card ? 'contextual-reminder' : 'space-y-2'}
      aria-labelledby={card ? 'free-time-reminder-title' : undefined}>
      {!card ? (
        <p className="text-muted">Add your free time to see meetups.</p>
      ) : (
        <>
          <div>
            <h2 id="free-time-reminder-title">When are you free?</h2>
            <p className="mt-1 text-muted">Add your usual week or a one-time opening so the crew can find a time together.</p>
          </div>
          <Button variant="quiet icon" aria-label="Dismiss free time reminder" onClick={() => {
            dismiss();
            setupLink.current?.focus();
          }}><X size={17} aria-hidden="true" /></Button>
        </>
      )}
      <Link to="/free-time" ref={setupLink} className="text-link col-span-full inline-block w-fit">Set up My Free Time</Link>
    </section>
  );
}

function MeetupList() {
  const resource = useMeetupResource<MeetupSummary[]>();
  const { data, error, refresh } = resource;

  return (
    <>
      <Link to="/meetups/new" className="button primary mb-5 flex w-full"><Plus size={16} aria-hidden="true" />Organize a meetup</Link>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && (data.length ? (
        <>
          <MeetupGroup title="Finding a time" meetups={data.filter((meetup) => !meetup.confirmedStart)} resource={resource} />
          <MeetupGroup title="Confirmed" meetups={data.filter((meetup) => meetup.confirmedStart)} resource={resource} />
        </>
      ) : <p className="note">No meetups yet. Create one to find a time together.</p>)}
    </>
  );
}

function ProfileReminder({ memberId, onDismiss }: { memberId: number; onDismiss: () => void }) {
  const dismissalKey = `setup-reminder-dismissed:${memberId}`;

  return (
    <section className="setup-reminder" aria-labelledby="setup-reminder-title">
      <h2 id="setup-reminder-title">Finish setting up your account</h2>
      <Button variant="icon" aria-label="Dismiss setup reminder" onClick={() => {
        try {
          sessionStorage.setItem(dismissalKey, 'true');
        } catch {
          // Still dismiss for the current page if browser storage is blocked.
        }
        onDismiss();
      }}>
        <X size={19} aria-hidden="true" />
      </Button>
      <ul>
        <li><Link to="/profile">
          Add your display name in Profile <ArrowRight size={16} aria-hidden="true" />
        </Link></li>
      </ul>
    </section>
  );
}

function MeetupGroup({ title, meetups, resource }: { title: string; meetups: MeetupSummary[]; resource: MeetupResource }) {
  if (!meetups.length) return null;
  return (
    <section className="mb-6">
      <h2 className="mb-3">{title}</h2>
      <ul className="grid gap-2.5">
        {meetups.map((meetup) => <MeetupRow key={meetup.id} meetup={meetup} resource={resource} />)}
      </ul>
    </section>
  );
}

function MeetupRow({ meetup, resource }: { meetup: MeetupSummary; resource: MeetupResource }) {
  const start = meetup.confirmedStart ?? meetup.proposedStart;
  const canReply = typeof meetup.proposalFitsSchedule === 'boolean';
  return <li className="panel meetup-row">
    <Link to={`/meetups/${meetup.id}`} className="meetup-link">
      <span className="avatar"><CalendarDays size={17} aria-hidden="true" /></span>
      <span className="min-w-0 break-words">
        <strong className="block font-semibold">{meetup.title}</strong>
        <span className="hint mt-1 block">
          {!meetup.confirmedStart && meetup.proposedStart && 'Proposed · '}
          {start ? localTimestamp(start) : dateRange(meetup.startDate, meetup.endDate)}
          {' · '}{durationLabel(meetup.durationMinutes)}
          {' · '}{meetupTypeLabels[meetup.meetupType]}
        </span>
        {!start && <span className="hint mt-1 block">Waiting for a proposed time</span>}
      </span>
      {!canReply && <ChevronRight size={17} className="ml-auto shrink-0 text-muted" aria-hidden="true" />}
    </Link>
    {canReply && <>
      <RsvpControls meetup={meetup} resource={resource} inline />
      <ScheduleFit fits={meetup.proposalFitsSchedule} />
    </>}
  </li>;
}

export function NewMeetup() {
  const { api, member } = useOutletContext<AppContext>();
  const [planningTimeZone, setPlanningTimeZone] = useState(member.homeTimeZone);
  const [zones] = useState(() => timeZoneOptions(member.homeTimeZone));
  const [initial] = useState<MeetupForm>(() => ({
    title: '', description: '', meetingSpot: '', meetupType: 'inPerson',
    date: zonedInput(Date.now(), member.homeTimeZone).date, durationMinutes: '60',
  }));
  const form = useHookstate(() => ({ ...initial }));
  const action = useAction();
  const navigate = useNavigate();
  const editing = action.pending || planningTimeZone !== member.homeTimeZone
    || JSON.stringify(form.get({ noproxy: true })) !== JSON.stringify(initial);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    action.run(async () => {
      const { title, description, meetingSpot, meetupType, date, durationMinutes } = form.get({ noproxy: true });
      const { id } = requireJson(await api<{ id: number }>('/meetups', {
        method: 'POST',
        body: { title: title.trim(), description: description.trim() || null, meetupType,
          meetingSpot: meetupType === 'inPerson' ? meetingSpot.trim() || null : null,
          startDate: date, endDate: date, durationMinutes: Number(durationMinutes), planningTimeZone },
      }));
      navigate(`/meetups/${id}`, { replace: true });
    });
  }

  return (
    <>
      <Link to="/" className="back-link">← Meetups</Link>
      <Intro eyebrow="Make a plan" title="New meetup"
        summary="Choose a date and a duration. Suggestions use the crew’s saved free time." />
      <form className="grid gap-4" onSubmit={submit} data-release-editing={editing || undefined}>
        <MeetupFields form={form} planningTimeZone={planningTimeZone} disabled={action.pending} />
        <Field as="select" label="Planning Time Zone" value={planningTimeZone} disabled={action.pending}
          onChange={(event) => setPlanningTimeZone(event.target.value)}>
          {zones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
        </Field>
        <div className="form-actions mt-0">
          <Button type="submit" disabled={action.pending}>Create meetup</Button>
          <Feedback action={action} />
        </div>
      </form>
    </>
  );
}

function MeetupFields({ form, planningTimeZone, disabled }: { form: State<MeetupForm>; planningTimeZone: string; disabled?: boolean }) {
  return <>
    <Field label="Title" name="title" required maxLength={120} disabled={disabled} value={form.title.get()}
      onChange={(event) => form.title.set(event.target.value)} />
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="mb-1.5 text-xs font-semibold">Meetup Type</legend>
      <div className="grid w-full grid-cols-2 rounded-lg border border-input bg-card p-0.5">
        {(['inPerson', 'virtual'] as const).map(type => <label key={type} className="min-w-0">
          <input className="peer sr-only" type="radio" name="meetupType" value={type}
            checked={form.meetupType.get() === type} onChange={() => form.meetupType.set(type)} />
          <span className="button w-full cursor-pointer text-muted peer-[:not(:checked)]:hover:text-foreground peer-checked:bg-primary
            peer-checked:text-primary-foreground peer-focus-visible:outline peer-focus-visible:outline-2
            peer-focus-visible:outline-ring peer-disabled:cursor-not-allowed peer-disabled:opacity-60">
            {meetupTypeLabels[type]}
          </span>
        </label>)}
      </div>
    </fieldset>
    <Field as="textarea" label="Description" name="description" optional rows={4} maxLength={meetupDescriptionMaxLength}
      className="resize-y" disabled={disabled} value={form.description.get()}
      onChange={(event) => form.description.set(event.target.value)} />
    {form.meetupType.get() === 'inPerson'
      ? <Field label="Location" name="meetingSpot" optional maxLength={200} disabled={disabled} value={form.meetingSpot.get()}
          onChange={(event) => form.meetingSpot.set(event.target.value)} />
      : <p className="hint">A private video link is created when you confirm a time.</p>}
    <Field label="Date" name="date" type="date" required disabled={disabled} value={form.date.get()}
      onChange={(event) => form.date.set(event.target.value)} hint={`Planning time zone · ${planningTimeZone}`} />
    <Field label="Duration (minutes)" name="durationMinutes" type="number" required min={1} max={1440} step={1}
      disabled={disabled} value={form.durationMinutes.get()} onChange={(event) => form.durationMinutes.set(event.target.value)} />
  </>;
}

export function Meetup() {
  const { id } = useParams();
  return <MeetupPage key={id} id={id} />;
}

function MeetupPage({ id }: { id?: string }) {
  const { api, member, crew, showSaveSuccess } = useOutletContext<AppContext>();
  const resource = useMeetupResource<MeetupDetails>(id);
  const { path, data, error, errorStatus, refresh } = resource;
  const meetup = errorStatus === 404 ? null : data;
  const [sharing, setSharing] = useState(false);
  const shareButton = useRef<HTMLButtonElement>(null);
  const copyLink = useAction();
  const choosingReplacement = useHookstate(false);
  const update = useAction();
  const confirmed = meetup?.confirmedStart;
  const confirmedDate = confirmed && zonedInput(confirmed).date;
  const isOrganizer = member.id === meetup?.organizerId;

  function proposeTime(start: string, nearby = false) {
    if (!meetup) return;
    update.run(async () => {
      await api(`${path}/proposal`, {
        method: 'POST', body: { start, proposalVersion: meetup.proposalVersion, ...(nearby && { nearby: true }) },
      });
      choosingReplacement.set(false);
      refresh();
    });
  }

  function confirmTime(meetingSpot?: string | null) {
    if (!meetup) return;
    update.run(async () => {
      await api(`${path}/confirm`, {
        method: 'POST', body: { proposalVersion: meetup.proposalVersion, meetingSpot },
      });
      refresh();
    });
  }

  return <>
    <div className="meetup-toolbar">
      <Link to="/" className="back-link">← Meetups</Link>
      {meetup?.canManage && <MeetupActions api={api} meetup={meetup} resource={resource} isOrganizer={isOrganizer} />}
    </div>
    {error && <RequestError onRetry={refresh}>{error}</RequestError>}
    {!meetup && !error && <Loading />}
    {meetup && <>
      <Intro eyebrow={confirmed ? 'Meetup confirmed' : 'Finding a time'} title={meetup.title}>
        {meetup.description && <p className="mt-2 whitespace-pre-wrap break-words">{meetup.description}</p>}
        <div className="facts">
          <span className="fact">{dateRange(confirmedDate || meetup.startDate, confirmedDate || meetup.endDate)}</span>
          <span className="fact">{durationLabel(meetup.durationMinutes)} together</span>
          <span className="fact">{meetupTypeLabels[meetup.meetupType]}</span>
          <span className="fact">{meetup.organizerName} is organizing</span>
        </div>
        {!confirmed && meetup.meetingSpot && <p className="mt-3 break-words">{meetup.meetingSpot}</p>}
      </Intro>
      <div className="mb-5">
        <div className="meetup-actions flex flex-nowrap gap-1.5">
          {!confirmed && <Link to="/free-time" className="button quiet"><Clock size={16} aria-hidden="true" className="shrink-0" />My Free Time</Link>}
          <Button ref={shareButton} variant="quiet" aria-haspopup="dialog" onClick={() => {
            crew.refresh();
            setSharing(true);
          }}>
            <Share2 size={16} aria-hidden="true" className="shrink-0" />Share to Chat
          </Button>
          <Button variant="quiet" disabled={copyLink.pending} onClick={() => copyLink.run(async () => {
            try {
              await navigator.clipboard.writeText(new URL(path, window.location.origin).href);
            } catch {
              throw new Error('Could not copy the link. Copy the URL from your browser’s address bar.');
            }
            showSaveSuccess('Meetup link copied.');
          })}>
            <Copy size={16} aria-hidden="true" className="shrink-0" />Copy meetup link
          </Button>
        </div>
        <Feedback action={copyLink} className="mt-4 w-full empty:hidden" showPending={false} />
      </div>
      {sharing && <ShareMeetupDialog meetupId={meetup.id} onClose={() => {
        setSharing(false);
        shareButton.current?.focus({ preventScroll: true });
      }} />}
      {confirmed ? <ConfirmedMeetup path={path} meetup={meetup} start={confirmed} api={api} />
        : isOrganizer
          ? <OrganizerMeetup key={JSON.stringify([meetup.startDate, meetup.endDate, meetup.durationMinutes, meetup.meetingSpot, meetup.meetupType])}
              path={path} meetup={meetup} action={update} choosingReplacement={choosingReplacement}
              api={api} onPropose={proposeTime} onConfirm={confirmTime} />
          : <InviteeMeetup meetup={meetup} resource={resource} />}
      <footer className="footer">
        <strong>Only invited crew members can open this meetup.</strong>
        {!confirmed && <p className="mt-1">Exact saved hours stay private.</p>}
      </footer>
    </>}
  </>;
}

function ShareMeetupDialog({ meetupId, onClose }: { meetupId: number; onClose: () => void }) {
  const { api, member, crew } = useOutletContext<AppContext>();
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const action = useAction();
  const [destination, setDestination] = useState('crew');
  const attempts = useRef(new Map<string, string>());
  const recipients = crew.error ? [] : (crew.data ?? []).filter(person => person.id !== member.id);
  const peer = recipients.find(person => String(person.id) === destination);
  const conversation = destination === 'crew' ? 'crew' : peer ? `dm/${peer.id}` : null;

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!conversation) return;
    action.run(async () => {
      const clientId = attempts.current.get(conversation) ?? newClientId();
      attempts.current.set(conversation, clientId);
      await api(`/chat/${conversation}/messages`, {
        method: 'POST', body: { meetupId, clientId }, headers: { 'X-Chat-Member-Id': String(member.id) },
      });
      if (!dialog.current?.open) return;
      dialog.current.close();
      navigate(conversation === 'crew' ? '/chat' : `/chat/${conversation}`);
    });
  }

  return <dialog className="dialog" ref={dialog} aria-labelledby={heading} onClose={onClose}
    onCancel={event => { if (action.pending) event.preventDefault(); }}>
    <h2 id={heading}>Share to Chat</h2>
    <form className="mt-4 grid gap-4" onSubmit={submit}>
      <Field as="select" label="Conversation" autoFocus value={destination} disabled={action.pending} onChange={event => {
        setDestination(event.target.value);
        action.clear();
      }}>
        <option value="crew">Crew Chat</option>
        {recipients.map(person => <option key={person.id} value={person.id}>{person.displayName}</option>)}
        {!conversation && <option value={destination} disabled>Conversation unavailable</option>}
      </Field>
      {!crew.data && !crew.error && <Loading />}
      {crew.error && <RequestError onRetry={crew.refresh}>{crew.error}</RequestError>}
      {action.error && <p className="text-error" role="alert">{action.error}</p>}
      <div className="dialog-actions mt-0">
        <Button variant="quiet" disabled={action.pending} onClick={() => dialog.current?.close()}>Cancel</Button>
        <Button type="submit" disabled={!conversation || action.pending}>{action.pending ? 'Sharing…' : 'Share'}</Button>
      </div>
    </form>
  </dialog>;
}

function MeetupActions({ api, meetup, resource: { path, refresh, refreshing, error }, isOrganizer }: {
  api: ApiRequest; meetup: MeetupDetails; resource: MeetupResource & { path: string }; isOrganizer: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const deletion = useAction();
  const disabled = refreshing || Boolean(error);

  return <div className="ml-auto flex min-w-0 items-center gap-1">
    <Button variant="quiet icon" aria-label="Edit meetup" aria-haspopup="dialog" ref={editButton}
      aria-disabled={disabled || deletion.pending} onClick={() => {
        if (!disabled && !deletion.pending) setEditing(true);
      }}>
      <Pencil size={16} aria-hidden="true" />
    </Button>
    {editing && <EditMeetup api={api} meetup={meetup} path={path} refresh={refresh} onClose={() => {
      setEditing(false);
      editButton.current?.focus();
    }} />}
    <ConfirmModeration title="Delete meetup" variant="quiet icon text-error" triggerLabel="Delete meetup" recordReason={!isOrganizer}
      description={`Permanently delete “${meetup.title}” and its RSVPs?`} action={deletion} disabled={disabled}
      onConfirm={reason => deletion.run(async () => {
        await api(path, { method: 'DELETE', body: reason ? { reason } : undefined });
        navigate('/', { replace: true });
      })}>
      <Trash2 size={16} aria-hidden="true" />
    </ConfirmModeration>
    {deletion.error && <Feedback action={deletion} className="min-w-0 break-words" />}
  </div>;
}

function EditMeetup({ api, meetup, path, refresh, onClose }: {
  api: ApiRequest; meetup: MeetupDetails; path: string; refresh: () => void; onClose: () => void;
}) {
  const { showSaveSuccess } = useOutletContext<AppContext>();
  const [original] = useState(() => ({
    title: meetup.title, description: meetup.description, meetingSpot: meetup.meetingSpot,
    meetupType: meetup.meetupType, date: meetup.startDate, durationMinutes: meetup.durationMinutes,
  }));
  const form = useHookstate({
    ...original, description: original.description ?? '', meetingSpot: original.meetingSpot ?? '',
    durationMinutes: String(original.durationMinutes),
  });
  const action = useAction();
  const dialog = useRef<HTMLDialogElement>(null);
  const dateChanged = form.date.get() !== original.date;
  const durationChanged = Number(form.durationMinutes.get()) !== original.durationMinutes;
  const typeChanged = form.meetupType.get() !== original.meetupType;

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    action.run(async () => {
      const values = form.get({ noproxy: true });
      const title = values.title.trim();
      const description = values.description.trim() || null;
      const meetingSpot = values.meetupType === 'inPerson' ? values.meetingSpot.trim() || null : null;
      const body = {
        ...(title !== original.title && { title }),
        ...(description !== original.description && { description }),
        ...(meetingSpot !== original.meetingSpot && { meetingSpot }),
        ...(typeChanged && { meetupType: values.meetupType }),
        ...(dateChanged && { startDate: values.date, endDate: values.date }),
        ...(durationChanged && { durationMinutes: Number(values.durationMinutes) }),
      };
      await api(path, { method: 'PATCH', body });
      dialog.current?.close();
      refresh();
      showSaveSuccess('Meetup saved.');
    });
  }

  return <dialog className="dialog" ref={dialog} aria-labelledby="edit-meetup-title" onClose={onClose}
    onCancel={(event) => { if (action.pending) event.preventDefault(); }}>
    <h2 id="edit-meetup-title">Edit meetup</h2>
    <form className="mt-4 grid gap-4" onSubmit={submit}>
      <MeetupFields form={form} planningTimeZone={meetup.planningTimeZone} disabled={action.pending} />
      {(dateChanged || durationChanged || typeChanged) && <p className="note" role="status">
        {typeChanged ? 'Changing the meetup type' : 'Changing the date or duration'} will clear any confirmation, proposal, and RSVPs.
      </p>}
      <div className="dialog-actions mt-0">
        <Button variant="quiet" disabled={action.pending} onClick={() => dialog.current?.close()}>Cancel</Button>
        <Button type="submit" disabled={action.pending}>{action.pending ? 'Saving…' : 'Save changes'}</Button>
      </div>
      <Feedback action={action} showPending={false} className="empty:absolute" />
    </form>
  </dialog>;
}

function OrganizerMeetup({ path, meetup, action, choosingReplacement, api, onPropose, onConfirm }: {
  path: string; meetup: MeetupDetails; action: MeetupAction; choosingReplacement: State<boolean>; api: ApiRequest;
  onPropose: (start: string, nearby?: boolean) => void; onConfirm: (meetingSpot?: string | null) => void;
}) {
  const meetingSpot = useHookstate(meetup.meetingSpot ?? '');
  const editing = action.pending || meetingSpot.get() !== (meetup.meetingSpot ?? '');
  const showChooser = !meetup.proposedStart || choosingReplacement.get();
  const suggestions = meetup.suggestions.filter(suggestion => suggestion.start !== meetup.proposedStart);
  return <>
    {meetup.proposedStart && meetup.rsvpTally && <section className="panel best-suggestion mb-5" aria-labelledby="proposal-title"
      data-release-editing={editing || undefined}>
      <p className="eyebrow">Proposed time</p>
      <ProposedTime start={meetup.proposedStart} durationMinutes={meetup.durationMinutes} />
      <h3 className="mt-4" id="proposal-title">Replies</h3>
      <dl className="rsvp-tally">
        <div><dt>Can make it</dt><dd>{meetup.rsvpTally.canMakeIt}</dd></div>
        <div><dt>Maybe</dt><dd>{meetup.rsvpTally.maybe}</dd></div>
        <div><dt>Can’t make it</dt><dd>{meetup.rsvpTally.cantMakeIt}</dd></div>
        <div><dt>Awaiting reply</dt><dd>{meetup.rsvpTally.awaitingReply}</dd></div>
      </dl>
      <div className="mt-4"><ConfirmAction title="Confirm this time" action={action}
        onConfirm={() => {
          const spot = meetingSpot.get().trim() || null;
          const originalSpot = meetup.meetingSpot?.trim() || null;
          onConfirm(spot === originalSpot ? undefined : spot);
        }}
        fields={meetup.meetupType === 'inPerson' && <Field label="Location" name="meetingSpot" optional maxLength={200} value={meetingSpot.get()}
          onChange={(event) => meetingSpot.set(event.target.value)} />}
        description={meetup.meetupType === 'virtual'
          ? 'Confirm the proposed time and create a private video call for the crew? You can confirm with any reply tally.'
          : 'Confirm the proposed time for the crew? You can confirm with any reply tally.'}>
        Confirm this time
      </ConfirmAction></div>
    </section>}
    {!showChooser && <Button variant="quiet" onClick={() => choosingReplacement.set(true)}>Propose another time</Button>}
    {showChooser && <section className="results" id="suggestions" aria-labelledby="results-title">
      <div className="section-heading">
        <h2 id="results-title">{meetup.proposedStart ? 'Replace the proposal' : 'Time together, found'}</h2>
        <span className="hint">Full {durationLabel(meetup.durationMinutes)} overlaps</span>
      </div>
      <p className="response"><span className="dot" aria-hidden="true" />
        {meetup.responded} of {meetup.total} have free time in this date range</p>
      {suggestions.length
        ? <Suggestions suggestions={suggestions} total={meetup.total} action={action} onPropose={onPropose} />
        : <p className="note">{meetup.proposedStart ? 'No other times on the selected dates fit your saved availability.'
          : 'Add enough free time for the full meetup on these dates to see suggestions.'}</p>}
    </section>}
    {showChooser && <NearbySuggestions path={path} api={api} action={action} proposedStart={meetup.proposedStart}
      onPropose={(start) => onPropose(start, true)} />}
    <Feedback action={action} />
  </>;
}

function InviteeMeetup({ meetup, resource }: { meetup: MeetupDetails; resource: MeetupResource }) {
  if (!meetup.proposedStart) return <section className="panel"><h2>Finding a time</h2>
    <p className="hint mt-2">{meetup.organizerName} hasn’t proposed a time yet.</p></section>;

  return <section className="panel best-suggestion" aria-labelledby="proposed-time-title">
    <p className="eyebrow">Proposed time</p>
    <ProposedTime start={meetup.proposedStart} durationMinutes={meetup.durationMinutes} id="proposed-time-title" />
    <ScheduleFit fits={meetup.proposalFitsSchedule} />
    <h3 className="mt-4" id="rsvp-question">Can you make it?</h3>
    <RsvpControls meetup={meetup} resource={resource} />
  </section>;
}

function ScheduleFit({ fits }: { fits: boolean | null }) {
  return <span className={`schedule-fit ${fits ? 'fits' : ''}`}>
    {fits ? 'Fits your schedule' : 'Doesn’t fit your schedule'}
  </span>;
}

const rsvpOptions = [
  ['yes', 'Can make it', 'rsvp-yes', 'm2.8 10 4.8 5.2 9.6-10.4'],
  ['maybe', 'Maybe', 'rsvp-maybe', 'M6 7c.2-2 1.8-3.4 4-3.4 2.3 0 4 1.4 4 3.4 0 2.8-4 3.1-4 5.8'],
  ['no', 'Can’t make it', 'rsvp-no', 'm4.7 4.7 10.6 10.6m0-10.6L4.7 15.3'],
] as const;

function RsvpControls({ meetup, resource: { refresh, refreshing, error }, inline = false }: {
  meetup: MeetupSummary; resource: MeetupResource; inline?: boolean;
}) {
  const { api } = useOutletContext<AppContext>();
  const action = useAction();
  const busy = action.pending || refreshing;
  const blocked = busy || Boolean(error);
  const reply = rsvpOptions.find(([value]) => value === meetup.rsvp)?.[1];

  function respond(choice: Rsvp) {
    if (blocked) return;
    const answer = meetup.rsvp === choice ? null : choice;
    action.run(async () => {
      try {
        await api(`/meetups/${meetup.id}/rsvp`, {
          method: 'POST', body: { proposalVersion: meetup.proposalVersion, answer },
        });
      } catch (error) {
        if (requestError(error).status === 409) refresh();
        throw error;
      }
      refresh();
    }, answer === null ? 'Reply cleared.' : inline ? 'Reply saved.' : '');
  }

  return <>
    <div className={`rsvp-options ${inline ? '' : 'mt-2'}`} role="group"
      aria-label={inline ? `Reply to ${meetup.title}` : undefined} aria-labelledby={inline ? undefined : 'rsvp-question'}
      aria-busy={busy}>
      {rsvpOptions.map(([answer, label, className, path]) => <Button key={answer} variant="rsvp-option"
        className={className} aria-label={label} title={label} aria-pressed={meetup.rsvp === answer}
        aria-disabled={blocked} onClick={() => respond(answer)}>
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.85"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={path} />
          {answer === 'maybe' && <circle cx="10" cy="16.1" r="1.05" fill="currentColor" stroke="none" />}
        </svg>
      </Button>)}
    </div>
    {!inline && <p className="hint mt-3" role="status">
      {reply ? 'Your reply: ' + reply : 'Awaiting your reply'}
    </p>}
    <Feedback action={action} className={inline ? `col-span-full mt-0 ${action.error ? '' : 'sr-only'}` : ''} />
  </>;
}

function ProposedTime({ start, durationMinutes, id }: { start: string; durationMinutes: number; id?: string }) {
  const end = new Date(Date.parse(start) + durationMinutes * 60_000).toISOString();
  return <><h2 id={id}>{meetupDate(start)}</h2>
    <p className="subtitle mt-1">{meetupHours(start, end)}</p></>;
}

type SuggestionActions = { action: MeetupAction; onPropose: (start: string) => void };

function NearbySuggestions({ path, api, action, onPropose, proposedStart }: SuggestionActions & {
  path: string; api: ApiRequest; proposedStart: string | null;
}) {
  const { data, error, refresh } = useResource<{ suggestions: MeetupSuggestion[]; total: number }>(`${path}/nearby`, api);
  const suggestions = data?.suggestions.filter(suggestion => suggestion.start !== proposedStart) ?? [];
  return <section className="results mt-5" aria-labelledby="nearby-title">
    <div className="section-heading"><h2 id="nearby-title">Nearby Dates</h2>
      <span className="hint">Up to 3 days before or after</span></div>
    {error && <RequestError onRetry={refresh}>{error}</RequestError>}
    {!data && !error && <Loading />}
    {data && (suggestions.length
      ? <Suggestions suggestions={suggestions} total={data.total} action={action} onPropose={onPropose} />
      : <p className="note" role="status">{proposedStart ? 'No other nearby times fit your saved availability for the full meetup.'
        : 'No nearby times fit your saved availability for the full meetup.'}</p>)}
  </section>;
}

function Suggestions({ suggestions, total, action, onPropose }: SuggestionActions & { suggestions: MeetupSuggestion[]; total: number }) {
  return <div className="grid gap-2.5">{suggestions.map((suggestion, index) =>
    <Suggestion key={suggestion.start} suggestion={suggestion} first={index === 0}
      total={total} action={action} onPropose={onPropose} />)}</div>;
}

function Suggestion({ suggestion, total, first, onPropose, action }: SuggestionActions & { suggestion: MeetupSuggestion; total: number; first: boolean }) {
  return <article className={`panel suggestion ${first ? 'best-suggestion' : ''}`}>
    {first && <p className="eyebrow col-span-full mb-0">Best overlap</p>}
    <div><h3>{meetupDate(suggestion.start)}</h3>
      <p className="hint mt-1 text-xs">{meetupHours(suggestion.start, suggestion.end)}</p></div>
    <div className="text-right"><strong className="block text-lg leading-none">{suggestion.count}/{total}</strong>
      <span className="hint mt-1 block">free then</span></div>
    <div className="suggestion-actions">
      <p className="hint">Includes your availability</p>
      <Button variant="quiet" disabled={action.pending} onClick={() => onPropose(suggestion.start)}>Propose this time</Button>
    </div>
  </article>;
}

function ConfirmedMeetup({ path, meetup, start, api }: { path: string; meetup: MeetupSummary; start: string; api: ApiRequest }) {
  const end = new Date(Date.parse(start) + meetup.durationMinutes * 60_000).toISOString();
  const url = new URL(path, window.location.origin).href;
  const virtual = meetup.meetupType === 'virtual';
  return (
    <section className="panel best-suggestion">
      <p className="eyebrow">Confirmed time</p>
      <h2>{meetupDate(start)}</h2>
      <p className="subtitle mt-1">{meetupHours(start, end)}</p>
      {meetup.meetingSpot && <p className="mt-3 break-words">{meetup.meetingSpot}</p>}
      {virtual && <JoinVirtualMeetup api={api} path={path} start={start} durationMinutes={meetup.durationMinutes} />}
      <div className="mt-4"><AddToCalendar title={meetup.title} start={start} end={end}
        meetingSpot={virtual ? 'Virtual' : meetup.meetingSpot} url={url} /></div>
    </section>
  );
}

function JoinVirtualMeetup({ api, path, start, durationMinutes }: {
  api: ApiRequest; path: string; start: string; durationMinutes: number;
}) {
  const action = useAction();
  const [now, setNow] = useState(Date.now);
  const { opensAt, closesAt } = virtualMeetupWindow(Date.parse(start), durationMinutes);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function update() {
      const time = Date.now();
      setNow(time);
      if (time >= closesAt) return;
      const next = time < opensAt ? opensAt : closesAt;
      timer = setTimeout(update, Math.min(next - time, 2_147_483_647));
    }
    update();
    return () => clearTimeout(timer);
  }, [opensAt, closesAt]);

  return <div className="mt-4">
    <Button className="w-full" disabled={action.pending || now < opensAt || now >= closesAt} aria-describedby="video-call-window"
      onClick={() => action.run(async () => {
        const { url } = requireJson(await api<{ url: string }>(`${path}/join`, { method: 'POST' }));
        window.location.assign(url);
      })}>{action.pending ? 'Opening video call…' : 'Join video call'}</Button>
    <p id="video-call-window" className="hint mt-2">
      {now >= closesAt ? 'The video call has ended.' : 'The call opens 15 minutes before the meetup and closes one hour after it ends.'}
    </p>
    <Feedback action={action} />
  </div>;
}
