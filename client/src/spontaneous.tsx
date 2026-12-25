import { ChevronRight, Copy, MessageCircle, Pencil, Trash2, Zap } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { quickInviteCallDurationMinutes, type MeetupType } from '../../server/src/meetup-limits.ts';
import { newClientId, requestError, requireJson, useAction, useResource, type ApiRequest, type ResourceRequest } from './api';
import type { AppContext } from './app-types';
import { useDialogViewport } from './dialog-viewport';
import { JoinVideoCall, MeetupTools, MeetupTypeSelector, meetupTypeLabels } from './meetup-format';
import { nativeResume, urls } from './native';
import { ShareToChatDialog } from './share-to-chat';
import { deviceTimeZone, meetupDateTime, zonedInput, zonedInstants } from './time';
import { Button, ConfirmAction, Feedback, Field, Intro, Loading, RequestError, Spinner } from './ui';

export const quickInvitePath = '/meetups/anyone-free';
export const quickInviteEndpoint = '/spontaneous';
const back = <Link to="/meetups" className="back-link">← Meetups</Link>;
const quickInviteCallHint = 'Scheduled for one hour. Join from 15 minutes before the start until one hour after the scheduled end.';

type Person = { id: number; displayName: string };
export type ActiveInvitation = {
  id: number;
  status: 'active';
  title: string;
  location: string | null;
  locationAddress: string | null;
  meetupType: MeetupType;
  startsAt: number;
  expiresAt: number;
  organizer: Person;
  isOrganizer: boolean;
  canManage: boolean;
  interested: boolean;
  interestCount: number;
  roster?: Person[];
};
export type ArchivedInvitation = Pick<ActiveInvitation, 'id' | 'title' | 'startsAt' | 'meetupType'> & { status: 'expired' };
export type Invitation = ActiveInvitation | ArchivedInvitation | { id: number; status: 'canceled' };
type InvitationFields = Pick<ActiveInvitation, 'title' | 'startsAt' | 'location' | 'locationAddress' | 'meetupType'>;

type InvitationUpdates = Pick<AppContext['chat'], 'updates' | 'historyRevision'>;

function useInvitationRefresh(refresh: () => void, { updates, historyRevision }: InvitationUpdates,
  enabled: boolean, invalidate: () => void, invalidateChanges: boolean) {
  const previousRevision = useRef(historyRevision);
  useLayoutEffect(() => {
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
    for (const event of ['boundaries', 'attendance', 'reconnect']) updates.addEventListener(event, invalidate, { signal });
    updates.addEventListener('quick-invites', invalidateChanges ? invalidate : refresh, { signal });
    return () => controller.abort();
  }, [enabled, invalidate, invalidateChanges, refresh, updates]);
}

function useInvitationExpiry(refresh: () => void, expiresAt: number | undefined) {
  useEffect(() => {
    if (expiresAt === undefined) return;
    const timeout = window.setTimeout(refresh, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [refresh, expiresAt]);
}

function useInvitationResource<T>(path: string | null, api: ResourceRequest<T>, notifications: InvitationUpdates, invalidateChanges = true) {
  const enabled = path !== null;
  const resource = useResource<T>(path, api);
  const { data, error, refresh } = resource;
  const [stale, setStale] = useState<T | null>(null);
  const lastBatch = useRef<T | null>(null);
  useLayoutEffect(() => {
    // A disabled resource can return its cached batch when re-enabled.
    if (!enabled) setStale(lastBatch.current);
    else if (data !== null) lastBatch.current = data;
  }, [data, enabled]);
  const invalidate = useCallback(() => {
    setStale(lastBatch.current);
    refresh();
  }, [refresh]);
  const invalidated = data !== null && data === stale;
  useInvitationRefresh(refresh, notifications, enabled, invalidate, invalidateChanges);
  return { ...resource, data: error || invalidated ? null : data, invalidated };
}

function completedInvitation(invite: ActiveInvitation): ArchivedInvitation {
  const { id, title, startsAt, meetupType } = invite;
  return { id, status: 'expired', title, startsAt, meetupType };
}

function nextInvitationExpiry(rows: Invitation[]) {
  const now = Date.now();
  return rows.reduce<number | undefined>((first, row) =>
    row.status === 'active' && row.expiresAt > now ? Math.min(first ?? Infinity, row.expiresAt) : first, undefined);
}

export function useActiveQuickInvites(api: ApiRequest, notifications: InvitationUpdates, enabled = true, onExpiry?: () => void) {
  const resource = useInvitationResource<ActiveInvitation[]>(enabled ? quickInviteEndpoint : null, api, notifications);
  const { refresh } = resource;
  const now = Date.now();
  const rows = resource.data ?? [];
  const nextExpiry = nextInvitationExpiry(rows);
  const latestExpired = rows.reduce((latest, row) => row.expiresAt <= now ? Math.max(latest, row.expiresAt) : latest, 0);
  const refreshedThrough = useRef(0);
  const refreshAtExpiry = useCallback(() => {
    if (nextExpiry !== undefined) refreshedThrough.current = Math.max(refreshedThrough.current, nextExpiry);
    refresh();
    onExpiry?.();
  }, [refresh, nextExpiry, onExpiry]);
  useInvitationExpiry(refreshAtExpiry, nextExpiry);
  useEffect(() => {
    // The active batch may have crossed its deadline in flight.
    if (onExpiry && latestExpired > refreshedThrough.current) {
      refreshedThrough.current = latestExpired;
      onExpiry();
    }
  }, [latestExpired, onExpiry]);
  return { ...resource, active: rows.filter(row => row.expiresAt > now) };
}

export function useQuickInviteCards(api: ApiRequest, notifications: InvitationUpdates, ids: number[]) {
  const load = useCallback<ResourceRequest<Invitation[]>>((key, options) =>
    api(quickInviteEndpoint + '/cards', { ...options, method: 'POST', body: { ids: JSON.parse(key) } }), [api]);
  const resource = useInvitationResource<Invitation[]>(ids.length ? JSON.stringify(ids) : null, load, notifications);
  const rows = resource.data ?? [];
  useInvitationExpiry(resource.refresh, nextInvitationExpiry(rows));
  const now = Date.now();
  return { ...resource, cards: rows.map(row => row.status === 'active' && row.expiresAt <= now ? completedInvitation(row) : row) };
}

export function useQuickInviteHistory(api: ApiRequest, notifications: InvitationUpdates, enabled: boolean) {
  return useInvitationResource<ArchivedInvitation[]>(enabled ? quickInviteEndpoint + '/history' : null, api, notifications);
}

export function InvitationTime({ startsAt, planningTimeZone }: { startsAt: number | string; planningTimeZone?: string }) {
  return <time dateTime={new Date(startsAt).toISOString()}>{meetupDateTime(startsAt, { planningTimeZone })}</time>;
}

export function AnyoneFree() {
  const { api, chat } = useOutletContext<AppContext>();
  return <QuickInviteList invites={useActiveQuickInvites(api, chat)} />;
}

export function QuickInviteList({ invites }: { invites: ReturnType<typeof useActiveQuickInvites> }) {
  const { data, refresh, refreshing, error, active, invalidated } = invites;
  if ((!data || invalidated) && !error) return <Loading />;
  if (!error && !active.length) return null;

  return <section className={error ? 'mb-6' : 'panel mb-6'} aria-labelledby="quick-invites-title">
    <h2 id="quick-invites-title" className="mb-2 flex items-center gap-2">
      <Zap size={18} className="text-primary" aria-hidden="true" />Quick Invites
      {refreshing && <Spinner />}
    </h2>
    {error ? <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>
      : <ul className="divide-y divide-border">
        {active.map(row => <li className="py-2 first:pt-0 last:pb-0" key={row.id}>
          <Link className="meetup-link" to={`${quickInvitePath}/${row.id}`}>
            <span className="min-w-0 break-words">
              <strong className="block">{row.title}</strong>
              <span className="hint block"><InvitationTime startsAt={row.startsAt} />
                {row.meetupType === 'virtual' ? ' · Virtual' : <>
                  {row.location && ` · ${row.location}`}
                  {row.locationAddress && ` · ${row.locationAddress}`}
                </>}
              </span>
              <span className="hint block">{row.organizer.displayName} · {row.interestCount} interested</span>
            </span>
            <ChevronRight size={17} aria-hidden="true" className="ml-auto shrink-0 text-muted" />
          </Link>
        </li>)}
      </ul>}
  </section>;
}

function invitationStart(value: string, zone: string) {
  const [date, time] = value.split('T');
  const now = Date.now();
  const startsAt = zonedInstants(date, time, zone).map(instant => Date.parse(instant))
    .find(instant => instant > now && instant <= now + 86_400_000);
  if (startsAt === undefined) throw new Error('Choose a start time in the next 24 hours.');
  return startsAt;
}

function QuickInviteFields({ zone, disabled, initial }: {
  zone: string; disabled: boolean; initial?: Omit<InvitationFields, 'startsAt'> & { start: string };
}) {
  const [type, setType] = useState<MeetupType>(initial?.meetupType ?? 'inPerson');
  const [location, setLocation] = useState(initial?.location ?? '');
  const [locationAddress, setLocationAddress] = useState(initial?.locationAddress ?? '');
  const [start] = useState(() => {
    if (initial) return initial.start;
    const { date, time } = zonedInput(Date.now(), zone);
    return `${date}T${time}`;
  });
  return <>
    <Field name="title" label="Invitation" placeholder="Coffee in an hour?" required maxLength={120} disabled={disabled}
      autoFocus={Boolean(initial)} defaultValue={initial?.title} />
    <MeetupTypeSelector value={type} disabled={disabled} onChange={next => {
      setType(next);
      if (next === 'virtual') {
        setLocation('');
        setLocationAddress('');
      }
    }} />
    <Field name="start" label="Start time" type="datetime-local" required hint={zone} disabled={disabled} defaultValue={start} />
    {type === 'virtual' ? <p className="hint">Crew members can join a private video call. {quickInviteCallHint}</p>
      : <>
        <Field name="location" label="Location name" optional maxLength={200} disabled={disabled} value={location}
          onChange={event => setLocation(event.target.value)} />
        <Field name="locationAddress" label="Location address" optional maxLength={200} disabled={disabled} value={locationAddress}
          onChange={event => setLocationAddress(event.target.value)} />
        {!initial && <p className="hint">Choose a public place, or arrange the spot in a message.
          This invitation closes automatically at its start time.</p>}
      </>}
  </>;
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
      const startsAt = invitationStart(String(form.get('start')), zone);
      const result = requireJson(await api<Invitation>(quickInviteEndpoint, {
        method: 'POST',
        body: { clientId, title: form.get('title'), location: form.get('location'), locationAddress: form.get('locationAddress'),
          meetupType: form.get('meetupType'), startsAt },
      }));
      showSaveSuccess('Invitation posted.');
      navigate(`${quickInvitePath}/${result.id}`, { replace: true });
    });
  }

  return <>
    {back}
    <Intro title="Anyone Free?" summary="Invite the crew to get together in the next 24 hours." />
    <form className="panel detail-panel grid gap-4" onSubmit={submit} onChange={() => setEditing(true)}
      data-release-editing={editing || action.pending || undefined}>
      <QuickInviteFields zone={zone} disabled={action.pending} />
      <p className="hint">Visible to crew members.</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={action.pending} pending={action.pending}>Post invitation</Button>
        {action.pending ? <span className="button quiet" aria-disabled="true">Cancel</span>
          : <Link className="button quiet" to="/meetups">Cancel</Link>}
      </div>
      <Feedback action={action} />
    </form>
  </>;
}

function MessageLink({ person, label, ariaLabel, disabled }: { person: Person; label: string; ariaLabel?: string; disabled: boolean }) {
  return disabled ? <span className="button quiet shrink-0" aria-disabled="true">{label}</span>
    : <Link className="button quiet shrink-0" to={`/chat/dm/${person.id}`} aria-label={ariaLabel}>{label}</Link>;
}

export function Spontaneous() {
  const { id } = useParams();
  return <InvitationDetail key={id} id={id!} />;
}

function InvitationDetail({ id }: { id: string }) {
  const { api, chat, crew, showSaveSuccess } = useOutletContext<AppContext>();
  const detailPath = `${quickInviteEndpoint}/${encodeURIComponent(id)}`;
  const { data, error, errorStatus, invalidated, refreshing, refresh } = useInvitationResource<Invitation>(detailPath, api, chat, false);
  const interest = useAction();
  const cancel = useAction();
  const copyLink = useAction();
  const [sharing, setSharing] = useState(false);
  const [editing, setEditing] = useState<InvitationFields>();
  const shareButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const active = data?.status === 'active' && data.expiresAt > Date.now() ? data : null;
  const completed = data?.status === 'expired' ? data : data?.status === 'active' && !active ? completedInvitation(data) : null;
  useInvitationExpiry(refresh, active?.expiresAt);
  const closeEditor = useCallback(() => {
    setEditing(undefined);
    editButton.current?.focus({ preventScroll: true });
  }, []);
  const editorUnavailable = errorStatus === 404 || Boolean(data && !active?.canManage);
  useLayoutEffect(() => {
    if (editing && editorUnavailable) closeEditor();
  }, [closeEditor, editing, editorUnavailable]);
  const busy = refreshing || interest.pending || cancel.pending;
  const virtual = active?.meetupType === 'virtual';
  const inviteUrl = active ? urls.share(`${quickInvitePath}/${active.id}`) : '';
  const calendarDurationMinutes = virtual ? quickInviteCallDurationMinutes : 60;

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
    <div className="meetup-toolbar">
      {back}
      {active?.canManage && <div className="ml-auto flex items-center gap-1">
        <Button ref={editButton} variant="quiet icon" aria-label="Edit quick invite" title="Edit quick invite" aria-haspopup="dialog"
          aria-disabled={busy} onClick={() => {
            if (!busy) setEditing({
              title: active.title, startsAt: active.startsAt, location: active.location, locationAddress: active.locationAddress ?? null,
              meetupType: active.meetupType,
            });
          }}>
          <Pencil size={16} aria-hidden="true" />
        </Button>
        <ConfirmAction title="Cancel invitation" triggerLabel="Cancel invitation" variant="quiet icon text-error"
          description="Close this invitation and notify interested crew members."
          action={cancel} disabled={busy} confirmVariant="danger"
          onConfirm={() => change(cancel, 'cancel', 'POST', 'Invitation canceled.')}>
          <Trash2 size={16} aria-hidden="true" />
        </ConfirmAction>
      </div>}
    </div>
    {editing && !editorUnavailable && <EditQuickInvite path={detailPath} original={editing} refresh={refresh}
      checkingAccess={invalidated} loadError={error} refreshing={refreshing} onClose={closeEditor} />}
    {errorStatus === 404 ? <Intro title="Invitation unavailable" />
      : error ? <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>
      : !data ? <Loading />
      : completed ? <>
        <Intro title={completed.title}>
          <div className="facts"><span className="fact">Quick invite</span><span className="fact">Completed</span>
            {completed.meetupType === 'virtual' && <span className="fact">{meetupTypeLabels.virtual}</span>}
          </div>
        </Intro>
        <section className="panel detail-panel best-suggestion" aria-label="Invitation details">
          <p className="eyebrow">Start time</p>
          <p className="text-xl font-semibold"><InvitationTime startsAt={completed.startsAt} /></p>
        </section>
      </>
      : !active ? <Intro title="Invitation canceled" />
      : <>
        <Intro title={active.title}>
          <div className="facts">
            <span className="fact break-words">{active.organizer.displayName} is organizing</span>
            <span className="fact" aria-live="polite">{active.interestCount} interested</span>
            {virtual && <span className="fact">{meetupTypeLabels.virtual}</span>}
          </div>
        </Intro>
        <Feedback action={cancel} className="mb-3 empty:hidden" />
        <section className="panel detail-panel best-suggestion relative" aria-label="Invitation details">
          <p className="eyebrow pr-6">Start time</p>
          <p className="text-xl font-semibold"><InvitationTime startsAt={active.startsAt} /></p>
          {refreshing && <Spinner className="absolute right-4 top-4" />}
          {!virtual && <>
            {active.location && <p className="mt-3 break-words">{active.location}</p>}
            {active.locationAddress && <p className={active.location ? 'mt-1 break-words' : 'mt-3 break-words'}>
              <a className="underline" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(active.locationAddress)}`}
                target="_blank" rel="noopener noreferrer">{active.locationAddress}</a>
            </p>}
          </>}
          {virtual
            ? <JoinVideoCall key={active.startsAt} api={api} path={detailPath} start={active.startsAt}
                durationMinutes={quickInviteCallDurationMinutes} hint={quickInviteCallHint} disabled={busy} />
            : <p className="hint mt-2">Closes automatically at the start time.</p>}
          {!active.isOrganizer && <section className="mt-4 border-t border-border pt-4" aria-label="Your response">
            <div className="flex flex-wrap gap-2">
              <Button variant={active.interested ? 'quiet' : 'primary'} disabled={busy} pending={interest.pending}
                onClick={() => change(interest, 'interest', active.interested ? 'DELETE' : 'PUT',
                  active.interested ? 'Interest withdrawn.' : 'Interest saved.')}>
                {active.interested ? 'Withdraw' : 'I’m interested'}
              </Button>
              {active.interested && <MessageLink person={active.organizer} label="Message organizer" disabled={busy} />}
            </div>
            <Feedback action={interest} />
          </section>}
          <MeetupTools calendar={{
            title: active.title, start: active.startsAt, end: active.startsAt + calendarDurationMinutes * 60_000,
            meetingSpot: virtual ? 'Virtual' : [active.location, active.locationAddress].filter(Boolean).join(', '), url: inviteUrl,
          }} calendarNote={!virtual && <p className="hint mt-2">Your calendar reserves one hour. Confirm the duration with the organizer.</p>}
          shareActions={<>
            <Button ref={shareButton} variant="quiet" aria-haspopup="dialog" disabled={busy} onClick={() => {
              crew.refresh();
              setSharing(true);
            }}>
              <MessageCircle size={14} aria-hidden="true" />Share to Chat
            </Button>
            <Button variant="quiet" disabled={busy || copyLink.pending} pending={copyLink.pending} onClick={() => copyLink.run(async () => {
              try {
                await navigator.clipboard.writeText(inviteUrl);
              } catch {
                throw new Error('Could not copy the link. Copy the URL from your browser’s address bar.');
              }
              showSaveSuccess('Quick invite link copied.');
            })}>
              <Copy size={14} aria-hidden="true" />Copy link
            </Button>
          </>} shareFeedback={<Feedback action={copyLink} className="empty:hidden" />} />
        </section>
        {sharing && <ShareToChatDialog attachment={{ quickInviteId: active.id }} onClose={() => {
          setSharing(false);
          shareButton.current?.focus({ preventScroll: true });
        }} />}
        {active.roster && <section className="mt-6" aria-labelledby="interested-crew">
          <h2 id="interested-crew">Interested Crew</h2>
          {active.roster.length > 0 ? <ul className="mt-2 divide-y divide-border">
            {active.roster.map(person => <li key={person.id} className="flex items-center justify-between gap-2 py-1">
              <span className="min-w-0 break-words">{person.displayName}</span>
              <MessageLink person={person} label="Message" ariaLabel={`Message ${person.displayName}`} disabled={busy} />
            </li>)}
          </ul> : <p className="hint mt-2">No names to show.</p>}
          {active.interestCount > active.roster.length && <p className="hint mt-2">Some members keep their interest private.</p>}
        </section>}
        {!active.isOrganizer && <footer className="footer">
          <p>Expressing interest does not confirm a plan. Message the organizer to arrange the details.</p>
          <p className="mt-1">Only the organizer can see the response list. Your attendance-name setting applies.
            Sending a direct message identifies you to the organizer.</p>
        </footer>}
      </>}
  </>;
}

function EditQuickInvite({ path, original, refresh, checkingAccess, loadError, refreshing, onClose }: {
  path: string; original: InvitationFields; refresh: () => void; checkingAccess: boolean;
  loadError: string; refreshing: boolean; onClose: () => void;
}) {
  const { api, showSaveSuccess } = useOutletContext<AppContext>();
  const action = useAction();
  const dialog = useRef<HTMLDialogElement | null>(null);
  const viewportRef = useDialogViewport();
  const [conflict, setConflict] = useState(false);
  const [zone] = useState(deviceTimeZone);
  const { date, time } = zonedInput(original.startsAt, zone);
  const initial = { ...original, start: `${date}T${time}` };
  const disabled = checkingAccess || Boolean(loadError) || conflict || action.pending;

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const form = new FormData(event.currentTarget);
    void action.run(async () => {
      const start = String(form.get('start'));
      const startsAt = start === initial.start ? original.startsAt : invitationStart(start, zone);
      try {
        await api(path, {
          method: 'PATCH',
          body: { title: form.get('title'), location: form.get('location'), locationAddress: form.get('locationAddress'),
            meetupType: form.get('meetupType'), startsAt, original },
        });
      } catch (problem) {
        const { status } = requestError(problem);
        if (status === 404 || status === 409) {
          setConflict(true);
          refresh();
        }
        throw problem;
      }
      dialog.current?.close();
      showSaveSuccess('Quick invite saved.');
      refresh();
    });
  }

  return <dialog className="dialog form-dialog" ref={element => { dialog.current = element; viewportRef(element); }}
    aria-labelledby="edit-quick-invite-title" onClose={onClose} data-release-editing
    onCancel={event => { if (action.pending) event.preventDefault(); }}>
    <h2 id="edit-quick-invite-title">Edit Quick Invite</h2>
    <form className="mt-4 grid gap-4" onSubmit={submit}>
      <div className={checkingAccess ? 'hidden' : 'contents'}>
        <QuickInviteFields zone={zone} disabled={action.pending} initial={initial} />
        <Feedback action={action} className="empty:hidden" />
      </div>
      {loadError ? <RequestError onRetry={refresh} pending={refreshing}>{loadError}</RequestError>
        : checkingAccess && <Loading />}
      <div className="dialog-actions">
        <Button variant="quiet" disabled={action.pending} onClick={() => dialog.current?.close()}>Cancel</Button>
        <Button type="submit" disabled={disabled} pending={action.pending}>Save changes</Button>
      </div>
    </form>
  </dialog>;
}
