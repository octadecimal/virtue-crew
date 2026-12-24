import { useDialogViewport } from './dialog-viewport';
import { useHookstate, type State } from '@hookstate/core';
import { ArrowDown, ArrowRight, ArrowUp, CalendarDays, Check, ChevronRight, HelpCircle, Clock, Copy, Lightbulb, MessageCircle, Pencil, Plus, Trash2, X, Zap } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type MutableRefObject, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import {
  meetupDescriptionMaxLength, meetupWelcomeNoteMaxLength, type MeetupType, type WelcomePerson, type WelcomeState,
} from '../../server/src/meetup-limits.ts';
import { activityIdeasPath, MeetupSections, useActivityIdea } from './activity-ideas';
import { newClientId, requestError, requireJson, useAction, useResource, type ActionStatus, type ApiRequest, type RequestOptions } from './api';
import type { AppContext, Member } from './app-types';
import { CrewProfileDialog } from './crew-profile';
import { BioReminder } from './bio-reminder';
import { SobrietyReminder } from './sobriety-reminder';
import { InstallReminder, useInstallReminder } from './install-reminder';
import type { Availability } from './free-time';
import { MeetupFeedback } from './meetup-feedback';
import { MeetupPhotos, type MeetupPhotoCollection } from './meetup-photos';
import { JoinVideoCall, MeetupTools, MeetupTypeSelector, meetupTypeLabels } from './meetup-format';
import { ConfirmModeration, ModerationReason } from './moderation';
import { MeetupWelcome, welcomeNoteLabel } from './meetup-welcome';
import { isAndroid, nativeResume, urls } from './native';
import { useRandomReminder, useReminderDismissal } from './reminders';
import { ShareToChatDialog } from './share-to-chat';
import { QuickInviteList, InvitationTime, quickInvitePath, useActiveQuickInvites, useQuickInviteHistory, type ArchivedInvitation } from './spontaneous';
import { canonicalTimeZone, dateRange, durationLabel, meetupDate, meetupDateTime, meetupHours, zonedInput, zonedInstants } from './time.ts';
import { Button, ConfirmAction, Feedback, Field, Intro, Loading, RequestError, Spinner, useSaveToast } from './ui';

type Rsvp = 'yes' | 'maybe' | 'no';
type SeriesFrequency = 'daily' | 'weekly';
const frequencyLabel = (frequency?: SeriesFrequency) => frequency === 'daily' ? 'Daily' : 'Weekly';

type MeetupShareTools = { shareActions: ReactNode; shareFeedback: ReactNode };
type RsvpCounts = { canMakeIt: number; maybe: number; cantMakeIt: number };
export type MeetupSummary = {
  id: number; title: string; startDate: string; endDate: string; durationMinutes: number; planningTimeZone: string;
  organizerId: number; organizerName: string; confirmedStart: string | null; meetingSpot: string | null;
  meetingAddress: string | null;
  meetupType: MeetupType; hasVideoCall: boolean;
  proposedStart: string | null; proposalVersion: number; rsvp: Rsvp | null; proposalFitsSchedule: boolean | null;
  rsvpTally?: RsvpCounts;
  seriesId?: number;
  seriesFrequency?: SeriesFrequency;
  seriesOrdinal?: number;
  seriesAdjusted?: boolean;
};
type ProjectedMeetup = Omit<MeetupSummary, 'id' | 'seriesId' | 'seriesOrdinal' | 'proposedStart' | 'rsvp'> & {
  id: null; seriesId: number; seriesOrdinal: number; proposedStart: string; rsvp: null; description?: string | null;
};

type ScheduleImpact = { gained: number; lost: number; retainedYes: number; replyAgainYes: number; replyAgain: number };
type TimePreview = { total: number; count: number; organizerFits: boolean; impact: ScheduleImpact | null };
type MeetupSuggestion = { start: string; end: string; count: number; impact?: ScheduleImpact | null };
type TimeSuggestions = { total: number; responded: number; suggestions: MeetupSuggestion[] };
type MeetupDetails = MeetupSummary & {
  description: string | null; welcomeNote: string | null; canManage: boolean; photosOpen: boolean;
  attendees?: Record<Rsvp, { id?: number; displayName: string }[]>;
  rsvpTally?: RsvpCounts & { awaitingReply: number };
  series?: { revision: number; endDate: string | null; stopped: boolean };
};
type ScheduleSettings = { startDate: string; endDate: string; durationMinutes: number; planningTimeZone: string };
type SeriesScope = 'one' | 'future';
type ScheduleChoice = { start: string; nearby?: boolean; acknowledgeAvailability?: boolean; scope?: SeriesScope; acknowledgeDst?: boolean };
type SeriesDate = {
  id?: number; start: string; nextStart?: string; organizerFits?: boolean; adjusted?: boolean;
  impact?: ScheduleImpact | null; canceled?: boolean;
};
type SeriesPreview = { dates: SeriesDate[]; customized?: boolean; duplicate?: boolean };
export type MeetupResource = Pick<ReturnType<typeof useResource>, 'refresh' | 'refreshing' | 'error'>;
type MeetupAction = ReturnType<typeof useAction>;
type ReplyFocus = MutableRefObject<{ meetupId: number; answer: string } | null>;
type InlineReply = { state: State<ActionStatus | undefined>; focus: ReplyFocus };
type MeetupForm = {
  title: string; description: string; welcomeNote: string; meetingSpot: string; meetingAddress: string;
  meetupType: MeetupType; date: string; durationMinutes: string;
};

export function useMeetupEvents(refresh: (meetupId?: string) => void, memberId: number, id?: string, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    let events: EventSource;
    function connect() {
      events?.close();
      const stream = events = new EventSource(urls.api('/api/meetups/events'), { withCredentials: isAndroid });
      stream.onopen = () => refresh();
      stream.onmessage = (event) => {
        if (id === undefined || event.data === id) refresh(event.data);
      };
      stream.onerror = () => {
        // A rejected connection can mean the session ended. Let the resource request handle the 401.
        if (stream.readyState === EventSource.CLOSED) refresh();
      };
    }
    connect();
    if (isAndroid) window.addEventListener(nativeResume, connect);
    return () => {
      events.close();
      if (isAndroid) window.removeEventListener(nativeResume, connect);
    };
  }, [enabled, id, memberId, refresh]);
}

export function Meetups() {
  const { api, member, focusContent } = useOutletContext<AppContext>();
  const { data, error, refresh } = useResource<Availability>('/me/availability', api);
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
  const [sobrietyDismissed, dismissSobriety] = useReminderDismissal('sobriety', member, 7);
  const [installDismissed, dismissInstall] = useReminderDismissal('install', member, 1);
  const installEligible = useInstallReminder(api, member.id);
  const hasFreeTime = data && (data.weekly.length > 0 ||
    data.windows.some((window) => Date.parse(window.end) > Date.now()));
  const eligible: ('setup' | 'free-time' | 'bio' | 'install' | 'sobriety')[] = [];
  if (data && !error) {
    if (!member.displayName.trim() && !setupDismissed) eligible.push('setup');
    if (!hasFreeTime && !freeTimeDismissed) eligible.push('free-time');
    if (!member.aboutMe.trim() && !bioDismissed) eligible.push('bio');
  }
  if (installEligible && !installDismissed) eligible.push('install');
  if (!member.sobrietyDate && !sobrietyDismissed) eligible.push('sobriety');
  const reminder = useRandomReminder(installEligible === null || (!data && !error) ? [] : eligible);

  return (
    <>
      <MeetupList />
      {(reminder || (!error && hasFreeTime === false)) && <div className="meetup-reminders mt-5">
        {reminder === 'setup' && <ProfileReminder memberId={member.id} onDismiss={() => {
          setSetupDismissed(true);
          focusContent();
        }} />}
        {reminder === 'install' && <InstallReminder onDismiss={() => { dismissInstall(); focusContent(); }} />}
        {reminder === 'bio' && <BioReminder onDismiss={() => { dismissBio(); focusContent(); }} />}
        {reminder === 'sobriety' && <SobrietyReminder onDismiss={() => { dismissSobriety(); focusContent(); }} />}
        {!error && hasFreeTime === false && <FreeTimeReminder card={reminder === 'free-time'} afterCard={Boolean(reminder && reminder !== 'free-time')} dismiss={dismissFreeTime} />}
      </div>}
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
    </>
  );
}

function FreeTimeReminder({ card, afterCard, dismiss }: { card: boolean; afterCard: boolean; dismiss: () => void }) {
  const setupLink = useRef<HTMLAnchorElement>(null);

  return (
    <section className={card ? 'contextual-reminder' : afterCard ? 'mt-4' : 'mb-4'}
      aria-labelledby={card ? 'free-time-reminder-title' : undefined}>
      {card && (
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

export function canReplyToMeetup(meetup: MeetupSummary, now: number) {
  const start = meetup.confirmedStart ?? meetup.proposedStart;
  return start !== null && Date.parse(start) > now;
}

const historyLabels = {
  completed: 'Completed',
  proposalPassed: 'Proposal Time Passed',
  expired: 'Expired',
};
type HistoryStatus = keyof typeof historyLabels;

export function meetupHistoryStatus(meetup: MeetupSummary, now: number): HistoryStatus | null {
  const start = meetup.confirmedStart ?? meetup.proposedStart;
  if (start) {
    if (Date.parse(start) + meetup.durationMinutes * 60_000 > now) return null;
    return meetup.confirmedStart ? 'completed' : 'proposalPassed';
  }
  return meetup.endDate < zonedInput(now, meetup.planningTimeZone).date ? 'expired' : null;
}

export function useMeetupNow(meetups: MeetupSummary | MeetupSummary[] | null) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!meetups) return;
    const scheduled = Array.isArray(meetups) ? meetups : [meetups];
    let timer: number;
    function update() {
      window.clearTimeout(timer);
      const time = Date.now();
      let next = time + 30_000;
      for (const meetup of scheduled) {
        const start = meetup.confirmedStart ?? meetup.proposedStart;
        if (!start) continue;
        const timestamp = Date.parse(start);
        for (const boundary of [timestamp, timestamp + meetup.durationMinutes * 60_000]) {
          if (boundary > time && boundary < next) next = boundary;
        }
      }
      setNow(time);
      timer = window.setTimeout(update, next - time);
    }
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [meetups]);
  return now;
}

function MeetupList() {
  const { api, member, chat } = useOutletContext<AppContext>();
  const { unreadCount } = chat;
  const { state } = useLocation();
  const [params] = useSearchParams();
  const seriesId = params.get('series') ?? undefined;
  const seriesHistory = Boolean(seriesId) && params.get('history') === '1';
  const dateOrdinal = seriesId ? params.get('date') : null;
  const [sharing, setSharing] = useState<ProjectedMeetup | null>(null);
  const [focusedDate, setFocusedDate] = useState<{ id: number; unanswered: boolean } | null>(null);
  const proposedId = typeof state?.proposedId === 'number' ? state.proposedId : undefined;
  const loadDates = useCallback(async (path: string, options: RequestOptions) => {
    const [meetups, projections] = await Promise.all([
      api<MeetupSummary[]>(path, options),
      seriesId && !seriesHistory
        ? api<ProjectedMeetup[]>(`/meetups/series/${encodeURIComponent(seriesId)}/dates`, options).catch(error => {
          if (requestError(error).status === 404) return [];
          throw error;
        })
        : [],
    ]);
    return { meetups: meetups ?? [], projections: projections ?? [] };
  }, [api, seriesId, seriesHistory]);
  const resource = useResource(seriesId ? `/meetups?series=${encodeURIComponent(seriesId)}` : '/meetups', loadDates);
  useMeetupEvents(resource.refresh, member.id);
  const { error, refresh } = resource;
  const data = resource.data?.meetups ?? null;
  const materialized = new Set(data?.map(meetup => meetup.seriesOrdinal));
  const projections = (resource.data?.projections ?? []).filter(meetup => !materialized.has(meetup.seriesOrdinal));
  const selectedDate = projections.find(meetup => String(meetup.seriesOrdinal) === dateOrdinal);
  const selectedMeetup = dateOrdinal === null ? undefined : data?.find(meetup => String(meetup.seriesOrdinal) === dateOrdinal);
  const seriesFrequency = data?.[0]?.seriesFrequency ?? projections[0]?.seriesFrequency;
  const now = useMeetupNow(data);
  const quickInviteHistory = useQuickInviteHistory(api, chat, !seriesId);
  const quickInvites = useActiveQuickInvites(api, chat, !seriesId, quickInviteHistory.refresh);
  const empty = data?.length === 0 && !projections.length && !error;

  const history = new Map<number, HistoryStatus>();
  const upcoming = (data ?? []).filter(meetup => {
    const status = meetupHistoryStatus(meetup, now);
    if (status) history.set(meetup.id, status);
    return !status;
  });
  const chronological = [...upcoming].sort((a, b) => historyTime(a) - historyTime(b));
  const ongoing = chronological.filter(meetup => meetup.seriesId && historyTime(meetup) <= now);
  const focused = chronological.find(meetup => meetup.id === focusedDate?.id);
  const selected = oneDatePerSeries([...ongoing, ...(focused ? [focused] : []), ...chronological]);
  const visible = new Set(selected.map(meetup => meetup.id));
  // Retaining a date must not move its row when a link or reply gains focus.
  const representatives = chronological.filter(meetup => visible.has(meetup.id));
  const next = representatives.find(meetup => meetup.confirmedStart && (meetup.hasVideoCall || canReplyToMeetup(meetup, now)));
  const unanswered = representatives.filter(meetup =>
    (!meetup.confirmedStart && canReplyToMeetup(meetup, now) && meetup.rsvp === null)
    || (meetup.id === focusedDate?.id && focusedDate.unanswered));
  const pending = new Set(unanswered.map(meetup => meetup.id));
  const remaining = representatives.filter(meetup => meetup.id !== next?.id && !pending.has(meetup.id));
  const past = (data ?? []).filter(meetup => history.has(meetup.id)).sort((a, b) => historyTime(b) - historyTime(a));
  // A new proposal or reply can move its card between sections while a request is in flight.
  const replies = useHookstate<Record<number, ActionStatus | undefined>>({});
  const replyFocus: ReplyFocus = useRef(null);
  const advanceFocus: ReplyFocus = useRef(null);
  useLayoutEffect(() => {
    replyFocus.current = null;
    const saved = advanceFocus.current;
    if (!saved) return;
    const button = document.getElementById(`meetup-row-${saved.meetupId}`)
      ?.querySelector<HTMLButtonElement>(`button[value="${saved.answer}"]`);
    if (!button) return;
    advanceFocus.current = null;
    if (document.activeElement === document.body) button.focus();
  });
  const groupProps = { resource, memberId: member.id, proposedId, replies, replyFocus, now, grouped: !seriesId };
  function retainDate(id: number | null, unanswered: boolean) {
    setFocusedDate(current => id === current?.id ? current : id === null ? null : { id, unanswered });
  }

  if (selectedMeetup && !sharing) return <Navigate replace to={`/meetups/${selectedMeetup.id}`} />;
  return (
    <>
      {sharing && <ShareToChatDialog attachment={async () => ({
        meetupId: await materializeDate(api, sharing),
      })} onClose={() => setSharing(null)} />}
      <div className="mb-5 flex flex-col items-start gap-3 max-sm:[&>.intro]:pb-0 sm:mb-0 sm:flex-row sm:items-center sm:justify-between">
        <Intro title="Meetups"
          summary="Plan something ahead, or see who’s free today." />
        <section className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:shrink-0 sm:flex-wrap" aria-label="Meetup actions">
          <Link to="/meetups/new" className="button primary whitespace-nowrap">
            <Plus size={16} aria-hidden="true" />Plan a Meetup
          </Link>
          <Link to="/meetups/anyone-free/new" className="button quiet whitespace-nowrap">
            <Zap size={16} aria-hidden="true" />Anyone Free?
          </Link>
        </section>
      </div>
      <MeetupSections />
      {!seriesId && <QuickInviteList invites={quickInvites} />}
      <section aria-labelledby="planned-meetups-title">
        <h2 className="mb-3" id="planned-meetups-title">Planned Meetups</h2>
        {seriesId && <div className="mb-4 flex flex-wrap items-center gap-3">
          <span className="fact">{seriesFrequency ? `${frequencyLabel(seriesFrequency)} series` : 'Meetup series'}</span>
          <Link to="/meetups" className="text-link">Show all meetups</Link>
          {(seriesHistory || dateOrdinal !== null) && <Link to={seriesPath(Number(seriesId))} className="text-link">Upcoming dates</Link>}
        </div>}
        {proposedId !== undefined && !state?.recurring && <p className="panel best-suggestion mb-4" role="status">
          Meetup proposed. Give everyone a day or two to reply before confirming.
        </p>}
        {error && <RequestError onRetry={refresh}>{error}</RequestError>}
        {!data && !error && <Loading />}
        {empty && seriesId && <p className="panel mb-5">There are no dates in this series.</p>}
        {data && !error && !seriesId && upcoming.length === 0 && <section className="panel detail-panel mb-5" aria-labelledby="empty-meetups-title">
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-primary">
              <CalendarDays size={20} aria-hidden="true" />
            </div>
            <h3 className="text-base font-bold tracking-tight" id="empty-meetups-title">No Upcoming Meetups</h3>
          </div>
          <p className="subtitle mt-1">A little time together starts with an idea. Make a plan or suggest something for the crew.</p>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Link to="/meetups/new" className="button primary w-full"><Plus size={16} aria-hidden="true" />Plan a Meetup</Link>
            <Link to={activityIdeasPath + '/new'} className="button quiet w-full"><Lightbulb size={16} aria-hidden="true" />Suggest an activity idea</Link>
          </div>
        </section>}
        {!seriesId && next?.confirmedStart && <NextConfirmedMeetup key={next.id} meetup={next} start={next.confirmedStart} api={api} />}
        {!seriesId && <MeetupGroup title="Unanswered Proposals" meetups={unanswered} {...groupProps}
          onRetainDate={id => retainDate(id, true)} />}
        {!seriesId && Boolean(unreadCount) && !empty && <section className="panel mb-5 flex flex-wrap items-center justify-between gap-2" aria-labelledby="meetup-attention">
          <h3 className="text-base font-bold tracking-tight" id="meetup-attention">Crew Chat</h3>
          <Link to="/chat" className="text-link">{unreadCount} unread message{unreadCount === 1 ? '' : 's'}</Link>
        </section>}
        {selectedDate && <ProjectedDateDetail meetup={selectedDate} resource={resource}
          share={() => setSharing(selectedDate)} />}
        {dateOrdinal !== null && data && !error && !selectedDate && !selectedMeetup && <p className="panel mb-5">This date is unavailable.</p>}
        {seriesId && !seriesHistory && dateOrdinal === null && <MeetupGroup key={seriesId} title="Upcoming Dates"
          meetups={chronological} projections={projections} {...groupProps} collapse
          onMaterialized={(meetupId, answer) => { advanceFocus.current = { meetupId, answer }; }} />}
        {!seriesId && <MeetupGroup title="Upcoming Meetups" meetups={remaining} {...groupProps}
          onRetainDate={id => retainDate(id, false)} />}
        {quickInviteHistory.error && <RequestError onRetry={quickInviteHistory.refresh} pending={quickInviteHistory.refreshing}>
          {quickInviteHistory.error}
        </RequestError>}
        {dateOrdinal === null && <MeetupGroup title={seriesId ? 'Past Dates' : 'Meetup History'} meetups={seriesId ? past : oneDatePerSeries(past)}
          {...groupProps} proposedId={undefined} history={history} completedInvites={quickInviteHistory.data ?? []} />}
      </section>
    </>
  );
}

function oneDatePerSeries(meetups: MeetupSummary[]) {
  const series = new Set<number>();
  const dates = new Set<number>();
  return meetups.filter(meetup => {
    if (dates.has(meetup.id) || (meetup.seriesId && series.has(meetup.seriesId))) return false;
    dates.add(meetup.id);
    if (meetup.seriesId) series.add(meetup.seriesId);
    return true;
  });
}

function historyTime(meetup: MeetupSummary) {
  return Date.parse(meetup.confirmedStart ?? meetup.proposedStart
    ?? zonedInstants(meetup.endDate, '23:59', meetup.planningTimeZone).at(-1) ?? `${meetup.endDate}T23:59:00Z`);
}

function NextConfirmedMeetup({ meetup, start, api }: { meetup: MeetupSummary; start: string; api: ApiRequest }) {
  const end = meetupEnd(start, meetup.durationMinutes);
  const reply = rsvpOptions.find(([value]) => value === meetup.rsvp)?.[1];
  const path = `/meetups/${meetup.id}`;
  return <section className="panel best-suggestion relative isolate mb-6" aria-labelledby="next-confirmed-meetup">
    <div className="flex items-center gap-2">
      <div className="min-w-0 break-words">
        <h3 id="next-confirmed-meetup" className="eyebrow">Next Confirmed Meetup</h3>
        <Link to={path} className="next-meetup-link" aria-label={`View Meetup: ${meetup.title}`}>
          <h4 className="mt-2 text-xl font-semibold">{meetup.title}</h4>
        </Link>
        <p className="mt-2 font-semibold">{meetupDate(start)} · {meetupHours(start, end, undefined, { planningTimeZone: meetup.planningTimeZone })}</p>
        <p className="subtitle mt-1">{[meetupTypeLabels[meetup.meetupType], meetup.meetingSpot, meetup.meetingAddress].filter(Boolean).join(' · ')}</p>
        {meetup.seriesId && <div className="flex flex-wrap items-center gap-x-2">
          <span className="schedule-fit">Recurs {frequencyLabel(meetup.seriesFrequency)}</span>
          <span className="hint mt-2">{reply ? 'Your reply: ' + reply : 'Awaiting your reply'}</span>
        </div>}
        {meetup.seriesAdjusted && <p className="hint mt-1">Time adjusted for a clock change.</p>}
      </div>
      <ChevronRight size={17} className="ml-auto shrink-0 text-primary" aria-hidden="true" />
    </div>
    {meetup.hasVideoCall && <JoinVideoCall key={start} compact api={api} path={path}
      start={Date.parse(start)} durationMinutes={meetup.durationMinutes} />}
  </section>;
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

function MeetupGroup({ title, meetups, resource, memberId, proposedId, history, completedInvites = [], replies, replyFocus, now, grouped, onRetainDate, collapse = false, projections = [], onMaterialized }: {
  title: string; meetups: MeetupSummary[]; resource: MeetupResource; memberId: number; now: number;
  proposedId?: number; history?: Map<number, HistoryStatus>; completedInvites?: ArchivedInvitation[];
  replies: State<Record<number, ActionStatus | undefined>>; replyFocus: ReplyFocus;
  grouped: boolean; onRetainDate?: (id: number | null) => void; collapse?: boolean;
  projections?: ProjectedMeetup[]; onMaterialized?: (meetupId: number, answer: Rsvp) => void;
}) {
  const id = useId();
  const list = useId();
  const [expanded, setExpanded] = useState(false);
  if (!meetups.length && !projections.length && !completedInvites.length) return null;
  const rows = meetups.map(meetup => ({
    time: history ? historyTime(meetup) : collapse ? -historyTime(meetup) : Number(meetup.id === proposedId),
    row: <MeetupRow key={meetup.id} meetup={meetup} resource={resource} memberId={memberId} now={now}
      highlight={meetup.id === proposedId} historyStatus={history?.get(meetup.id)}
      inlineReply={{ state: replies.nested(meetup.id), focus: replyFocus }} grouped={grouped} onRetainDate={onRetainDate} />,
  }));
  for (const meetup of projections) {
    rows.push({ time: -Date.parse(meetup.proposedStart),
      row: <ProjectedDateRow key={`projected-${meetup.seriesOrdinal}`} meetup={meetup} resource={resource}
        memberId={memberId} onMaterialized={onMaterialized} />,
    });
  }
  for (const invite of completedInvites) {
    rows.push({ time: invite.startsAt, row: <CompletedInvitationRow key={'quick-invite-' + invite.id} invite={invite} /> });
  }
  const canExpand = collapse && rows.length > 3;
  const ordered = rows.sort((a, b) => b.time - a.time);
  const visible = canExpand && !expanded ? ordered.slice(0, 3) : ordered;
  return (
    <section className="mb-6" aria-labelledby={id}>
      <h3 className="mb-3 text-base font-bold tracking-tight" id={id}>{title}</h3>
      <ul id={list} className="grid gap-2.5">
        {visible.map(({ row }) => row)}
      </ul>
      {canExpand && <Button className="mt-3" variant="quiet" aria-expanded={expanded} aria-controls={list} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show fewer dates' : 'Show more dates'}
      </Button>}
    </section>
  );
}

function CompletedInvitationRow({ invite }: { invite: ArchivedInvitation }) {
  return <li className="panel meetup-row">
    <Link className="meetup-link" to={quickInvitePath + '/' + invite.id}>
      <span className="avatar"><Zap size={17} aria-hidden="true" /></span>
      <span className="min-w-0 break-words">
        <strong className="block font-semibold">{invite.title}</strong>
        <span className="hint mt-1 block">
          Quick invite · <InvitationTime startsAt={invite.startsAt} /> · {meetupTypeLabels[invite.meetupType]}
        </span>
        <span className="schedule-fit">{historyLabels.completed}</span>
      </span>
      <ChevronRight size={17} className="ml-auto shrink-0 text-muted" aria-hidden="true" />
    </Link>
  </li>;
}

function MeetupRow({ meetup, resource, memberId, now, highlight, historyStatus, inlineReply, grouped, onRetainDate }: {
  meetup: MeetupSummary; resource: MeetupResource; memberId: number; now: number; highlight: boolean; historyStatus?: HistoryStatus;
  inlineReply: InlineReply; grouped: boolean; onRetainDate?: (id: number | null) => void;
}) {
  const start = meetup.confirmedStart ?? meetup.proposedStart;
  const canReply = canReplyToMeetup(meetup, now);
  const reply = rsvpOptions.find(([value]) => value === meetup.rsvp);
  const retain = grouped && meetup.seriesId && onRetainDate;
  const series = grouped ? meetup.seriesId : undefined;
  const awaiting = !historyStatus && meetup.organizerId === memberId && start && !meetup.confirmedStart;
  const showFit = canReply && !meetup.confirmedStart && (meetup.seriesId || meetup.organizerId !== memberId);
  const status = historyStatus ? historyLabels[historyStatus] : !start ? 'Time to come' : awaiting ? 'Awaiting replies' : null;
  const scrollableStatus = Boolean(series && (status || showFit));
  return <li id={`meetup-row-${meetup.id}`} className={`panel meetup-row${highlight ? ' best-suggestion' : ''}`}
    onFocus={retain ? () => retain(meetup.id) : undefined}
    onBlur={retain ? event => {
      if (!event.currentTarget.contains(event.relatedTarget)) retain(null);
    } : undefined}>
    <Link to={series && historyStatus ? seriesPath(series, true) : `/meetups/${meetup.id}`} className="meetup-link"
      aria-description={series && historyStatus ? 'View past dates in this series' : undefined}>
      <span className="avatar"><CalendarDays size={17} aria-hidden="true" /></span>
      <span className="min-w-0 break-words">
        <strong className="block font-semibold">
          {meetup.title}
          {reply && <span className={`meetup-reply-status ${reply[2]}`} role="img" aria-label={`Your reply: ${reply[1]}`}>
            <RsvpIcon answer={reply[0]} path={reply[3]} />
          </span>}
        </strong>
        <span className="hint mt-1 block">
          {meetup.confirmedStart ? 'Confirmed · ' : meetup.proposedStart && 'Proposed · '}
          {start ? meetupDateTime(start, { planningTimeZone: meetup.planningTimeZone }) : dateRange(meetup.startDate, meetup.endDate, { showWeekday: true })}
          {' · '}{durationLabel(meetup.durationMinutes)}
          {' · '}{meetupTypeLabels[meetup.meetupType]}
        </span>
        {meetup.seriesAdjusted && <span className="hint mt-1 block">Time adjusted for a clock change.</span>}
      </span>
      <ChevronRight size={17} className={`ml-auto shrink-0 text-muted${canReply ? ' meetup-reply-chevron' : ''}`} aria-hidden="true" />
    </Link>
    {canReply && <RsvpControls meetup={meetup} resource={resource} viewerId={memberId} inlineReply={inlineReply} />}
    {(series || status || showFit) && <div
      className={`col-span-full ms-11 flex min-w-0 items-center gap-2 overflow-x-auto whitespace-nowrap rounded-sm [&>.schedule-fit]:mt-0${canReply ? '' : ' mt-2'}`}
      role={scrollableStatus ? 'group' : undefined} aria-label={scrollableStatus ? 'Meetup status' : undefined}
      tabIndex={scrollableStatus ? 0 : undefined}>
      {series && <span className="schedule-fit">Recurs {frequencyLabel(meetup.seriesFrequency)}</span>}
      {status && <span className="schedule-fit">{status}</span>}
      {showFit && <ScheduleFit fits={meetup.proposalFitsSchedule} />}
    </div>}
  </li>;
}

export const seriesPath = (id: number, history = false) => `/meetups?series=${id}${history ? '&history=1' : ''}`;

async function materializeDate(api: ApiRequest, meetup: ProjectedMeetup, answer?: Rsvp) {
  const { seriesId, seriesOrdinal, proposedStart, proposalVersion, durationMinutes } = meetup;
  const { id } = requireJson(await api<{ id: number }>(`/meetups/series/${seriesId}/dates/${seriesOrdinal}`, {
    method: 'POST', body: { start: proposedStart, proposalVersion, durationMinutes, answer },
  }));
  return id;
}

function ProjectedDateRow({ meetup, resource, memberId, onMaterialized }: {
  meetup: ProjectedMeetup; resource: MeetupResource; memberId: number; onMaterialized?: (meetupId: number, answer: Rsvp) => void;
}) {
  return <li className="panel meetup-row">
    <Link className="meetup-link" to={`${seriesPath(meetup.seriesId)}&date=${meetup.seriesOrdinal}`}>
      <span className="avatar"><CalendarDays size={17} aria-hidden="true" /></span>
      <span className="min-w-0 break-words">
        <strong className="block font-semibold">{meetup.title}</strong>
        <span className="hint mt-1 block">{meetupDateTime(meetup.proposedStart, { planningTimeZone: meetup.planningTimeZone })} · {durationLabel(meetup.durationMinutes)}</span>
        {meetup.seriesAdjusted && <span className="hint mt-1 block">Time adjusted for a clock change.</span>}
      </span>
      <ChevronRight size={17} className="ml-auto shrink-0 text-muted meetup-reply-chevron" aria-hidden="true" />
    </Link>
    <RsvpControls meetup={meetup} resource={resource} viewerId={memberId} compact onMaterialized={onMaterialized} />
    <ScheduleFit fits={meetup.proposalFitsSchedule} />
  </li>;
}

function ProjectedDateDetail({ meetup, resource, share }: {
  meetup: ProjectedMeetup; resource: MeetupResource; share: () => void;
}) {
  const { api, member, showSaveSuccess } = useOutletContext<AppContext>();
  const navigate = useNavigate();
  const heading = useId();
  const manage = useAction();
  const pending = resource.refreshing || manage.pending;

  function manageDate() {
    void manage.run(async () => {
      try {
        const id = await materializeDate(api, meetup);
        navigate(`/meetups/${id}`, { replace: true });
        showSaveSuccess('Meetup date saved.');
      } catch (error) {
        if (requestError(error).status === 409) resource.refresh();
        throw error;
      }
    });
  }

  return <section className="panel detail-panel grid gap-3 mb-5" aria-labelledby={heading}>
    <h3 id={heading}>{meetup.title}</h3>
    {meetup.description && <p className="whitespace-pre-wrap break-words">{meetup.description}</p>}
    <MeetupTime start={meetup.proposedStart} end={meetupEnd(meetup.proposedStart, meetup.durationMinutes)} planningTimeZone={meetup.planningTimeZone} />
    <p className="subtitle break-words">{[meetupTypeLabels[meetup.meetupType], meetup.meetingSpot, meetup.meetingAddress].filter(Boolean).join(' · ')}</p>
    {meetup.seriesAdjusted && <p className="hint">Time adjusted for a clock change.</p>}
    <ScheduleFit fits={meetup.proposalFitsSchedule} />
    <DetailRsvp meetup={meetup} resource={{ ...resource, refreshing: pending }} />
    <div className="flex flex-wrap gap-2">
      {(member.id === meetup.organizerId || member.isAdmin) && <Button variant="quiet" onClick={manageDate}
        disabled={pending} pending={manage.pending}>Manage this date</Button>}
      <Button variant="quiet" onClick={share} disabled={pending}>Share to Chat</Button>
    </div>
    <Feedback action={manage} className="empty:hidden" />
  </section>;
}

function seriesFields(meetup: MeetupDetails, scope: SeriesScope) {
  return meetup.series ? { scope, seriesRevision: meetup.series.revision, proposalVersion: meetup.proposalVersion } : {};
}

function ScopeFields({ scope, setScope, disabled }: { scope: SeriesScope; setScope: (scope: SeriesScope) => void; disabled: boolean }) {
  const name = useId();
  return <fieldset className="grid min-w-0 gap-2" disabled={disabled}>
    <legend className="mb-2 text-xs font-semibold">Apply changes to</legend>
    {([['one', 'Only this meetup'], ['future', 'This and following meetups']] as const).map(([value, label]) =>
      <label key={value} className={`flex items-center gap-2 rounded-lg border p-3 ${scope === value ? 'border-primary' : 'border-border'}`}>
        <input type="radio" name={name} checked={scope === value} onChange={() => setScope(value)} />
        <span>{label}</span>
      </label>)}
  </fieldset>;
}

function SeriesDates({ data, zone, future = false, frequency = 'weekly', compact = false }: {
  data: SeriesPreview; zone: string; future?: boolean; frequency?: SeriesFrequency; compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const list = useId();
  const canExpand = compact && data.dates.length > 3;
  const dates = canExpand && !expanded ? data.dates.slice(0, 3) : data.dates;
  const outsideAvailability = canExpand ? data.dates.filter(date => date.organizerFits === false).length : 0;
  const adjusted = canExpand ? data.dates.filter(date => date.adjusted).length : 0;
  const canceled = data.dates.filter(date => date.canceled).length;
  return <>
    {future && <p className="font-semibold">{data.dates.length} upcoming {data.dates.length === 1 ? 'date' : 'dates'} and future {frequency} meetups</p>}
    {data.customized && <p className="hint">Some dates have individual changes. Review the affected dates before continuing.</p>}
    {outsideAvailability > 0 && <p className="hint">{outsideAvailability} {outsideAvailability === 1 ? 'date is' : 'dates are'} outside your saved availability.</p>}
    {adjusted > 0 && <p className="hint">{adjusted} {adjusted === 1 ? 'date is' : 'dates are'} adjusted for clock changes.</p>}
    <ul id={list} className="divide-y divide-border text-base">
      {dates.map((date, index) => <li key={date.id ?? index} className="grid gap-1 py-2">
        <span>{meetupDate(date.start, zone)} · {seriesClock(date.start, zone)}</span>
        {date.canceled && <span className="text-error">Will be canceled</span>}
        {date.nextStart && <span>New time · {meetupDate(date.nextStart, zone)} · {seriesClock(date.nextStart, zone)}</span>}
        {date.adjusted && <span className="hint">Time adjusted for a clock change.</span>}
        {date.organizerFits !== undefined && <span className="hint">{date.organizerFits
          ? 'Fits your saved availability.' : 'Outside your saved availability.'}</span>}
        {date.impact && <span className="hint">{date.impact.retainedYes} Yes replies kept · {date.impact.replyAgainYes} Yes replies need reconfirmation</span>}
      </li>)}
    </ul>
    {canExpand && <Button variant="quiet" aria-expanded={expanded} aria-controls={list} onClick={() => setExpanded(!expanded)}>
      {expanded ? 'Show fewer dates' : `Show all ${data.dates.length} dates`}
    </Button>}
    {canceled > 0 && <p className="hint">{canceled} {canceled === 1 ? 'date will' : 'dates will'} be permanently removed with all replies and shared photos. Reported photos remain in report evidence for 90 days after submission.</p>}
  </>;
}

function seriesClock(start: string, timeZone: string) {
  const minute = zonedInput(start, timeZone).time.endsWith(':00') ? undefined : '2-digit';
  return new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute }).format(new Date(start));
}

function SeriesReview({ children, title }: { children: ReactNode; title: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  useLayoutEffect(() => heading.current?.focus(), []);
  return <section className="panel grid gap-3" aria-labelledby={id}>
    <h2 ref={heading} tabIndex={-1} id={id}>{title}</h2>
    {children}
  </section>;
}

function SeriesAcknowledgments({ dst, setDst, disabled, frequency = 'weekly' }: {
  frequency?: SeriesFrequency;
  dst: boolean; setDst: (checked: boolean) => void; disabled: boolean;
}) {
  return <fieldset className="grid min-w-0 gap-2" disabled={disabled}>
    <legend className="sr-only">{frequencyLabel(frequency)} date acknowledgments</legend>
    <label className="flex items-start gap-2">
      <input type="checkbox" className="mt-1" checked={dst} onChange={event => setDst(event.target.checked)} />
      <span>I understand how {frequency} dates handle clock changes. Skipped times move forward and repeated times use the earlier time.</span>
    </label>
  </fieldset>;
}

export function NewMeetup() {
  const [params] = useSearchParams();
  if (params.has('idea')) return <IdeaMeetup key={params.get('idea')} id={params.get('idea') ?? ''} />;
  return <OrdinaryNewMeetup params={params} />;
}

function OrdinaryNewMeetup({ params }: { params: URLSearchParams }) {
  const sources = params.getAll('duplicate');
  const source = sources[0];
  const valid = sources.length === 1 && /^[1-9]\d*$/.test(source) && Number.isSafeInteger(Number(source));
  const { api, member } = useOutletContext<AppContext>();
  const { data, error, refresh } = useResource<MeetupDetails>(valid ? `/meetups/${source}` : null, api);
  const draftKey = `${source ?? 'new'}:${member.homeTimeZone}`;
  const meetAgain = !!data && params.get('again') === '1' && meetupHistoryStatus(data, Date.now()) === 'completed';
  if (!sources.length) return <MeetupDraft key={draftKey} />;
  if (valid && data && !error && (meetAgain || data.canManage)) {
    return <MeetupDraft key={draftKey} source={data} meetAgain={meetAgain} />;
  }
  return <>
    <Link to="/meetups" className="back-link">← Meetups</Link>
    {!valid ? <RequestError>Invalid meetup to duplicate.</RequestError>
      : error ? <RequestError onRetry={refresh}>{error}</RequestError>
      : data ? <RequestError>Only the organizer or an administrator can duplicate this meetup.</RequestError>
      : <Loading />}
  </>;
}

function IdeaMeetup({ id }: { id: string }) {
  const valid = /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
  const { data, error, refresh, refreshing } = useActivityIdea(valid ? id : null);
  // Keep the member’s draft through a failed refresh or a change in the idea’s state.
  const [draft, setDraft] = useState(data?.canConvert ? data : null);
  if (data?.canConvert && !draft) setDraft(data);
  if (draft) {
    return <MeetupDraft idea={{
      ...draft, interestCount: data?.interestCount ?? draft.interestCount,
      disabled: refreshing || Boolean(error) || !data?.canConvert, refresh,
    }}>
      {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
      {data && !data.canConvert && <IdeaUnavailable meetupId={data.meetupId} />}
    </MeetupDraft>;
  }
  return <>
    <Link to={activityIdeasPath} className="back-link">← Activity Ideas</Link>
    {!valid ? <RequestError>Invalid activity idea.</RequestError>
      : error ? <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>
      : data ? <IdeaUnavailable meetupId={data.meetupId} />
      : <Loading />}
  </>;
}

function IdeaUnavailable({ meetupId }: { meetupId: number | null }) {
  return meetupId ? <p className="panel mt-4">A meetup was created from this idea.{' '}
    <Link to={`/meetups/${meetupId}`} className="text-link">View Meetup</Link>
  </p> : <RequestError>Only the current volunteer for an open idea can create a meetup from it.</RequestError>;
}

function MeetupDraft({ source, meetAgain, idea, children }: {
  source?: MeetupDetails;
  meetAgain?: boolean;
  idea?: { id: number; title: string; description: string | null; interestCount: number; disabled: boolean; refresh: () => void };
  children?: ReactNode;
}) {
  const { api, member, showSaveSuccess } = useOutletContext<AppContext>();
  const [planningTimeZone] = useState(member.homeTimeZone);
  const [initial] = useState<MeetupForm>(() => ({
    title: idea?.title ?? source?.title ?? '', description: idea?.description ?? source?.description ?? '', welcomeNote: '',
    meetingSpot: source?.meetingSpot ?? '', meetingAddress: source?.meetingAddress ?? '', meetupType: source?.meetupType ?? 'inPerson',
    date: source || idea ? '' : zonedInput(Date.now(), planningTimeZone).date,
    durationMinutes: String(source?.durationMinutes ?? 60),
  }));
  const form = useHookstate(() => ({ ...initial }));
  const action = useAction();
  const navigate = useNavigate();
  const formElement = useRef<HTMLFormElement>(null);
  const choiceTrigger = useRef<HTMLElement | null>(null);
  const creationKeys = useRef(new Map<string, string>());
  const [repeat, setRepeat] = useState<'none' | SeriesFrequency>('none');
  const frequency = repeat === 'none' ? undefined : repeat;
  const [ends, setEnds] = useState<'never' | 'date'>('never');
  const [endDate, setEndDate] = useState('');
  const [choice, setChoice] = useState<ScheduleChoice>();
  const [duplicate, setDuplicate] = useState(false);
  const [dst, setDst] = useState(false);
  const settings = {
    startDate: form.date.get(), endDate: form.date.get(),
    durationMinutes: Number(form.durationMinutes.get()), planningTimeZone,
  };
  const recurrence = { frequency, endDate: ends === 'date' ? endDate : null };
  const values = form.get({ noproxy: true });
  const draft = {
    title: values.title.trim(), description: values.description.trim() || null, meetupType: values.meetupType,
    welcomeNote: values.welcomeNote.trim() || null,
    meetingSpot: values.meetupType === 'inPerson' ? values.meetingSpot.trim() || null : null,
    meetingAddress: values.meetupType === 'inPerson' ? values.meetingAddress.trim() || null : null,
    ...settings,
  };
  const preview = useTimeOptions<SeriesPreview>('/meetups/series-preview', api,
    frequency && choice ? { ...draft, ...choice, recurrence } : null);
  const editing = Boolean(frequency) || action.pending || JSON.stringify(values) !== JSON.stringify(initial);

  function create(selection: ScheduleChoice, acknowledgeDuplicate = false) {
    if (idea?.disabled) return;
    action.run(async () => {
      const details = { ...draft, ...selection, ...(idea && { sourceIdeaId: idea.id }),
        ...(acknowledgeDuplicate && { acknowledgeDuplicate: true }) };
      let body: object = details;
      if (frequency) {
        const request = { ...details,
          recurrence: { ...recurrence, acknowledgeDst: dst } };
        const draftKey = JSON.stringify(request);
        const key = creationKeys.current.get(draftKey) ?? newClientId();
        creationKeys.current.set(draftKey, key);
        body = { ...request, recurrence: { ...request.recurrence, key } };
      }
      try {
        const { id, seriesId } = requireJson(await api<{ id: number; seriesId?: number }>('/meetups', { method: 'POST', body }));
        if (idea) {
          showSaveSuccess('Meetup created from idea.');
          navigate(`/meetups/${id}`, { replace: true });
        } else {
          if (seriesId) showSaveSuccess(`${frequencyLabel(frequency)} meetups proposed.`);
          navigate(seriesId ? seriesPath(seriesId) : '/meetups', { replace: true, state: { proposedId: id, recurring: Boolean(seriesId) } });
        }
      } catch (error) {
        if (requestError(error).code === 'meetup-duplicate') {
          if (frequency) preview.refresh();
          else setChoice(selection);
        }
        idea?.refresh();
        throw error;
      }
    });
  }

  function review(selection: ScheduleChoice) {
    if (idea?.disabled || !formElement.current?.reportValidity()) return;
    choiceTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (frequency) setChoice(selection);
    else create(selection);
  }

  function resetChoice() {
    setChoice(undefined);
    setDst(false);
    setDuplicate(false);
    action.clear();
    requestAnimationFrame(() => choiceTrigger.current?.focus());
  }

  return (
    <>
      <Link to={idea ? activityIdeasPath : '/meetups'} className="back-link">← {idea ? 'Activity Ideas' : 'Meetups'}</Link>
      <Intro title={meetAgain ? 'Meet Again' : source ? 'Duplicate Meetup' : 'Plan a Meetup'}
        summary={meetAgain ? 'Review the copied details, then choose a new date and propose a time.'
          : source ? 'Choose a new date and review the details before creating the meetup.'
          : 'Choose a date and a duration. Suggestions use the crew’s saved free time.'} />
      {idea && <p className="panel mb-4">From an activity idea · {idea.interestCount} interested.
        Members reply to your proposed time separately.</p>}
      {children}
      <form ref={formElement} className="grid gap-4" onSubmit={event => event.preventDefault()}
        data-release-editing={editing || undefined}>
        <fieldset className="grid min-w-0 gap-4" disabled={idea?.disabled}>
          <MeetupFields form={form} disabled={action.pending || Boolean(choice)} />
          {!idea && <div className={`grid gap-3${frequency ? ' sm:grid-cols-2' : ''}`}>
            <Field as="select" label="Repeat" value={repeat} disabled={action.pending || Boolean(choice)}
              onChange={event => setRepeat(event.target.value as typeof repeat)}>
              <option value="none">Does not repeat</option>
              <option value="weekly">Weekly</option>
              <option value="daily">Daily</option>
            </Field>
            {frequency && <Field as="select" label="Ends" value={ends} disabled={action.pending || Boolean(choice)}
              onChange={event => setEnds(event.target.value === 'date' ? 'date' : 'never')}>
              <option value="never">Never</option>
              <option value="date">On date</option>
            </Field>}
            {frequency && ends === 'date' && <Field label="Series end date" type="date" required value={endDate}
              disabled={action.pending || Boolean(choice)} onChange={event => setEndDate(event.target.value)} />}
          </div>}
          {frequency && <p className="hint">Browse dates eight weeks ahead. Reply and confirm separately for each date. The crew gets one invitation.</p>}
          <div className={choice ? 'hidden' : 'contents'}>
            <TimeChooser api={api} path="/meetups/time-options" settings={settings} action={action} onPropose={review} seriesFrequency={frequency} />
          </div>
          {frequency && choice && <SeriesReview title={`Review ${frequency === 'daily' ? 'Daily' : 'Weekly'} Dates`}>
            <p className="font-semibold">Every {frequency === 'daily' ? 'day' : new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: planningTimeZone })
              .format(new Date(choice.start))} at {seriesClock(choice.start, planningTimeZone)} · {planningTimeZone}</p>
            <p className="hint">{recurrence.endDate ? `Ends ${dateRange(recurrence.endDate, recurrence.endDate)}` : 'No end date'}</p>
            {preview.data && <SeriesDates data={preview.data} zone={planningTimeZone} compact />}
            {preview.error && <RequestError onRetry={preview.refresh} pending={preview.refreshing}>{preview.error}</RequestError>}
            <p className="hint">Later dates follow this {frequency} rule even if your saved availability changes.</p>
            <SeriesAcknowledgments frequency={frequency}
              dst={dst} setDst={setDst} disabled={action.pending || preview.refreshing} />
            {preview.data?.duplicate && <DuplicateAcknowledgment checked={duplicate} setChecked={setDuplicate} disabled={action.pending || preview.refreshing} />}
            <div className="flex flex-wrap gap-2">
              <Button variant="quiet" disabled={action.pending} onClick={resetChoice}>Change dates or time</Button>
              <Button disabled={action.pending || preview.refreshing || Boolean(preview.error) || !preview.data || !dst
                || (Boolean(preview.data?.duplicate) && !duplicate)}
                pending={action.pending || preview.refreshing} onClick={() => create(choice, duplicate)}>Propose {frequency} meetups</Button>
            </div>
          </SeriesReview>}
          {!frequency && choice && <SeriesReview title="Review Duplicate Meetup">
            <DuplicateAcknowledgment checked={duplicate} setChecked={setDuplicate} disabled={action.pending} />
            <div className="flex flex-wrap gap-2">
              <Button variant="quiet" disabled={action.pending} onClick={resetChoice}>Choose another time</Button>
              <Button disabled={action.pending || !duplicate} pending={action.pending} onClick={() => create(choice, true)}>Propose this time</Button>
            </div>
          </SeriesReview>}
        </fieldset>
        <Feedback action={action} />
      </form>
    </>
  );
}

function DuplicateAcknowledgment({ checked, setChecked, disabled }: {
  checked: boolean; setChecked: (checked: boolean) => void; disabled: boolean;
}) {
  return <label className="flex items-start gap-2">
    <input type="checkbox" className="mt-1" checked={checked} disabled={disabled} onChange={event => setChecked(event.target.checked)} />
    <span>A meetup with this title already starts at this time. Create a separate meetup anyway.</span>
  </label>;
}

function MeetupFields({ form, disabled, scheduled, future }: {
  form: State<MeetupForm>; disabled?: boolean; scheduled?: boolean; future?: boolean;
}) {
  return <>
    <Field label="Title" name="title" required maxLength={120} disabled={disabled} value={form.title.get()}
      onChange={(event) => form.title.set(event.target.value)} />
    {!future && <MeetupTypeSelector disabled={disabled} value={form.meetupType.get()} onChange={type => form.meetupType.set(type)} />}
    <Field as="textarea" label="Description" name="description" optional rows={4} maxLength={meetupDescriptionMaxLength}
      className="resize-y" disabled={disabled} value={form.description.get()}
      onChange={(event) => form.description.set(event.target.value)} />
    {future || form.meetupType.get() === 'inPerson'
      ? <>
        <Field label="Location name" name="meetingSpot" optional maxLength={200} disabled={disabled} value={form.meetingSpot.get()}
          onChange={(event) => form.meetingSpot.set(event.target.value)} />
        <Field label="Location address" name="meetingAddress" optional maxLength={200} disabled={disabled} value={form.meetingAddress.get()}
          hint={future ? 'Location details apply to in-person dates.' : undefined}
          onChange={(event) => form.meetingAddress.set(event.target.value)} />
      </>
      : <p className="hint">A private video link is created when you confirm a time.</p>}
    <Field as="textarea" label={welcomeNoteLabel} name="welcomeNote" optional rows={4} maxLength={meetupWelcomeNoteMaxLength}
      hint="Visible to everyone who can open this meetup, including before they RSVP. Keep personal details out of this note."
      className="resize-y" disabled={disabled} value={form.welcomeNote.get()}
      onChange={event => form.welcomeNote.set(event.target.value)} />
    {!scheduled && <ScheduleFields date={form.date.get()} duration={form.durationMinutes.get()} disabled={disabled}
      onDate={date => form.date.set(date)} onDuration={duration => form.durationMinutes.set(duration)} />}
  </>;
}

function ScheduleFields({ date, duration, disabled, onDate, onDuration }: {
  date: string; duration: string; disabled?: boolean;
  onDate: (date: string) => void; onDuration: (duration: string) => void;
}) {
  return <>
    <Field label="Date" name="date" type="date" required disabled={disabled} value={date}
      onChange={event => onDate(event.target.value)} />
    <Field label="Duration (minutes)" name="durationMinutes" type="number" required min={1} max={1440} step={1}
      disabled={disabled} value={duration} onChange={event => onDuration(event.target.value)} />
  </>;
}

function MeetupTimeZone({ zone }: { zone: string }) {
  const { member } = useOutletContext<AppContext>();
  return canonicalTimeZone(zone) !== canonicalTimeZone(member.homeTimeZone)
    ? <p className="hint">Times for this meetup use {zone}.</p> : null;
}

export function Meetup() {
  const { id } = useParams();
  return <MeetupPage key={id} id={id} />;
}

function MeetupPage({ id }: { id?: string }) {
  const { api, member, crew, chat, setMember, showSaveSuccess } = useOutletContext<AppContext>();
  const [profile, setProfile] = useState<{ person: { id: number; displayName: string }; trigger: HTMLButtonElement } | null>(null);
  const profileToast = useSaveToast();
  const photoFocusFallback = useRef<HTMLAnchorElement>(null);
  const path = id === undefined ? '/meetups' : `/meetups/${encodeURIComponent(id)}`;
  const detail = useResource<MeetupDetails>(path, api);
  const { data, error, errorStatus } = detail;
  const welcomePath = id ? `${path}/welcome` : null;
  const welcome = useResource<WelcomeState>(welcomePath, api);
  const meetup = errorStatus === 404 ? null : data;
  const [sharing, setSharing] = useState(false);
  const shareButton = useRef<HTMLButtonElement>(null);
  const copyLink = useAction();
  const choosingReplacement = useHookstate(false);
  const update = useAction();
  const [confirming, setConfirming] = useState(false);
  const navigate = useNavigate();
  const confirmed = meetup?.confirmedStart && Number.isFinite(Date.parse(meetup.confirmedStart))
    ? meetup.confirmedStart : null;
  const attendees = meetup?.attendees;
  const isOrganizer = member.id === meetup?.organizerId;
  const now = useMeetupNow(meetup);
  const historyStatus = meetup && meetupHistoryStatus(meetup, now);
  const completed = historyStatus === 'completed';
  const seriesStarted = Boolean(meetup?.seriesId && Date.parse(confirmed ?? meetup.proposedStart ?? '') <= now);
  const started = Boolean(confirmed && Date.parse(confirmed) <= now);
  const photos = useResource<MeetupPhotoCollection>(started ? `${path}/photos` : null, api);
  const refresh = useCallback(() => {
    detail.refresh();
    welcome.refresh();
    photos.refresh();
  }, [detail.refresh, welcome.refresh, photos.refresh]);
  useMeetupEvents(refresh, member.id, meetup?.seriesId ? undefined : id);
  const resource = { ...detail, path, refresh };
  const replyResource = meetup && canReplyToMeetup(meetup, now) ? resource : undefined;

  useEffect(() => {
    if (confirmed && (started || completed)) welcome.refresh();
  }, [confirmed, started, completed, welcome.refresh]);

  function openProfile(person: WelcomePerson, trigger: HTMLButtonElement) {
    profileToast.setNotice(null);
    setProfile({ person, trigger });
  }

  function proposeTime(choice: ScheduleChoice, settings: ScheduleSettings) {
    if (!meetup) return;
    update.run(async () => {
      setConfirming(false);
      try {
        await api(`${path}/proposal`, {
          method: 'POST', body: { ...settings, ...choice, proposalVersion: meetup.proposalVersion,
            ...seriesFields(meetup, choice.scope ?? 'one') },
        });
      } catch (error) {
        if (requestError(error).status === 409) refresh();
        throw error;
      }
      if (meetup.seriesId) showSaveSuccess(choice.scope === 'future' ? `${frequencyLabel(meetup.seriesFrequency)} schedule saved.` : 'Meetup time proposed.');
      navigate(meetup.seriesId ? seriesPath(meetup.seriesId) : '/meetups', { replace: true, state: { proposedId: meetup.id } });
    });
  }

  function confirmTime(location: { meetingSpot?: string | null; meetingAddress?: string | null }) {
    if (!meetup) return;
    update.run(async () => {
      setConfirming(true);
      await api(`${path}/confirm`, {
        method: 'POST', body: { proposalVersion: meetup.proposalVersion, ...location },
      });
      choosingReplacement.set(false);
      refresh();
      if (meetup.seriesId) showSaveSuccess('Meetup confirmed.');
    });
  }

  const shareActions = <>
    <Button ref={shareButton} variant="quiet" aria-haspopup="dialog" onClick={() => {
      crew.refresh();
      setSharing(true);
    }}>
      <MessageCircle size={14} aria-hidden="true" className="shrink-0" />Share to Chat
    </Button>
    <Button variant="quiet" disabled={copyLink.pending} pending={copyLink.pending} onClick={() => copyLink.run(async () => {
      try {
        await navigator.clipboard.writeText(urls.share(path));
      } catch {
        throw new Error('Could not copy the link. Copy the URL from your browser’s address bar.');
      }
      showSaveSuccess('Meetup link copied.');
    })}>
      <Copy size={14} aria-hidden="true" className="shrink-0" />Copy link
    </Button>
  </>;
  const shareTools = { shareActions, shareFeedback: <Feedback action={copyLink} className="empty:hidden" /> };
  const seriesLink = meetup?.seriesId && <Link className="button quiet mt-3 w-fit"
    to={seriesPath(meetup.seriesId, Boolean(historyStatus))}>
    <CalendarDays size={16} aria-hidden="true" className="shrink-0" />View series dates
  </Link>;
  const hasTimePanel = confirmed || (meetup?.proposedStart && (!isOrganizer || meetup.rsvpTally));

  return <>
    <div className="meetup-toolbar">
      <Link to="/meetups" className="back-link" ref={photoFocusFallback}>← Meetups</Link>
      {meetup?.canManage && <MeetupActions api={api} meetup={meetup} resource={resource} isOrganizer={isOrganizer} completed={completed} />}
    </div>
    {error && <RequestError onRetry={refresh}>{error}</RequestError>}
    {!meetup && !error && <Loading />}
    {meetup && <>
      <Intro title={meetup.title}>
        {meetup.description && <p className="mt-2 whitespace-pre-wrap break-words">{meetup.description}</p>}
        <div className="facts">
          <span className="fact">{completed ? 'Completed' : confirmed ? 'Meetup confirmed' : 'Finding a time'}</span>
          <span className="fact">{meetupTypeLabels[meetup.meetupType]}</span>
          <span className="fact">{durationLabel(meetup.durationMinutes)} together</span>
          <span className="fact">{meetup.organizerName} is organizing</span>
        </div>
        {meetup.seriesAdjusted && <p className="hint mt-2">Time adjusted for a clock change in {meetup.planningTimeZone}.</p>}
        {!confirmed && meetup.meetingSpot && <p className="mt-3 break-words">{meetup.meetingSpot}</p>}
        {!confirmed && meetup.meetingAddress && <p className="mt-1 break-words">
          <a className="underline" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(meetup.meetingAddress)}`}
            target="_blank" rel="noopener noreferrer">{meetup.meetingAddress}</a>
        </p>}
        {!hasTimePanel && seriesLink}
      </Intro>
      {sharing && <ShareToChatDialog attachment={{ meetupId: meetup.id }} onClose={() => {
        setSharing(false);
        shareButton.current?.focus({ preventScroll: true });
      }} />}
      {confirmed ? <>
        <ConfirmedMeetup path={path} meetup={meetup} start={confirmed} api={api} replyResource={replyResource}
          isOrganizer={isOrganizer} shareTools={shareTools} seriesLink={seriesLink} />
        {isOrganizer && !completed && !seriesStarted && <div className="mt-4">
          {!choosingReplacement.get() ? <Button variant="quiet" onClick={() => choosingReplacement.set(true)}>Reschedule meetup</Button>
            : <OrganizerTimeChooser key={meetup.proposalVersion} meetup={meetup} path={path} api={api}
                action={update} refresh={refresh} onPropose={proposeTime} onCancel={() => choosingReplacement.set(false)} />}
          <Feedback action={update} />
        </div>}
      </>
        : isOrganizer
          ? <OrganizerMeetup key={JSON.stringify([meetup.startDate, meetup.endDate, meetup.durationMinutes, meetup.meetupType])}
              path={path} meetup={meetup} action={update} confirming={update.pending && confirming} choosingReplacement={choosingReplacement}
              api={api} refresh={refresh} seriesStarted={seriesStarted} replyResource={replyResource}
              onPropose={proposeTime} onConfirm={confirmTime} seriesLink={seriesLink} />
          : <InviteeMeetup meetup={meetup} replyResource={replyResource} shareTools={shareTools} seriesLink={seriesLink} />}
      {!confirmed && <div className="mt-3">
        <div className="flex">
          <Link to="/free-time" className="button meetup-action"><Clock size={14} aria-hidden="true" className="shrink-0" />My Free Time</Link>
        </div>
        {isOrganizer && <MeetupTools {...shareTools} />}
      </div>}
      {meetup.welcomeNote && <section className="panel mt-5" aria-labelledby="meetup-welcome-note">
        <h2 id="meetup-welcome-note">{welcomeNoteLabel}</h2>
        <p className="mt-2 whitespace-pre-wrap break-words">{meetup.welcomeNote}</p>
      </section>}
      {welcomePath && confirmed && !completed && meetup.meetupType === 'inPerson' && <MeetupWelcome
        path={welcomePath} resource={welcome} started={started} proposalVersion={meetup.proposalVersion}
        meetupRefreshing={resource.refreshing || Boolean(resource.error)} hasNote={Boolean(meetup.welcomeNote)}
        onProfile={openProfile} />}
      <MeetupPhotos path={path} meetup={meetup} started={started} resource={photos} focusFallback={photoFocusFallback}
        occurrenceDate={meetup.seriesId && confirmed ? meetupDate(confirmed, meetup.planningTimeZone) : undefined} />
      {completed && <MeetupFeedback key={meetup.proposalVersion} path={path} organizer={meetup.organizerName} proposalVersion={meetup.proposalVersion}
        expected={isOrganizer || meetup.rsvp === 'yes' || meetup.rsvp === 'maybe'} />}
      {attendees && <section className="mt-6" aria-labelledby="meetup-responses-title">
        <h2 id="meetup-responses-title">Crew Responses</h2>
        <p className="hint mt-1">For the current meetup time.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {([
            ['yes', 'Attending', Check, 'text-success'],
            ['maybe', 'Maybe', HelpCircle, 'text-[#f6ca7a]'],
            ['no', 'Can’t', X, 'text-error'],
          ] as const).map(([answer, label, Icon, color]) => <div key={answer} className="min-w-0 rounded-xl border border-border bg-card p-4">
            <div className={`flex items-center gap-2 ${color}`}>
              <Icon size={16} aria-hidden="true" />
              <h3>{label}</h3>
              <span className="ml-auto rounded-full bg-background px-2 py-0.5 text-xs font-semibold">{attendees[answer].length}</span>
            </div>
            {attendees[answer].length > 0
              ? <ul className="mt-3 space-y-[4px] text-base">{attendees[answer].map(({ id, displayName }, index) => <li key={index} className="flex min-h-[28px] items-center break-words">
                  {id === undefined ? displayName : <button type="button" className="text-link min-h-[28px] min-w-0 break-words text-left"
                    onClick={event => openProfile({ id, displayName }, event.currentTarget)}>{displayName}</button>}
                </li>)}</ul>
              : <p className="hint mt-3">No replies yet.</p>}
          </div>)}
        </div>
      </section>}
      {profile && <CrewProfileDialog author={profile.person} api={api} viewerId={member.id} setMember={setMember} updates={chat.updates}
        saveToast={profileToast}
        onClose={() => {
          setProfile(null);
          if (profile.trigger.isConnected) profile.trigger.focus({ preventScroll: true });
        }} />}
      {completed && <section className="panel mt-5" aria-labelledby="meet-again-title">
        <h2 id="meet-again-title">Plan Another Meetup</h2>
        <p className="subtitle mt-1">Start with the same details and choose a new date.</p>
        <Link to={`/meetups/new?duplicate=${meetup.id}&again=1`} className="button primary mt-3 w-full">Meet Again</Link>
      </section>}
      <footer className="footer">
        <strong>Only invited crew members can open this meetup.</strong>
        {!confirmed && <p className="mt-1">Exact saved hours stay private.</p>}
      </footer>
    </>}
  </>;
}

function MeetupActions({ api, meetup, resource: { path, refresh, refreshing, error }, isOrganizer, completed }: {
  api: ApiRequest; meetup: MeetupDetails; resource: MeetupResource & { path: string }; isOrganizer: boolean; completed: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const deletion = useAction();
  const disabled = refreshing || Boolean(error);

  return <div className="ml-auto flex min-w-0 items-center gap-1">
    {!completed && <Link to={`/meetups/new?duplicate=${meetup.id}`} className="button quiet icon"
      aria-label="Duplicate meetup" title="Duplicate meetup">
      <Copy size={16} aria-hidden="true" />
    </Link>}
    <Button variant="quiet icon" aria-label="Edit meetup" aria-haspopup="dialog" ref={editButton}
      aria-disabled={disabled || deletion.pending} onClick={() => {
        if (!disabled && !deletion.pending) setEditing(true);
      }}>
      <Pencil size={16} aria-hidden="true" />
    </Button>
    {editing && <EditMeetup api={api} meetup={meetup} path={path} refresh={refresh} completed={completed} onClose={() => {
      setEditing(false);
      editButton.current?.focus();
    }} />}
    {meetup.series ? <>
      <Button variant="quiet icon text-error" aria-label="Delete meetup" aria-haspopup="dialog" ref={cancelButton}
        disabled={disabled} onClick={() => setCanceling(true)}><Trash2 size={16} aria-hidden="true" /></Button>
      {canceling && <CancelSeriesMeetup api={api} meetup={meetup} path={path} refresh={refresh} isOrganizer={isOrganizer}
        onClose={() => { setCanceling(false); cancelButton.current?.focus(); }} />}
    </> : <ConfirmModeration title="Delete meetup" variant="quiet icon text-error" triggerLabel="Delete meetup" recordReason={!isOrganizer}
      description={`Permanently delete “${meetup.title}”, its RSVPs, and all its shared photos? Reported photos remain in report evidence for 90 days after submission.`}
      action={deletion} disabled={disabled}
      onConfirm={reason => deletion.run(async () => {
        await api(path, { method: 'DELETE', body: reason ? { reason } : undefined });
        navigate('/meetups', { replace: true });
      })}>
      <Trash2 size={16} aria-hidden="true" />
    </ConfirmModeration>}
    {deletion.error && <Feedback action={deletion} className="min-w-0 break-words" />}
  </div>;
}

function CancelSeriesMeetup({ api, meetup, path, refresh, isOrganizer, onClose }: {
  api: ApiRequest; meetup: MeetupDetails; path: string; refresh: () => void; isOrganizer: boolean; onClose: () => void;
}) {
  const { showSaveSuccess } = useOutletContext<AppContext>();
  const navigate = useNavigate();
  const [scope, setScope] = useState<SeriesScope>('one');
  const dialog = useRef<HTMLDialogElement | null>(null);
  const reason = useRef<HTMLSelectElement>(null);
  const heading = useId();
  const viewportRef = useDialogViewport();
  const action = useAction();
  const body = seriesFields(meetup, scope);
  const preview = useTimeOptions<SeriesPreview>(`${path}/series-preview`, api, { ...body, operation: 'cancel' });

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  return <dialog className="dialog form-dialog" aria-labelledby={heading} ref={element => { dialog.current = element; viewportRef(element); }}
    onClose={onClose} onCancel={event => { if (action.pending) event.preventDefault(); }}>
    <h2 id={heading}>Cancel Meetups</h2>
    <form className="mt-4 grid gap-3" onSubmit={event => {
      event.preventDefault();
      if (!preview.data || preview.refreshing || preview.error) return;
      action.run(async () => {
        try {
          await api(path, { method: 'DELETE', body: { ...body, reason: reason.current?.value } });
        } catch (problem) {
          if (requestError(problem).status === 409) refresh();
          throw problem;
        }
        showSaveSuccess(scope === 'future' ? `${frequencyLabel(meetup.seriesFrequency)} meetups stopped.` : 'Meetup canceled.');
        navigate(seriesPath(meetup.seriesId!), { replace: true });
      });
    }}>
      <ScopeFields scope={scope} setScope={setScope} disabled={action.pending} />
      <p className="subtitle">{scope === 'future'
        ? 'Permanently remove the affected dates and their replies and stop this series from repeating from here.'
        : 'Permanently remove this meetup and its replies.'}</p>
      {preview.data && <SeriesDates data={preview.data} zone={meetup.planningTimeZone} frequency={meetup.seriesFrequency} future={scope === 'future'} />}
      {preview.error && <SeriesPreviewError preview={preview} refreshMeetup={refresh} />}
      {!isOrganizer && <ModerationReason inputRef={reason} />}
      <div className="dialog-actions mt-0">
        <Button variant="quiet" disabled={action.pending} onClick={() => dialog.current?.close()}>Keep meetups</Button>
        <Button type="submit" disabled={action.pending || preview.refreshing || Boolean(preview.error) || !preview.data}
          pending={action.pending || preview.refreshing}>{scope === 'future' ? 'Cancel dates and stop repeating' : 'Cancel this meetup'}</Button>
      </div>
      <Feedback action={action} className="empty:absolute" />
    </form>
  </dialog>;
}

function SeriesPreviewError({ preview, refreshMeetup }: {
  preview: ReturnType<typeof useTimeOptions<SeriesPreview>>; refreshMeetup?: () => void;
}) {
  return <RequestError pending={preview.refreshing} onRetry={() => {
    if (preview.errorStatus === 409) refreshMeetup?.();
    preview.refresh();
  }}>{preview.error}</RequestError>;
}

function EditMeetup({ api, meetup, path, refresh, completed, onClose }: {
  api: ApiRequest; meetup: MeetupDetails; path: string; refresh: () => void; completed: boolean; onClose: () => void;
}) {
  const { showSaveSuccess } = useOutletContext<AppContext>();
  const navigate = useNavigate();
  const [original] = useState(() => ({
    title: meetup.title, description: meetup.description, meetingSpot: meetup.meetingSpot, meetingAddress: meetup.meetingAddress ?? null,
    welcomeNote: meetup.welcomeNote ?? null,
    meetupType: meetup.meetupType, date: meetup.startDate, durationMinutes: meetup.durationMinutes,
  }));
  const [originalVersion] = useState(meetup.proposalVersion);
  const [originalSeries] = useState(meetup.series);
  const stale = Boolean(originalSeries && originalSeries.revision !== meetup.series?.revision);
  const [scope, setScope] = useState<SeriesScope>('one');
  const [seriesEnd, setSeriesEnd] = useState<{ mode: 'never' | 'date'; date: string }>();
  const form = useHookstate({
    ...original, description: original.description ?? '', meetingSpot: original.meetingSpot ?? '', welcomeNote: original.welcomeNote ?? '',
    meetingAddress: original.meetingAddress ?? '',
    durationMinutes: String(original.durationMinutes),
  });
  const action = useAction();
  const dialog = useRef<HTMLDialogElement | null>(null);
  const viewportRef = useDialogViewport();
  const dateChanged = form.date.get() !== original.date;
  const durationChanged = Number(form.durationMinutes.get()) !== original.durationMinutes;
  const typeChanged = form.meetupType.get() !== original.meetupType;
  const scheduled = Boolean(meetup.confirmedStart || meetup.proposedStart);
  const future = Boolean(meetup.series) && scope === 'future';
  const initialEnd = originalSeries?.endDate;
  const ending = seriesEnd ?? { mode: initialEnd ? 'date' : 'never', date: initialEnd ?? '' };
  const endPatch = seriesEnd && future ? { seriesEndDate: ending.mode === 'date' ? ending.date : null } : {};
  const bodyScope = originalSeries ? { scope, seriesRevision: originalSeries.revision, proposalVersion: originalVersion } : {};
  const preview = useTimeOptions<SeriesPreview>(`${path}/series-preview`, api, originalSeries && !stale
    ? { operation: 'details', ...bodyScope, ...endPatch } : null);

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stale || (meetup.series && (preview.refreshing || preview.error || !preview.data))) return;
    action.run(async () => {
      const values = form.get({ noproxy: true });
      const title = values.title.trim();
      const description = values.description.trim() || null;
      const welcomeNote = values.welcomeNote.trim() || null;
      const canEditLocation = future || values.meetupType === 'inPerson';
      const meetingSpot = canEditLocation ? values.meetingSpot.trim() || null : null;
      const meetingAddress = canEditLocation ? values.meetingAddress.trim() || null : null;
      const body = {
        ...(title !== original.title && { title }),
        ...(description !== original.description && { description }),
        ...(welcomeNote !== original.welcomeNote && { welcomeNote }),
        ...(meetingSpot !== original.meetingSpot && { meetingSpot }),
        ...(meetingAddress !== original.meetingAddress && { meetingAddress }),
        ...(!future && typeChanged && { meetupType: values.meetupType }),
        ...(!scheduled && dateChanged && { startDate: values.date, endDate: values.date }),
        ...(!scheduled && durationChanged && { durationMinutes: Number(values.durationMinutes) }),
        ...(!scheduled && (dateChanged || durationChanged) && { proposalVersion: originalVersion }),
        ...bodyScope, ...endPatch,
      };
      try {
        await api(path, { method: 'PATCH', body });
      } catch (problem) {
        if (meetup.series && requestError(problem).status === 409) refresh();
        throw problem;
      }
      dialog.current?.close();
      showSaveSuccess(future ? `${frequencyLabel(meetup.seriesFrequency)} meetups saved.` : 'Meetup saved.');
      if (meetup.seriesId && preview.data?.dates.some(date => date.id === meetup.id && date.canceled)) {
        navigate(seriesPath(meetup.seriesId), { replace: true });
      } else refresh();
    });
  }

  return <dialog className="dialog form-dialog" ref={element => { dialog.current = element; viewportRef(element); }} aria-labelledby="edit-meetup-title" onClose={onClose}
    onCancel={(event) => { if (action.pending) event.preventDefault(); }}>
    <h2 id="edit-meetup-title">Edit Meetup</h2>
    <form className="mt-4 grid gap-4" onSubmit={submit}>
      {meetup.series && <>
        <p><span className="fact">{frequencyLabel(meetup.seriesFrequency)} series</span></p>
        <ScopeFields scope={scope} setScope={value => {
          setScope(value);
          form.meetupType.set(original.meetupType);
          action.clear();
        }} disabled={action.pending} />
        {preview.data && <SeriesDates data={preview.data} zone={meetup.planningTimeZone} frequency={meetup.seriesFrequency} future={future} />}
        {preview.error && <SeriesPreviewError preview={preview} refreshMeetup={refresh} />}
      </>}
      {stale && <p className="note" role="alert">This {meetup.seriesFrequency ?? 'weekly'} series changed. Close and reopen this dialog to review the latest details.</p>}
      <MeetupFields form={form} disabled={action.pending} scheduled={scheduled} future={future} />
      {future && !meetup.series?.stopped && <>
        <Field as="select" label="Ends" value={ending.mode} disabled={action.pending} onChange={event =>
          setSeriesEnd({ ...ending, mode: event.target.value === 'date' ? 'date' : 'never' })}>
          <option value="never">Never</option><option value="date">On date</option>
        </Field>
        {ending.mode === 'date' && <Field label="Series end date" type="date" required value={ending.date}
          disabled={action.pending} onChange={event => setSeriesEnd({ ...ending, date: event.target.value })} />}
      </>}
      {!scheduled && <MeetupTimeZone zone={meetup.planningTimeZone} />}
      {scheduled && !completed && <p className="hint">{meetup.confirmedStart
        ? 'The organizer can change the date, time, or duration under Reschedule meetup.'
        : 'The organizer can change the date, time, or duration under Propose another time.'}</p>}
      {scheduled && typeChanged && <p className="note" role="status">
        Changing the meetup type keeps the scheduled time and replies.
      </p>}
      <div className="dialog-actions mt-0">
        <Button variant="quiet" disabled={action.pending} onClick={() => dialog.current?.close()}>Cancel</Button>
        <Button type="submit" disabled={action.pending || stale || Boolean(meetup.series && (preview.refreshing || preview.error || !preview.data))}
          pending={action.pending || Boolean(meetup.series && preview.refreshing)}>Save changes</Button>
      </div>
      <Feedback action={action} className="empty:absolute" />
    </form>
  </dialog>;
}

function OrganizerMeetup({ path, meetup, action, confirming, choosingReplacement, api, refresh, seriesStarted, replyResource, onPropose, onConfirm, seriesLink }: {
  path: string; meetup: MeetupDetails; action: MeetupAction; confirming: boolean; choosingReplacement: State<boolean>; api: ApiRequest;
  refresh: () => void; seriesStarted: boolean; replyResource?: MeetupResource; seriesLink: ReactNode;
  onPropose: (choice: ScheduleChoice, settings: ScheduleSettings) => void;
  onConfirm: (location: { meetingSpot?: string | null; meetingAddress?: string | null }) => void;
}) {
  const [spotDraft, setSpotDraft] = useState<string>();
  const [addressDraft, setAddressDraft] = useState<string>();
  const meetingSpot = spotDraft ?? meetup.meetingSpot ?? '';
  const meetingAddress = addressDraft ?? meetup.meetingAddress ?? '';
  const editing = action.pending || meetingSpot !== (meetup.meetingSpot ?? '') || meetingAddress !== (meetup.meetingAddress ?? '');
  const showChooser = !seriesStarted && (!meetup.proposedStart || choosingReplacement.get());
  return <>
    {meetup.proposedStart && meetup.rsvpTally && <section className="panel detail-panel best-suggestion mb-5" aria-labelledby="proposal-title"
      data-release-editing={editing || undefined}>
      <h2 id="proposal-title">Replies</h2>
      <dl className="rsvp-tally">
        <div><dt>Can make it</dt><dd>{meetup.rsvpTally.canMakeIt}</dd></div>
        <div><dt>Maybe</dt><dd>{meetup.rsvpTally.maybe}</dd></div>
        <div><dt>Can’t make it</dt><dd>{meetup.rsvpTally.cantMakeIt}</dd></div>
        <div><dt>Awaiting reply</dt><dd>{meetup.rsvpTally.awaitingReply}</dd></div>
      </dl>
      {meetup.rsvpTally.awaitingReply > 0 && <p className="hint mt-3">Waiting for the crew to respond. Give everyone a day or two to reply before confirming.</p>}
      <div className="mt-6">
        <p className="eyebrow">Proposed time</p>
        <MeetupTime start={meetup.proposedStart} end={meetupEnd(meetup.proposedStart, meetup.durationMinutes)} planningTimeZone={meetup.planningTimeZone} />
        {seriesLink}
      </div>
      {replyResource && <DetailRsvp meetup={meetup} resource={replyResource} />}
      {!seriesStarted && <div className="mt-4 flex flex-wrap gap-2">
        {!showChooser && <Button variant="quiet" onClick={() => choosingReplacement.set(true)}>Propose another time</Button>}
        <ConfirmAction title="Confirm this time" variant="primary" action={action} pending={confirming}
        onConfirm={() => {
          const spot = meetingSpot.trim() || null;
          const address = meetingAddress.trim() || null;
          onConfirm({
            meetingSpot: spot === (meetup.meetingSpot?.trim() || null) ? undefined : spot,
            meetingAddress: address === (meetup.meetingAddress?.trim() || null) ? undefined : address,
          });
        }}
        fields={meetup.meetupType === 'inPerson' && <div className="grid gap-4">
          <Field label="Location name" name="meetingSpot" optional maxLength={200} value={meetingSpot}
            onChange={(event) => setSpotDraft(event.target.value)} />
          <Field label="Location address" name="meetingAddress" optional maxLength={200} value={meetingAddress}
            onChange={(event) => setAddressDraft(event.target.value)} />
        </div>}
        description={meetup.meetupType === 'virtual'
          ? 'Confirm the proposed time and create a private video call for the crew? You can confirm with any reply tally.'
          : 'Confirm the proposed time for the crew? You can confirm with any reply tally.'}>
        Confirm this time
        </ConfirmAction>
      </div>}
    </section>}
    {showChooser && <OrganizerTimeChooser key={meetup.proposalVersion} meetup={meetup} path={path} api={api}
      action={action} refresh={refresh} onPropose={onPropose} onCancel={meetup.proposedStart ? () => choosingReplacement.set(false) : undefined} />}
    <Feedback action={action} />
  </>;
}

function InviteeMeetup({ meetup, replyResource, shareTools, seriesLink }: {
  meetup: MeetupDetails; replyResource?: MeetupResource; shareTools: MeetupShareTools; seriesLink: ReactNode;
}) {
  if (!meetup.proposedStart) return <section className="panel"><h2>Finding a Time</h2>
    <p className="hint mt-2">{meetup.organizerName} hasn’t proposed a time yet.</p>
    <MeetupTools {...shareTools} />
  </section>;

  return <section className="panel detail-panel attendee-meetup" aria-labelledby="proposed-time-title">
    <p className="eyebrow">Proposed time</p>
    <MeetupTime start={meetup.proposedStart} end={meetupEnd(meetup.proposedStart, meetup.durationMinutes)} id="proposed-time-title" planningTimeZone={meetup.planningTimeZone} />
    <ScheduleFit fits={meetup.proposalFitsSchedule} />
    {seriesLink && <div>{seriesLink}</div>}
    {replyResource && <DetailRsvp meetup={meetup} resource={replyResource} />}
    <MeetupTools {...shareTools} />
  </section>;
}

function DetailRsvp({ meetup, resource }: { meetup: MeetupSummary | ProjectedMeetup; resource: MeetupResource }) {
  const { member } = useOutletContext<AppContext>();
  return <div className="mt-4 border-t border-border pt-4">
    <h3 id="rsvp-question">Can you make it?</h3>
    <RsvpControls meetup={meetup} resource={resource} viewerId={member.id} />
  </div>;
}

function ScheduleFit({ fits }: { fits: boolean | null }) {
  return <span className={`schedule-fit ${fits ? 'fits' : ''}`}>
    {fits === null ? 'No saved availability' : fits ? 'Fits your schedule' : 'Doesn’t fit your schedule'}
  </span>;
}

const rsvpOptions = [
  ['yes', 'Yes', 'rsvp-yes', 'm2.8 10 4.8 5.2 9.6-10.4'],
  ['maybe', 'Maybe', 'rsvp-maybe', 'M6 7c.2-2 1.8-3.4 4-3.4 2.3 0 4 1.4 4 3.4 0 2.8-4 3.1-4 5.8'],
  ['no', 'No', 'rsvp-no', 'm4.7 4.7 10.6 10.6m0-10.6L4.7 15.3'],
] as const;

function RsvpIcon({ answer, path }: { answer: Rsvp; path: string }) {
  return <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.85"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={path} />
    {answer === 'maybe' && <circle cx="10" cy="16.1" r="1.05" fill="currentColor" stroke="none" />}
  </svg>;
}

export function RsvpTotals({ title, tally }: { title: string; tally: RsvpCounts }) {
  const counts = { yes: tally.canMakeIt, maybe: tally.maybe, no: tally.cantMakeIt };
  return <div role="group" aria-label={`RSVP totals for ${title}`}>
    <ul className="rsvp-options" role="list">
      {rsvpOptions.map(([answer, label, className, path]) => <li key={answer} className={`rsvp-count ${className}`} title={label}>
        <RsvpIcon answer={answer} path={path} />
        <span className="sr-only">{label}: </span>{counts[answer]}
      </li>)}
    </ul>
  </div>;
}

export function RsvpControls({ meetup, resource: { refresh, refreshing, error }, viewerId, inlineReply, compact = Boolean(inlineReply), pending, onSaved, tally, onMaterialized }: {
  meetup: MeetupSummary | ProjectedMeetup; resource: MeetupResource; viewerId: number; inlineReply?: InlineReply; compact?: boolean;
  pending?: State<boolean | undefined>; onSaved?: (answer: Rsvp | null) => void; tally?: RsvpCounts;
  onMaterialized?: (meetupId: number, answer: Rsvp) => void;
}) {
  const { api, showSaveSuccess } = useOutletContext<AppContext>();
  const action = useAction(inlineReply?.state);
  const [pendingReply, setPendingReply] = useState<Rsvp>();
  const focus = inlineReply?.focus;
  const options = useRef<HTMLDivElement>(null);
  const busy = Boolean(pending?.get()) || action.pending || refreshing;
  const blocked = busy || Boolean(error);
  const reply = rsvpOptions.find(([value]) => value === meetup.rsvp)?.[1];
  const counts = tally && { yes: tally.canMakeIt, maybe: tally.maybe, no: tally.cantMakeIt };

  useLayoutEffect(() => {
    const group = options.current;
    if (!focus || !group) return;
    const previous = focus.current;
    if (previous?.meetupId === meetup.id && document.activeElement === document.body) {
      group.querySelector<HTMLButtonElement>('button[value="' + previous.answer + '"]')?.focus();
    }
    return () => {
      const active = document.activeElement;
      if (meetup.id !== null && active instanceof HTMLButtonElement && group.contains(active)) {
        focus.current = { meetupId: meetup.id, answer: active.value };
      }
    };
  }, [focus, meetup.id]);

  function respond(choice: Rsvp) {
    if (blocked || pending?.get()) return;
    const toggles = meetup.seriesId || meetup.organizerId !== viewerId;
    if (!toggles && meetup.rsvp === choice) return;
    const answer = meetup.rsvp === choice ? null : choice;
    pending?.set(true);
    void action.run(async () => {
      setPendingReply(choice);
      try {
        if (meetup.id === null) {
          const id = await materializeDate(api, meetup, choice);
          onMaterialized?.(id, choice);
        } else {
          await api(`/meetups/${meetup.id}/rsvp`, {
            method: 'POST', body: { proposalVersion: meetup.proposalVersion, answer },
          });
        }
      } catch (error) {
        if (requestError(error).status === 409) refresh();
        throw error;
      }
      refresh();
      if (onSaved) onSaved(answer);
      else showSaveSuccess(answer === null ? 'Reply cleared.' : 'Reply saved.');
    }).finally(() => pending?.set(false));
  }

  return <>
    <div ref={options} className={compact ? 'rsvp-options' : 'rsvp-detail-options'} role="group"
      aria-label={compact ? `Reply to ${meetup.title}` : undefined} aria-labelledby={compact ? undefined : 'rsvp-question'}
      aria-busy={busy}>
      {rsvpOptions.map(([answer, label, className, path]) => <Button key={answer} value={answer} variant={compact ? 'rsvp-option' : 'rsvp-detail-option'}
        className={className} aria-label={compact ? label : undefined} title={compact ? label : undefined} aria-pressed={meetup.rsvp === answer}
        aria-description={counts ? `${counts[answer]} RSVPs` : undefined}
        aria-disabled={blocked} pending={action.pending && pendingReply === answer} onClick={() => respond(answer)}>
        <RsvpIcon answer={answer} path={path} />
        {counts && <span className="text-xs tabular-nums">{counts[answer]}</span>}
        {!compact && label}
      </Button>)}
    </div>
    {!compact && <p className="hint mt-3" role="status">
      {reply ? 'Your reply: ' + reply : 'Awaiting your reply'}
    </p>}
    <Feedback action={action} className={compact ? `${inlineReply ? 'meetup-inline-feedback col-span-full ' : ''}mt-0 ${action.error ? '' : 'sr-only'}` : ''} />
  </>;
}

function meetupEnd(start: string, durationMinutes: number) {
  return new Date(Date.parse(start) + durationMinutes * 60_000).toISOString();
}

function MeetupTime({ start, end, id, planningTimeZone }: { start: string; end: string; id?: string; planningTimeZone?: string }) {
  return <><h2 id={id} className="meetup-detail-date text-[22px] leading-tight">{meetupDate(start)}</h2>
    <p className="subtitle meetup-detail-hours mt-1 text-[16px]">{meetupHours(start, end, undefined, { planningTimeZone })}</p></>;
}

function OrganizerTimeChooser({ meetup, path, api, action, refresh, onPropose, onCancel }: {
  meetup: MeetupDetails; path: string; api: ApiRequest; action: MeetupAction;
  refresh: () => void;
  onPropose: (choice: ScheduleChoice, settings: ScheduleSettings) => void; onCancel?: () => void;
}) {
  const currentStart = meetup.confirmedStart ?? meetup.proposedStart;
  const [date, setDate] = useState(meetup.startDate);
  const [duration, setDuration] = useState(String(meetup.durationMinutes));
  const [scope, setScope] = useState<SeriesScope>('one');
  const [choice, setChoice] = useState<ScheduleChoice>();
  const choiceTrigger = useRef<HTMLElement | null>(null);
  const settings = {
    startDate: date, endDate: date === meetup.startDate ? meetup.endDate : date,
    durationMinutes: Number(duration), planningTimeZone: meetup.planningTimeZone,
  };
  const heading = useId();
  return <section className="results space-y-4" aria-labelledby={heading} data-release-editing={Boolean(currentStart) || undefined}>
    <div className="section-heading">
      <h2 id={heading}>{meetup.confirmedStart ? 'Reschedule Meetup' : currentStart ? 'Replace the Proposal' : 'Time together, found'}</h2>
      {onCancel && <Button variant="quiet" disabled={action.pending} onClick={onCancel}>Cancel</Button>}
    </div>
    {meetup.confirmedStart && <p className="hint">Proposing another time reopens the meetup for replies.</p>}
    <MeetupTimeZone zone={meetup.planningTimeZone} />
    {meetup.series && <ScopeFields scope={scope} disabled={action.pending}
      setScope={value => { setScope(value); setChoice(undefined); action.clear(); }} />}
    {currentStart && <div className="grid gap-3 sm:grid-cols-2">
      <ScheduleFields date={date} duration={duration} disabled={action.pending || Boolean(choice)}
        onDate={setDate} onDuration={setDuration} />
    </div>}
    <div className={choice ? 'hidden' : 'contents'}>
      <TimeChooser api={api} path={`${path}/time-options`} settings={settings} action={action}
        proposalVersion={meetup.proposalVersion} currentStart={scope === 'future' ? undefined : currentStart}
        currentDuration={meetup.durationMinutes} availabilityOptional={Boolean(meetup.seriesId)} seriesFrequency={scope === 'future' ? meetup.seriesFrequency ?? 'weekly' : undefined}
        onPropose={selection => {
          if (!meetup.series) return onPropose(selection, settings);
          choiceTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          setChoice(selection);
        }} />
    </div>
    {choice && <SeriesRescheduleReview key={meetup.series?.revision} api={api} path={path} meetup={meetup} scope={scope}
      choice={choice} settings={settings} action={action} onPropose={onPropose} refresh={refresh}
      onBack={() => {
        setChoice(undefined);
        action.clear();
        requestAnimationFrame(() => choiceTrigger.current?.focus());
      }} />}
  </section>;
}

function SeriesRescheduleReview({ api, path, meetup, scope, choice, settings, action, onPropose, refresh, onBack }: {
  api: ApiRequest; path: string; meetup: MeetupDetails; scope: SeriesScope; choice: ScheduleChoice;
  settings: ScheduleSettings; action: MeetupAction; refresh: () => void; onBack: () => void;
  onPropose: (choice: ScheduleChoice, settings: ScheduleSettings) => void;
}) {
  const [dst, setDst] = useState(false);
  const future = scope === 'future';
  const frequency = meetup.seriesFrequency ?? 'weekly';
  const preview = useTimeOptions<SeriesPreview>(`${path}/series-preview`, api, {
    operation: 'reschedule', ...settings, ...choice, ...seriesFields(meetup, scope),
  });
  return <SeriesReview title="Review Date and Reply Changes">
    {preview.data && <SeriesDates data={preview.data} zone={meetup.planningTimeZone} frequency={meetup.seriesFrequency} future={future} />}
    {preview.error && <SeriesPreviewError preview={preview} refreshMeetup={refresh} />}
    {future && <>
      <p className="hint">Later dates follow this {frequency} rule even if your saved availability changes.</p>
      <SeriesAcknowledgments frequency={frequency}
        dst={dst} setDst={setDst} disabled={action.pending || preview.refreshing} />
    </>}
    <div className="flex flex-wrap gap-2">
      <Button variant="quiet" disabled={action.pending} onClick={onBack}>Choose another time</Button>
      <Button disabled={action.pending || preview.refreshing || Boolean(preview.error) || !preview.data || (future && !dst)} pending={action.pending || preview.refreshing} onClick={() => onPropose({
          ...choice, scope, acknowledgeDst: dst,
        }, settings)}>{future ? `Propose new ${frequency} times` : 'Propose new time'}</Button>
    </div>
  </SeriesReview>;
}

type TimeChooserProps = {
  api: ApiRequest; path: string; settings: ScheduleSettings; action: MeetupAction;
  onPropose: (choice: ScheduleChoice) => void; currentStart?: string | null; currentDuration?: number;
  proposalVersion?: number; seriesFrequency?: SeriesFrequency; availabilityOptional?: boolean;
};

const timeTabs = ['Suggested times', 'Choose a time'] as const;

function TimeChooser({ api, path, settings, action, onPropose, currentStart, currentDuration, proposalVersion, seriesFrequency, availabilityOptional = Boolean(seriesFrequency) }: TimeChooserProps) {
  const [tab, selectTab] = useState(0);
  const [pendingChoice, setPendingChoice] = useState<ScheduleChoice>();
  const group = useRef<HTMLDivElement>(null);
  const id = useId();
  const { startDate, endDate, durationMinutes } = settings;
  const hasSettings = Boolean(startDate && endDate && Number.isInteger(durationMinutes) && durationMinutes >= 1 && durationMinutes <= 1440);
  const body = { ...settings, proposalVersion };
  function propose(choice: ScheduleChoice) {
    setPendingChoice(choice);
    onPropose(choice);
  }
  return <>
    <div className="subnav" role="tablist" aria-label="Meetup time" ref={group}>
      {timeTabs.map((label, index) => <button key={label} type="button" role="tab" id={`${id}-tab-${index}`}
        aria-selected={index === tab} aria-controls={`${id}-panel-${index}`} tabIndex={index === tab ? 0 : -1}
        onClick={() => selectTab(index)} onKeyDown={event => {
          const positions = { ArrowLeft: 1 - index, ArrowRight: 1 - index, Home: 0, End: 1 };
          const next = positions[event.key as keyof typeof positions];
          if (typeof next !== 'number') return;
          event.preventDefault();
          selectTab(next);
          group.current?.querySelectorAll('button')[next]?.focus();
        }}>{label}</button>)}
    </div>
    <div role="tabpanel" id={`${id}-panel-0`} aria-labelledby={`${id}-tab-0`} hidden={tab !== 0} tabIndex={0}>
      {tab === 0 && (hasSettings ? <>
        <section aria-label="Selected dates">
          <SuggestedTimes path={path} api={api} body={body} action={action} currentStart={currentStart}
            pendingStart={pendingChoice?.nearby ? undefined : pendingChoice?.start} onPropose={start => propose({ start })} />
        </section>
        <NearbySuggestions path={path} api={api} body={body} action={action}
          proposedStart={durationMinutes === currentDuration ? currentStart : undefined}
          pendingStart={pendingChoice?.nearby ? pendingChoice.start : undefined} onPropose={start => propose({ start, nearby: true })} />
      </> : <p className="hint">Enter a meetup date and duration to see suggested times.</p>)}
    </div>
    <div role="tabpanel" id={`${id}-panel-1`} aria-labelledby={`${id}-tab-1`} hidden={tab !== 1} tabIndex={0}>
      {tab === 1 && <ExactTime path={path} api={api} body={body} action={action}
        currentStart={currentStart} currentDuration={currentDuration} onPropose={propose}
        hasSettings={hasSettings} seriesFrequency={seriesFrequency} availabilityOptional={availabilityOptional} pendingStart={pendingChoice?.nearby ? undefined : pendingChoice?.start} />}
    </div>
  </>;
}

function useTimeOptions<T>(path: string, api: ApiRequest, body: object | null) {
  const query = JSON.stringify([path, body]);
  const [request, setRequest] = useState({ query, version: 0 });
  if (request.query !== query) setRequest({ query, version: request.version + 1 });
  const fetchOptions = useCallback((key: string, options: Parameters<ApiRequest>[1]) => {
    const [path, body] = JSON.parse(key) as [string, object, number];
    return api<T>(path, { ...options, method: 'POST', body });
  }, [api]);
  const result = useResource<T>(body ? JSON.stringify([path, body, request.version]) : null, fetchOptions);
  const previous = useRef<{ path: string; data: T }>();
  if (!body || previous.current?.path !== path) previous.current = undefined;
  if (result.data && !result.refreshing) previous.current = { path, data: result.data };
  return { ...result, data: result.data ?? (result.refreshing ? previous.current?.data ?? null : null) };
}

type SuggestionActions = { action: MeetupAction; onPropose: (start: string) => void; pendingStart?: string; refreshing?: boolean };
type OptionsBody = ScheduleSettings & { proposalVersion?: number };

function SuggestedTimes({ path, api, body, action, currentStart, onPropose, pendingStart }: SuggestionActions & {
  path: string; api: ApiRequest; body: OptionsBody; currentStart?: string | null;
}) {
  const { data, error, refresh, refreshing } = useTimeOptions<TimeSuggestions>(path, api, body);
  if (error) return <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>;
  if (!data) return <Loading />;
  return <>
    <p className="response relative pr-6" aria-busy={refreshing || undefined}><span className="dot" aria-hidden="true" />
      {refreshing && <Spinner className="absolute inset-y-0 right-0 my-auto" />}
      {data.responded} of {data.total} have free time in this date range</p>
    {data.suggestions.length
      ? <Suggestions suggestions={data.suggestions} total={data.total} planningTimeZone={body.planningTimeZone} action={action} onPropose={onPropose} pendingStart={pendingStart} refreshing={refreshing} />
      : <p className="note">{currentStart ? 'No other times on the selected dates fit your saved availability.'
        : 'Add enough free time for the full meetup on these dates to see suggestions.'}</p>}
  </>;
}

function ExactTime({ path, api, body, hasSettings, currentStart, currentDuration, action, onPropose, pendingStart, seriesFrequency, availabilityOptional }: Pick<TimeChooserProps, 'onPropose' | 'action' | 'seriesFrequency' | 'availabilityOptional'> & {
  path: string; api: ApiRequest; body: OptionsBody; hasSettings: boolean; currentStart?: string | null; currentDuration?: number; pendingStart?: string;
}) {
  const { startDate, endDate, durationMinutes, planningTimeZone } = body;
  const [date, setDate] = useState(startDate);
  const [time, setTime] = useState('');
  const [occurrence, setOccurrence] = useState('');
  const chosenDate = date >= startDate && date <= endDate ? date : startDate;
  const instants = hasSettings && time ? zonedInstants(chosenDate, time, planningTimeZone) : [];
  const start = !seriesFrequency && instants.length > 1 ? instants.find(instant => instant === occurrence) : instants[0];
  const unchanged = start && start === currentStart && durationMinutes === currentDuration;
  const preview = start && !unchanged ? { ...body, start } : null;
  return <div className="grid gap-3" data-release-editing={Boolean(time) || undefined}>
    {startDate !== endDate && <Field label="Start date" type="date" min={startDate} max={endDate}
      value={chosenDate} disabled={action.pending} onChange={event => setDate(event.target.value)} />}
    <Field label="Start time" type="time" value={time} onChange={event => setTime(event.target.value)} disabled={action.pending} />
    {instants.length > 1 && seriesFrequency && <p className="hint">This time occurs twice when the clocks change. {frequencyLabel(seriesFrequency)} meetups use the earlier time.</p>}
    {instants.length > 1 && !seriesFrequency && <Field as="select" label="Time occurrence" value={start ?? ''} disabled={action.pending}
      onChange={event => setOccurrence(event.target.value)} hint="This time occurs twice when the clocks change.">
      <option value="">Choose an occurrence</option>
      {instants.map((instant, index) => <option value={instant} key={instant}>
        {index === 0 ? 'First' : 'Second'} · {new Intl.DateTimeFormat('en-US', {
          timeZone: planningTimeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
        }).format(new Date(instant))}
      </option>)}
    </Field>}
    {hasSettings && time && !instants.length && <p className="note" role="status">Choose a time that exists on this date.</p>}
    {unchanged && <p className="hint" role="status">This time is already scheduled.</p>}
    {!hasSettings && <p className="hint">Enter a meetup date and duration to check the time.</p>}
    <ExactPreview path={path} api={api} preview={preview} duration={durationMinutes} proposing={Boolean(preview && action.pending && pendingStart === preview.start)}
      action={action} onPropose={onPropose} availabilityOptional={availabilityOptional} />
  </div>;
}

function ExactPreview({ path, api, preview, duration, action, onPropose, proposing, availabilityOptional }: Pick<TimeChooserProps, 'onPropose' | 'action' | 'availabilityOptional'> & {
  path: string; api: ApiRequest; preview: (OptionsBody & { start: string }) | null; duration: number; proposing: boolean;
}) {
  const { data, error, refresh, refreshing } = useTimeOptions<TimePreview>(path, api, preview);
  const previewKey = preview ? JSON.stringify(preview) : undefined;
  const [acknowledgement, setAcknowledgement] = useState({ key: previewKey, checked: false });
  if (acknowledgement.key !== previewKey) setAcknowledgement({ key: previewKey, checked: false });
  const acknowledged = acknowledgement.key === previewKey && acknowledgement.checked;
  const ready = preview && !refreshing && !error && data && (availabilityOptional || data.organizerFits || acknowledged);
  const shownPreview = useRef(preview);
  if (data && !refreshing) shownPreview.current = preview;
  const shown = shownPreview.current;
  const end = shown && new Date(Date.parse(shown.start) + shown.durationMinutes * 60_000).toISOString();
  return <>
    {preview && !error && !data && refreshing && <Loading />}
    {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
    {data && !error && <div className="panel" role="status">
      {shown && end && <p className="hint mb-2">{meetupDate(shown.start, shown.planningTimeZone)} · {
        meetupHours(shown.start, end, shown.planningTimeZone)
      }</p>}
      <p className="font-semibold">{data.count} of {data.total} available for the full {durationLabel(shown?.durationMinutes ?? duration)}</p>
      <p className="hint mt-1">{data.organizerFits ? 'Fits your saved availability.'
        : 'Your saved availability doesn’t cover the full meetup.'}</p>
      {data.impact && <ScheduleChanges impact={data.impact} />}
    </div>}
    {data && !error && !availabilityOptional && !data.organizerFits && <label className="flex items-start gap-2">
      <input type="checkbox" className="mt-1" checked={acknowledged} disabled={action.pending || refreshing}
        onChange={event => setAcknowledgement({ key: previewKey, checked: event.target.checked })} />
      <span>I’m available for this meetup. Keep my saved free time as is.</span>
    </label>}
    <Button className="w-full" disabled={!ready || action.pending} pending={Boolean(data && !error && refreshing) || proposing} onClick={() => {
      if (ready) onPropose({ start: preview.start, ...(!availabilityOptional && !data.organizerFits && { acknowledgeAvailability: true }) });
    }}>Propose this time</Button>
  </>;
}

function ScheduleChanges({ impact }: { impact: ScheduleImpact }) {
  const change = impact.gained - impact.lost;
  const count = Math.abs(change);
  const ChangeArrow = change < 0 ? ArrowDown : ArrowUp;
  return <div className="col-span-full mt-2 border-t border-border pt-3 text-xs">
    <p className={`flex items-center gap-2 text-sm font-semibold ${
      change < 0 ? 'text-primary' : change > 0 ? 'text-success' : 'text-foreground'
    }`}>
      {change === 0 ? 'No change in availability' : <>
        <ChangeArrow size={16} aria-hidden="true" className="shrink-0" />
        {count} {change < 0 ? 'fewer' : 'more'} {count === 1 ? 'person' : 'people'} available
      </>}
    </p>
    <p className="mb-3 mt-1 text-muted">{impact.gained} newly available · {impact.lost} no longer available</p>
    <dl className="grid grid-cols-2 divide-x divide-border">
      <div className="schedule-impact-metric">
        <dt>Yes replies kept</dt>
        <dd className={impact.retainedYes > 0 ? 'text-success' : 'text-muted'}>{impact.retainedYes}</dd>
      </div>
      <div className="schedule-impact-metric">
        <dt>Yes replies need reconfirmation</dt>
        <dd className={impact.replyAgainYes > 0 ? 'text-primary' : 'text-muted'}>{impact.replyAgainYes}</dd>
      </div>
    </dl>
    <p className="mt-2.5 text-muted"><strong className="font-semibold text-foreground">
      {impact.replyAgain} {impact.replyAgain === 1 ? 'person' : 'people'}
    </strong> will need to reply in total</p>
  </div>;
}

function NearbySuggestions({ path, api, body, action, onPropose, proposedStart, pendingStart }: SuggestionActions & {
  path: string; api: ApiRequest; body: OptionsBody; proposedStart?: string | null;
}) {
  const { data, error, refresh, refreshing } = useTimeOptions<{ suggestions: MeetupSuggestion[]; total: number }>(path, api, { ...body, nearby: true });
  const shownProposedStart = useRef(proposedStart);
  if (!refreshing) shownProposedStart.current = proposedStart;
  const suggestions = data?.suggestions.filter(suggestion => suggestion.start !== shownProposedStart.current) ?? [];
  const heading = useId();
  return <section className="results mt-5" aria-labelledby={heading} aria-busy={refreshing || undefined}>
    <div className="section-heading relative pr-6"><h2 id={heading}>Nearby Dates</h2>
      {data && !error && refreshing && <Spinner className="absolute inset-y-0 right-0 my-auto" />}
      <span className="hint">Up to 3 days before or after</span></div>
    {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
    {!data && !error && <Loading />}
    {data && !error && (suggestions.length
      ? <Suggestions suggestions={suggestions} total={data.total} planningTimeZone={body.planningTimeZone} action={action} onPropose={onPropose} pendingStart={pendingStart} refreshing={refreshing} />
      : <p className="note" role="status">{shownProposedStart.current ? 'No other nearby times fit your saved availability for the full meetup.'
        : 'No nearby times fit your saved availability for the full meetup.'}</p>)}
  </section>;
}

function Suggestions({ suggestions, total, planningTimeZone, action, onPropose, pendingStart, refreshing }: SuggestionActions & { suggestions: MeetupSuggestion[]; total: number; planningTimeZone: string }) {
  return <div className="grid gap-2.5">{suggestions.map((suggestion, index) =>
    <Suggestion key={suggestion.start} suggestion={suggestion} first={index === 0}
      total={total} planningTimeZone={planningTimeZone} action={action} onPropose={onPropose} pendingStart={pendingStart} refreshing={refreshing} />)}</div>;
}

function Suggestion({ suggestion, total, first, planningTimeZone, onPropose, action, pendingStart, refreshing }: SuggestionActions & { suggestion: MeetupSuggestion; total: number; first: boolean; planningTimeZone: string }) {
  return <article className={`panel suggestion ${first ? 'best-suggestion' : ''}`}>
    {first && <p className="eyebrow col-span-full mb-0">Best overlap</p>}
    <div><h3>{meetupDate(suggestion.start)}</h3>
      <p className="hint mt-1">{meetupHours(suggestion.start, suggestion.end, undefined, { planningTimeZone })}</p></div>
    <div className="text-right"><strong className="block text-lg leading-none">{suggestion.count}/{total}</strong>
      <span className="hint mt-1 block">free then</span></div>
    {suggestion.impact && <ScheduleChanges impact={suggestion.impact} />}
    <div className="suggestion-actions">
      <p className="hint">Includes your availability</p>
      <Button variant="quiet" className="w-full" disabled={action.pending || refreshing}
        pending={action.pending && pendingStart === suggestion.start} onClick={() => { if (!refreshing) onPropose(suggestion.start); }}>Propose this time</Button>
    </div>
  </article>;
}

function ConfirmedMeetup({ path, meetup, start, api, replyResource, isOrganizer, shareTools, seriesLink }: {
  path: string; meetup: MeetupSummary; start: string; api: ApiRequest; replyResource?: MeetupResource;
  isOrganizer: boolean; shareTools: MeetupShareTools; seriesLink: ReactNode;
}) {
  const end = meetupEnd(start, meetup.durationMinutes);
  const url = urls.share(path);
  const virtual = meetup.meetupType === 'virtual';
  const calendar = { title: meetup.title, start, end, url,
    meetingSpot: virtual ? 'Virtual' : [meetup.meetingSpot, meetup.meetingAddress].filter(Boolean).join(', ') };
  const calendarNote = meetup.seriesId && <p className="hint mt-2">
    This adds one meetup. Update or remove it manually in your calendar if the meetup changes.
  </p>;
  return (
    <section className={`panel detail-panel ${isOrganizer ? 'best-suggestion' : 'attendee-meetup'}`}
      aria-labelledby={isOrganizer ? undefined : 'confirmed-time-title'}>
      <p className="eyebrow">Confirmed time</p>
      <MeetupTime start={start} end={end} id={isOrganizer ? undefined : 'confirmed-time-title'} planningTimeZone={meetup.planningTimeZone} />
      {seriesLink}
      {meetup.meetingSpot && <p className="mt-3 break-words">{meetup.meetingSpot}</p>}
      {meetup.meetingAddress && <p className="mt-1 break-words">
        <a className="underline" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(meetup.meetingAddress)}`}
          target="_blank" rel="noopener noreferrer">{meetup.meetingAddress}</a>
      </p>}
      {virtual && <JoinVideoCall api={api} path={path} start={Date.parse(start)} durationMinutes={meetup.durationMinutes} />}
      {replyResource && <DetailRsvp meetup={meetup} resource={replyResource} />}
      <MeetupTools {...shareTools} calendar={calendar} calendarNote={calendarNote} />
    </section>
  );
}
