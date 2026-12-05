import { ChevronRight, Plus, Zap } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { newClientId, requestError, requireJson, useAction, useResource } from './api';
import type { AppContext } from './app-types';
import { nativeResume } from './native';
import { deviceTimeZone, localTimestamp, zonedInstants } from './time';
import { Button, ConfirmAction, Feedback, Field, Intro, Loading, RequestError, Spinner } from './ui';

const path = '/meetups/anyone-free';
const endpoint = '/spontaneous';
const back = <Link to="/meetups" className="back-link">← Meetups</Link>;

type Person = { id: number; displayName: string };
type ActiveInvitation = {
  id: number;
  status: 'active';
  title: string;
  location: string | null;
  startsAt: number;
  organizer: Person;
  isOrganizer: boolean;
  canManage: boolean;
  interested: boolean;
  interestCount: number;
  roster?: Person[];
};
type Invitation = ActiveInvitation | { id: number; status: 'canceled' | 'expired' };

function useInvitationRefresh(refresh: () => void, startsAt: number | undefined) {
  const { chat: { updates, historyRevision } } = useOutletContext<AppContext>();
  useEffect(() => { refresh(); }, [refresh, historyRevision]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', visible, { signal });
    for (const event of ['focus', 'pageshow', nativeResume]) window.addEventListener(event, refresh, { signal });
    for (const event of ['boundaries', 'attendance', 'reconnect']) updates.addEventListener(event, refresh, { signal });
    return () => controller.abort();
  }, [refresh, updates]);
  useEffect(() => {
    if (startsAt === undefined) return;
    const timeout = window.setTimeout(refresh, Math.max(0, startsAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [refresh, startsAt]);
}

function InvitationTime({ startsAt }: { startsAt: number }) {
  return <time dateTime={new Date(startsAt).toISOString()}>{localTimestamp(startsAt, { showWeekday: true })}</time>;
}

export function AnyoneFree() {
  const { api } = useOutletContext<AppContext>();
  const { data, refresh, refreshing, error } = useResource<ActiveInvitation[]>(endpoint, api);
  const active = (data ?? []).filter(row => row.startsAt > Date.now());
  useInvitationRefresh(refresh, active[0]?.startsAt);
  return <section className="mb-6" aria-labelledby="anyone-free-title">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h2 id="anyone-free-title" className="flex items-center gap-2">
        <Zap size={18} className="text-primary" aria-hidden="true" />Anyone free?
        {refreshing && <Spinner />}
      </h2>
      <Link className="button quiet shrink-0" to={`${path}/new`}><Plus size={16} aria-hidden="true" />Ask the crew</Link>
    </div>
    {error ? <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>
      : data && (active.length ? <ul className="grid gap-2">
        {active.map(row => <li className="panel meetup-row" key={row.id}>
          <Link className="meetup-link" to={`${path}/${row.id}`}>
            <span className="min-w-0 break-words">
              <strong className="block">{row.title}</strong>
              <span className="hint block"><InvitationTime startsAt={row.startsAt} />{row.location && ` · ${row.location}`}</span>
              <span className="hint block">{row.organizer.displayName} · {row.interestCount} interested</span>
            </span>
            <ChevronRight size={17} aria-hidden="true" className="ml-auto shrink-0 text-muted" />
          </Link>
        </li>)}
      </ul> : <p className="text-sm text-muted">No open invitations.</p>)}
  </section>;
}

export function NewSpontaneous() {
  const { api, showSaveSuccess } = useOutletContext<AppContext>();
  const action = useAction();
  const navigate = useNavigate();
  const [clientId] = useState(newClientId);
  const [editing, setEditing] = useState(false);
  const zone = deviceTimeZone();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void action.run(async () => {
      const [date, time] = String(form.get('start')).split('T');
      const now = Date.now();
      const startsAt = zonedInstants(date, time, zone).map(instant => Date.parse(instant))
        .find(instant => instant > now && instant <= now + 86_400_000);
      if (startsAt === undefined) throw new Error('Choose a start time in the next 24 hours.');
      const result = requireJson(await api<Invitation>(endpoint, {
        method: 'POST',
        body: { clientId, title: form.get('title'), location: form.get('location'), startsAt },
      }));
      showSaveSuccess('Invitation posted.');
      navigate(`${path}/${result.id}`, { replace: true });
    });
  }

  return <>
    {back}
    <Intro eyebrow="Anyone free?" title="Ask the crew" summary="Invite the crew to get together in the next 24 hours." />
    <form className="panel detail-panel grid gap-4" onSubmit={submit} onChange={() => setEditing(true)}
      data-release-editing={editing || action.pending || undefined}>
      <Field name="title" label="Invitation" placeholder="Coffee in an hour?" required maxLength={120} disabled={action.pending} />
      <Field name="start" label="Start time" type="datetime-local" required hint={zone} disabled={action.pending} />
      <Field name="location" label="Location" optional maxLength={120} disabled={action.pending} />
      <p className="hint">Visible to crew members. Choose a public place, or arrange the spot in a message.
        This invitation closes automatically at its start time.</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={action.pending} pending={action.pending}>Post invitation</Button>
        {action.pending ? <span className="button quiet" aria-disabled="true">Cancel</span>
          : <Link className="button quiet" to="/meetups">Cancel</Link>}
      </div>
      <Feedback action={action} />
    </form>
  </>;
}

function MessageLink({ person, label, disabled }: { person: Person; label: string; disabled: boolean }) {
  return disabled ? <span className="button quiet" aria-disabled="true">{label}</span>
    : <Link className="button quiet" to={`/chat/dm/${person.id}`}>{label}</Link>;
}

export function Spontaneous() {
  const { id } = useParams();
  return <InvitationDetail key={id} id={id!} />;
}

function InvitationDetail({ id }: { id: string }) {
  const { api, showSaveSuccess } = useOutletContext<AppContext>();
  const detailPath = `${endpoint}/${encodeURIComponent(id)}`;
  const { data, error, errorStatus, refreshing, refresh } = useResource<Invitation>(detailPath, api);
  const interest = useAction();
  const cancel = useAction();
  const active = data?.status === 'active' && data.startsAt > Date.now() ? data : null;
  useInvitationRefresh(refresh, active?.startsAt);
  const busy = refreshing || interest.pending || cancel.pending;

  function change(action: typeof interest, route: string, method: string, confirmation: string) {
    void action.run(async () => {
      try {
        const result = requireJson(await api<Invitation>(`${detailPath}/${route}`, { method }));
        if (result.status !== 'expired') showSaveSuccess(confirmation);
        refresh();
      } catch (error) {
        const { status } = requestError(error);
        if (status === 404 || status === 409) refresh();
        throw error;
      }
    });
  }

  return <>
    {back}
    {errorStatus === 404 ? <Intro eyebrow="Anyone free?" title="Invitation unavailable" />
      : error ? <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>
      : !data ? <Loading />
      : !active ? <Intro eyebrow="Anyone free?" title={data.status === 'canceled' ? 'Invitation canceled' : 'Invitation closed'} />
      : <>
        <Intro eyebrow="Anyone free?" title={active.title} />
        <section className="panel detail-panel grid gap-3" aria-label="Invitation details">
          <div className="relative pr-6">
            <p className="font-semibold"><InvitationTime startsAt={active.startsAt} /></p>
            {refreshing && <Spinner className="absolute right-0 top-0" />}
          </div>
          {active.location && <p className="break-words">{active.location}</p>}
          <p className="text-muted break-words">Asked by {active.organizer.displayName}</p>
          <p aria-live="polite">{active.interestCount} interested</p>
          <p className="hint">Closes automatically at the start time. Existing direct messages stay available.</p>
          {!active.isOrganizer && <>
            <p className="hint">Interest is not a confirmed plan. Message the organizer to arrange the details.</p>
            <p className="hint">Only the organizer can see the response list. Your attendance-name setting applies;
              sending a direct message identifies you to the organizer.</p>
            <div className="flex flex-wrap gap-2">
              {active.interested && <MessageLink person={active.organizer} label="Message organizer" disabled={busy} />}
              <Button variant={active.interested ? 'quiet' : 'primary'} disabled={busy} pending={interest.pending}
                onClick={() => change(interest, 'interest', active.interested ? 'DELETE' : 'PUT',
                  active.interested ? 'Interest withdrawn.' : 'Interest saved.')}>
                {active.interested ? 'Withdraw' : 'I’m interested'}
              </Button>
            </div>
            <Feedback action={interest} />
          </>}
        </section>
        {active.roster && <section className="panel detail-panel mt-4" aria-labelledby="interested-crew">
          <h2 id="interested-crew">Interested crew</h2>
          {active.roster.length > 0 ? <ul className="mt-2 grid gap-2">
            {active.roster.map(person => <li key={person.id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 break-words">{person.displayName}</span>
              <MessageLink person={person} label={`Message ${person.displayName}`} disabled={busy} />
            </li>)}
          </ul> : <p className="hint mt-2">No names to show.</p>}
          {active.interestCount > active.roster.length && <p className="hint mt-2">Some members keep their interest private.</p>}
        </section>}
        {active.canManage && <div className="mt-4">
          <ConfirmAction title="Cancel invitation" description="Close this invitation and notify interested crew members."
            action={cancel} disabled={busy} confirmVariant="danger"
            onConfirm={() => change(cancel, 'cancel', 'POST', 'Invitation canceled.')}>
            Cancel invitation
          </ConfirmAction>
          <Feedback action={cancel} />
        </div>}
      </>}
  </>;
}
