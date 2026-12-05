import { ChevronRight, Share2, Zap } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { newClientId, requestError, requireJson, useAction, useResource, type ApiRequest } from './api';
import type { AppContext } from './app-types';
import { nativeResume } from './native';
import { ShareToChatDialog } from './share-to-chat';
import { deviceTimeZone, localTimestamp, zonedInstants } from './time';
import { Button, ConfirmAction, Feedback, Field, Intro, Loading, RequestError, Spinner } from './ui';

export const quickInvitePath = '/meetups/anyone-free';
export const quickInviteEndpoint = '/spontaneous';
const back = <Link to="/meetups" className="back-link">← Meetups</Link>;

type Person = { id: number; displayName: string };
export type ActiveInvitation = {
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

type InvitationUpdates = Pick<AppContext['chat'], 'updates' | 'historyRevision'>;

function useInvitationRefresh(refresh: () => void, startsAt: number | undefined, { updates, historyRevision }: InvitationUpdates,
  enabled = true, invalidate = refresh) {
  const previousRevision = useRef(historyRevision);
  useEffect(() => {
    const changed = previousRevision.current !== historyRevision;
    previousRevision.current = historyRevision;
    if (enabled && changed) invalidate();
  }, [enabled, historyRevision, invalidate]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', visible, { signal });
    for (const event of ['focus', 'pageshow', nativeResume]) window.addEventListener(event, refresh, { signal });
    for (const event of ['boundaries', 'attendance', 'reconnect', 'quick-invites']) updates.addEventListener(event, invalidate, { signal });
    return () => controller.abort();
  }, [enabled, invalidate, refresh, updates]);
  useEffect(() => {
    if (!enabled || startsAt === undefined) return;
    const timeout = window.setTimeout(refresh, Math.max(0, startsAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [enabled, refresh, startsAt]);
}

export function useActiveQuickInvites(api: ApiRequest, notifications: InvitationUpdates, enabled = true) {
  const resource = useResource<ActiveInvitation[]>(enabled ? quickInviteEndpoint : null, api);
  const { data, error, refresh } = resource;
  const [stale, setStale] = useState<ActiveInvitation[] | null>(null);
  const lastBatch = useRef<ActiveInvitation[] | null>(null);
  useLayoutEffect(() => {
    // A disabled resource can return its cached batch when re-enabled.
    if (!enabled) setStale(lastBatch.current);
    else if (data !== null) lastBatch.current = data;
  }, [data, enabled]);
  const invalidate = useCallback(() => {
    setStale(data);
    refresh();
  }, [data, refresh]);
  const invalidated = data !== null && data === stale;
  const active = error || invalidated ? [] : (data ?? []).filter(row => row.startsAt > Date.now());
  useInvitationRefresh(refresh, active[0]?.startsAt, notifications, enabled, invalidate);
  return { ...resource, active, invalidated };
}

export function InvitationTime({ startsAt }: { startsAt: number }) {
  return <time dateTime={new Date(startsAt).toISOString()}>{localTimestamp(startsAt, { showWeekday: true })}</time>;
}

export function AnyoneFree() {
  const { api, chat } = useOutletContext<AppContext>();
  const { data, refresh, refreshing, error, active, invalidated } = useActiveQuickInvites(api, chat);
  if ((!data || invalidated) && !error) return <Loading />;
  if (!error && !active.length) return null;

  return <section className={error ? 'mb-6' : 'panel mb-6'} aria-labelledby="quick-invites-title">
    <h2 id="quick-invites-title" className="mb-2 flex items-center gap-2">
      <Zap size={18} className="text-primary" aria-hidden="true" />Quick invites
      {refreshing && <Spinner />}
    </h2>
    {error ? <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>
      : <ul className="divide-y divide-border">
        {active.map(row => <li className="py-2 first:pt-0 last:pb-0" key={row.id}>
          <Link className="meetup-link" to={`${quickInvitePath}/${row.id}`}>
            <span className="min-w-0 break-words">
              <strong className="block">{row.title}</strong>
              <span className="hint block"><InvitationTime startsAt={row.startsAt} />{row.location && ` · ${row.location}`}</span>
              <span className="hint block">{row.organizer.displayName} · {row.interestCount} interested</span>
            </span>
            <ChevronRight size={17} aria-hidden="true" className="ml-auto shrink-0 text-muted" />
          </Link>
        </li>)}
      </ul>}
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
      const result = requireJson(await api<Invitation>(quickInviteEndpoint, {
        method: 'POST',
        body: { clientId, title: form.get('title'), location: form.get('location'), startsAt },
      }));
      showSaveSuccess('Invitation posted.');
      navigate(`${quickInvitePath}/${result.id}`, { replace: true });
    });
  }

  return <>
    {back}
    <Intro title="Quick invite" summary="Invite the crew to get together in the next 24 hours." />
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
  const { api, chat, crew, showSaveSuccess } = useOutletContext<AppContext>();
  const detailPath = `${quickInviteEndpoint}/${encodeURIComponent(id)}`;
  const { data, error, errorStatus, refreshing, refresh } = useResource<Invitation>(detailPath, api);
  const interest = useAction();
  const cancel = useAction();
  const [sharing, setSharing] = useState(false);
  const shareButton = useRef<HTMLButtonElement>(null);
  const active = data?.status === 'active' && data.startsAt > Date.now() ? data : null;
  useInvitationRefresh(refresh, active?.startsAt, chat);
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
    {errorStatus === 404 ? <Intro eyebrow="Quick invite" title="Invitation unavailable" />
      : error ? <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>
      : !data ? <Loading />
      : !active ? <Intro eyebrow="Quick invite" title={data.status === 'canceled' ? 'Invitation canceled' : 'Invitation closed'} />
      : <>
        <Intro eyebrow="Quick invite" title={active.title} />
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
        <div className="mt-3">
          <Button ref={shareButton} variant="quiet" aria-haspopup="dialog" disabled={busy} onClick={() => {
            crew.refresh();
            setSharing(true);
          }}>
            <Share2 size={14} aria-hidden="true" />Share to Chat
          </Button>
        </div>
        {sharing && <ShareToChatDialog attachment={{ quickInviteId: active.id }} onClose={() => {
          setSharing(false);
          shareButton.current?.focus({ preventScroll: true });
        }} />}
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
