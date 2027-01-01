import { useDialogViewport } from './dialog-viewport';
import { useHookstate, type State } from '@hookstate/core';
import { ArrowDown, ArrowRight, ArrowUp, CalendarDays, ChevronRight, Clock, Copy, Ellipsis, Lightbulb, MessageCircle, Pencil, Plus, Trash2, X, Zap } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type MutableRefObject, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Link, Navigate, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import {
  meetupDescriptionMaxLength, meetupWelcomeNoteMaxLength, type MeetupType, type WelcomePerson, type WelcomeState,
} from '../../server/src/meetup-limits.ts';
import { activityIdeasPath, meetupHistoryPath, MeetupSections, useActivityIdea } from './activity-ideas';
import { newClientId, requestError, requireJson, useAction, useResource, type ActionStatus, type ApiRequest, type RequestOptions } from './api';
import type { AppContext, Member } from './app-types';
import { CrewProfileDialog } from './crew-profile';
import { BioReminder } from './bio-reminder';
import { SobrietyReminder } from './sobriety-reminder';
import { InstallReminder, useInstallReminder } from './install-reminder';
import type { Availability } from './free-time';
import { AddToCalendar } from './add-to-calendar';
import type { CalendarEvent } from './calendar';
import { useMinWidth, wideWindow } from './media-query';
import { HelpFindTime, MeetupKeep, useFocusRescue, WhenWhere, WhosComing } from './meetup-detail';
import { MeetupFeedback } from './meetup-feedback';
import { meetupDraftKey, meetupLengths, planStep, type MeetupDraftValues, type MeetupForm, type PlanQuestion, type TimePick } from './meetup-plan.ts';
import { MeetupPhotos, type MeetupPhotoCollection } from './meetup-photos';
import { JoinVideoCall, MeetupDateBlock, MeetupStatusChip, MeetupTypeSelector, meetupTypeLabels } from './meetup-format';
import {
  canReplyToMeetup, compareMeetupDates, groupMeetupsByWeek, historyLabels, matchesMeetupFilter, meetupHistoryStatus,
  meetupDay, meetupTime, meetupTimeLine, type HistoryStatus, type MeetupFilter,
} from './meetup-status.ts';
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
const meetupLine = ({ meetupType, durationMinutes, organizerName }: Pick<MeetupSummary, 'meetupType' | 'durationMinutes' | 'organizerName'>) =>
  `${meetupTypeLabels[meetupType]} · ${durationLabel(durationMinutes)} · organized by ${organizerName}`;

type RsvpCounts = { canMakeIt: number; maybe: number; cantMakeIt: number };
export type MeetupSummary = {
  id: number; title: string; startDate: string; endDate: string; durationMinutes: number; planningTimeZone: string;
  organizerId: number; organizerName: string; confirmedStart: string | null; meetingSpot: string | null;
  meetingAddress: string | null;
  meetupType: MeetupType; hasVideoCall: boolean;
  proposedStart: string | null; proposalVersion: number; rsvp: Rsvp | null; proposalFitsSchedule: boolean | null;
  rsvpTally?: RsvpCounts;
  freeTimeCounted?: boolean;
  seriesId?: number;
  seriesFrequency?: SeriesFrequency;
  seriesOrdinal?: number;
  seriesAdjusted?: boolean;
};
export type ProjectedMeetup = Omit<MeetupSummary, 'id' | 'seriesId' | 'seriesOrdinal' | 'proposedStart' | 'rsvp'> & {
  id: null; seriesId: number; seriesOrdinal: number; proposedStart: string; rsvp: null; description?: string | null;
};

type ScheduleImpact = { gained: number; lost: number; retainedYes: number; replyAgainYes: number; replyAgain: number };
type TimePreview = { total: number; count: number; organizerFits: boolean; impact: ScheduleImpact | null };
type MeetupSuggestion = { start: string; end: string; count: number; impact?: ScheduleImpact | null };
type TimeSuggestions = { total: number; responded: number; hasFreeTime: boolean; suggestions: MeetupSuggestion[] };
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
  const wide = useMinWidth(wideWindow);

  return (
    <MeetupList wide={wide} reminders={<>
      {(reminder || (!error && hasFreeTime === false)) && <div className={`meetup-reminders${wide ? '' : ' mt-5'}`}>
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
    </>} />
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
      <Link to="/free-time" ref={setupLink} className="text-link col-span-full inline-block w-fit">Set Up Free Time</Link>
    </section>
  );
}

type ScheduledMeetup = Pick<MeetupSummary, 'confirmedStart' | 'proposedStart' | 'durationMinutes'>;

export function useMeetupNow(meetups: ScheduledMeetup | ScheduledMeetup[] | null) {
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

function MeetupList({ wide, reminders }: { wide: boolean; reminders: ReactNode }) {
  const { api, member, chat } = useOutletContext<AppContext>();
  const { unreadCount } = chat;
  const { state } = useLocation();
  const [params] = useSearchParams();
  const seriesId = params.get('series') ?? undefined;
  const seriesHistory = Boolean(seriesId) && params.get('history') === '1';
  const dateOrdinal = seriesId ? params.get('date') : null;
  const [sharing, setSharing] = useState<ProjectedMeetup | null>(null);
  const [focusedDate, setFocusedDate] = useState<number | null>(null);
  // Rows replied to under a filter stay where they are until the filter changes.
  const [{ filter, kept }, setView] = useState<{ filter: MeetupFilter; kept: number[] }>({ filter: 'all', kept: [] });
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
  // Projected dates start too. The list is memoized so the timer is not restarted by every render.
  const scheduled = useMemo(() => resource.data && [...resource.data.meetups, ...resource.data.projections], [resource.data]);
  const now = useMeetupNow(scheduled);
  const quickInviteHistory = useQuickInviteHistory(api, chat, !seriesId);
  const quickInvites = useActiveQuickInvites(api, chat, !seriesId, quickInviteHistory.refresh);
  const empty = data?.length === 0 && !projections.length && !error;

  const { history, past } = pastMeetups(data ?? [], now);
  const upcoming = (data ?? []).filter(meetup => !history.has(meetup.id));
  const chronological = [...upcoming].sort((a, b) => meetupTime(a) - meetupTime(b));
  const ongoing = chronological.filter(meetup => meetup.seriesId && meetupTime(meetup) <= now);
  const pinned = chronological.filter(meetup => meetup.id === focusedDate || kept.includes(meetup.id));
  // Retaining a date must not move its row when a link or reply gains focus.
  const representatives = oneDatePerSeries([...pinned, ...ongoing, ...chronological])
    .sort((a, b) => compareMeetupDates(a, b));
  const shown = representatives.filter(meetup => matchesMeetupFilter(meetup, filter, now) || kept.includes(meetup.id));
  const weeks = groupMeetupsByWeek(shown, now);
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
  function keepRow(id: number) {
    setView(view => view.filter === 'all' || view.kept.includes(id) ? view : { ...view, kept: [...view.kept, id] });
  }

  // On a wide screen these sit in a column of their own, followed by the reminders.
  const CrewChatHeading = wide ? 'h2' : 'h3';
  const aside = <>
    <AnyoneFreeRow wide={wide} />
    {!seriesId && Boolean(unreadCount) && !empty && <section className={`panel ${wide ? 'meetup-side-chat' : 'mb-5 flex flex-wrap items-center justify-between gap-2'}`} aria-labelledby="meetup-attention">
      <CrewChatHeading className="text-base font-bold tracking-tight" id="meetup-attention">Crew Chat</CrewChatHeading>
      <Link to="/chat" className="text-link">{unreadCount} unread message{unreadCount === 1 ? '' : 's'}</Link>
    </section>}
  </>;

  if (selectedMeetup && !sharing) return <Navigate replace to={`/meetups/${selectedMeetup.id}`} />;
  return (
    <>
      {sharing && <ShareToChatDialog attachment={async () => ({
        meetupId: await materializeDate(api, sharing),
      })} onClose={() => setSharing(null)} />}
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3 min-[1024px]:mb-[18px] [&>.intro]:min-w-0 [&>.intro]:flex-1 [&>.intro]:basis-40 [&>.intro]:pb-0">
        <Intro title="Meetups"
          summary="Plan something ahead, or see who’s free today." />
        <section className="flex pt-5 min-[1024px]:pt-[25px]" aria-label="Meetup actions">
          <Link to="/meetups/new" className="button primary min-[1024px]:rounded-[10px] min-[1024px]:px-[15px]">
            <Plus size={16} aria-hidden="true" />Plan a Meetup
          </Link>
        </section>
      </div>
      <MeetupSections />
      <div className="meetup-columns">
        <div className="min-w-0">
          {!seriesId && <QuickInviteList invites={quickInvites} />}
          <section aria-labelledby="planned-meetups-title">
            <h2 className="mb-3 min-[1024px]:sr-only" id="planned-meetups-title">Planned Meetups</h2>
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
            {!seriesId && upcoming.length > 0 && <div className="meetup-filters" role="group" aria-label="Filter meetups">
              {meetupFilters.map(([value, label]) => <Button key={value} variant="quiet" aria-pressed={filter === value}
                onClick={() => { if (filter !== value) setView({ filter: value, kept: [] }); }}>
                {label}
                {value !== 'all' && <span className="meetup-filter-count">
                  {representatives.filter(meetup => matchesMeetupFilter(meetup, value, now)).length}
                </span>}
              </Button>)}
            </div>}
            {!seriesId && upcoming.length > 0 && shown.length === 0 && <p className="hint mb-5">{noMatches[filter]}</p>}
            {!seriesId && ([['This Week', weeks.thisWeek], ['Later', weeks.later]] as const).map(([title, meetups]) =>
              <MeetupGroup key={title} title={title} meetups={meetups} {...groupProps} onRetainDate={setFocusedDate}
                reply={filter === 'replyNeeded'} onReply={keepRow} />)}
            {selectedDate && <ProjectedDateDetail meetup={selectedDate} resource={resource}
              share={() => setSharing(selectedDate)} />}
            {dateOrdinal !== null && data && !error && !selectedDate && !selectedMeetup && <p className="panel mb-5">This date is unavailable.</p>}
            {seriesId && !seriesHistory && dateOrdinal === null && <MeetupGroup key={seriesId} title="Upcoming Dates"
              meetups={chronological} projections={projections} {...groupProps} collapse reply
              onMaterialized={(meetupId, answer) => { advanceFocus.current = { meetupId, answer }; }} />}
            {!wide && aside}
            {quickInviteHistory.error && <RequestError onRetry={quickInviteHistory.refresh} pending={quickInviteHistory.refreshing}>
              {quickInviteHistory.error}
            </RequestError>}
            {dateOrdinal === null && <MeetupGroup key={`past-${seriesId}`} title={seriesId ? 'Past Dates' : 'Meetup History'}
              meetups={seriesId ? past : oneDatePerSeries(past)} paging={seriesId ? 'batches' : 'preview'}
              {...groupProps} reply={Boolean(seriesId)} proposedId={undefined} history={history} completedInvites={quickInviteHistory.data ?? []} />}
          </section>
        </div>
        {/* One wrapper at every width, so turning a tablet does not close a reminder's open dialog. */}
        <div className={wide ? 'meetup-side' : undefined}>{wide && aside}{reminders}</div>
      </div>
    </>
  );
}

export function MeetupHistory() {
  const { api, member, chat } = useOutletContext<AppContext>();
  const meetups = useResource<MeetupSummary[]>('/meetups', api);
  useMeetupEvents(meetups.refresh, member.id);
  const invites = useQuickInviteHistory(api, chat, true);
  // An invite that reaches its time while the page is open belongs here.
  const active = useActiveQuickInvites(api, chat, true, invites.refresh);
  // Without the active invites nothing times that, so their failure shows too.
  const inviteError = invites.error || active.error;
  const now = useMeetupNow(meetups.data);
  const replies = useHookstate<Record<number, ActionStatus | undefined>>({});
  const replyFocus: ReplyFocus = useRef(null);
  // Waits for both lists so rows don't jump. Later refetches keep the rows, and how many are shown, in place.
  const settled = Boolean((meetups.data || meetups.error) && (invites.data || invites.error));
  const [loaded, setLoaded] = useState(false);
  if (settled && !loaded) setLoaded(true);
  const { history, past } = pastMeetups(meetups.data ?? [], now);
  const empty = meetups.data && invites.data && !meetups.error && !inviteError && !past.length && !invites.data.length;

  return <>
    <Intro title="Meetups" summary="Look back at what the crew has done." />
    <MeetupSections current="history" />
    <div className="meetup-columns">
      <div className="min-w-0">
        {meetups.error && <RequestError onRetry={meetups.refresh} pending={meetups.refreshing}>{meetups.error}</RequestError>}
        {inviteError && <RequestError pending={invites.refreshing || active.refreshing}
          onRetry={() => { active.refresh(); invites.refresh(); }}>{inviteError}</RequestError>}
        {!loaded && !settled && <Loading />}
        {empty && <p className="hint">No past meetups yet.</p>}
        {(loaded || settled) && <MeetupGroup title="Meetup History" heading="h2" paging="batches" meetups={oneDatePerSeries(past)}
          history={history} completedInvites={invites.data ?? []} resource={meetups} memberId={member.id} now={now}
          replies={replies} replyFocus={replyFocus} grouped
          // Invite rows stay hidden while refetched; the heading and the revealed count stay.
          keep={invites.invalidated} busy={invites.invalidated && !invites.error} />}
      </div>
    </div>
  </>;
}

function pastMeetups(meetups: MeetupSummary[], now: number) {
  const history = new Map<number, HistoryStatus>();
  for (const meetup of meetups) {
    const status = meetupHistoryStatus(meetup, now);
    if (status) history.set(meetup.id, status);
  }
  const past = meetups.filter(meetup => history.has(meetup.id)).sort((a, b) => meetupTime(b) - meetupTime(a));
  return { history, past };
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

const historyBatch = 20;
const meetupFilters = [['all', 'All'], ['replyNeeded', 'Reply Needed'], ['going', 'Going']] as const;
const noMatches: Record<MeetupFilter, string> = {
  all: '', replyNeeded: 'No meetups need your reply.', going: 'You haven’t said Yes or Maybe to an upcoming meetup.',
};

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
        <li><Link to="/profile#about">
          Add your display name in Profile <ArrowRight size={16} aria-hidden="true" />
        </Link></li>
      </ul>
    </section>
  );
}

function AnyoneFreeRow({ wide }: { wide: boolean }) {
  const title = useId();
  const description = useId();
  if (wide) return <Link to="/meetups/anyone-free/new" className="panel meetup-side-invite" aria-labelledby={title} aria-describedby={description}>
    <strong className="meetup-side-title" id={title}>Anyone Free?</strong>
    <span className="meetup-side-text" id={description}>Ask the crew who’s around today.</span>
    <span className="button"><Zap size={16} aria-hidden="true" />Send a Quick Invite</span>
  </Link>;
  return <Link to="/meetups/anyone-free/new" className="meetup-anyone-free" aria-labelledby={title} aria-describedby={description}>
    <span className="meetup-anyone-free-icon"><Zap size={18} aria-hidden="true" /></span>
    <span className="min-w-0 flex-1 break-words">
      <strong className="block" id={title}>Anyone Free?</strong>
      <span className="hint block" id={description}>Ask the crew who’s around today.</span>
    </span>
    <ChevronRight size={17} className="shrink-0 text-muted" aria-hidden="true" />
  </Link>;
}

function MeetupGroup({ title, meetups, resource, memberId, proposedId, history, completedInvites = [], replies, replyFocus, now, grouped, onRetainDate, collapse = false, projections = [], onMaterialized, reply = false, onReply, paging, heading: Heading = 'h3', keep = false, busy = false }: {
  title: string; meetups: MeetupSummary[]; resource: MeetupResource; memberId: number; now: number;
  proposedId?: number; history?: Map<number, HistoryStatus>; completedInvites?: ArchivedInvitation[];
  replies: State<Record<number, ActionStatus | undefined>>; replyFocus: ReplyFocus;
  grouped: boolean; onRetainDate?: (id: number | null) => void; collapse?: boolean;
  projections?: ProjectedMeetup[]; onMaterialized?: (meetupId: number, answer: Rsvp) => void;
  reply?: boolean; onReply?: (meetupId: number) => void;
  // A preview links to the rest of history; batches reveal it in place.
  paging?: 'preview' | 'batches'; heading?: 'h2' | 'h3';
  // Stays on the page with no rows, and shows that more are on the way.
  keep?: boolean; busy?: boolean;
}) {
  const id = useId();
  const list = useId();
  const [expanded, setExpanded] = useState(false);
  const [revealed, setRevealed] = useState(historyBatch);
  if (!keep && !meetups.length && !projections.length && !completedInvites.length) return null;
  // Upcoming meetups arrive in date order. History and series dates are sorted here.
  const rows = meetups.map(meetup => ({
    time: history ? meetupTime(meetup) : collapse ? -meetupTime(meetup) : 0,
    row: <MeetupRow key={meetup.id} meetup={meetup} memberId={memberId} now={now}
      highlight={meetup.id === proposedId} historyStatus={history?.get(meetup.id)} grouped={grouped} onRetainDate={onRetainDate}
      reply={reply ? { resource, inlineReply: { state: replies.nested(meetup.id), focus: replyFocus }, onReply } : undefined} />,
  }));
  for (const meetup of projections) {
    rows.push({ time: -Date.parse(meetup.proposedStart),
      row: <ProjectedDateRow key={`projected-${meetup.seriesOrdinal}`} meetup={meetup} resource={resource}
        memberId={memberId} now={now} onMaterialized={onMaterialized} />,
    });
  }
  for (const invite of completedInvites) {
    rows.push({ time: invite.startsAt, row: <CompletedInvitationRow key={'quick-invite-' + invite.id} invite={invite} /> });
  }
  const canExpand = collapse && rows.length > 3;
  const ordered = rows.sort((a, b) => b.time - a.time);
  const limit = paging === 'batches' ? revealed : paging === 'preview' || (canExpand && !expanded) ? 3 : ordered.length;
  const visible = ordered.slice(0, limit);
  function showMore() {
    flushSync(() => setRevealed(revealed + historyBatch));
    // The button may be gone, so focus moves to the first new row.
    document.getElementById(list)?.children[revealed]?.querySelector('a')?.focus();
  }
  return (
    <section className="mb-6 min-[1024px]:mb-5" aria-labelledby={id}>
      <Heading className="mb-3 flex items-center gap-2 text-base font-bold tracking-tight min-[1024px]:mb-2 min-[1024px]:leading-5" id={id}>
        {title}{busy && <Spinner />}
      </Heading>
      {visible.length > 0 && <ul id={list} className="meetup-list">
        {visible.map(({ row }) => row)}
      </ul>}
      {canExpand && <Button className="mt-3" variant="quiet" aria-expanded={expanded} aria-controls={list} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show fewer dates' : 'Show more dates'}
      </Button>}
      {paging === 'preview' && rows.length > limit && <Link to={meetupHistoryPath} className="text-link mt-3 inline-block">View all history</Link>}
      {paging === 'batches' && rows.length > limit && <Button className="mt-3" variant="quiet" aria-controls={list} onClick={showMore}>
        Show more
      </Button>}
    </section>
  );
}

function CompletedInvitationRow({ invite }: { invite: ArchivedInvitation }) {
  return <li className="meetup-row">
    <Link className="meetup-link" to={quickInvitePath + '/' + invite.id}>
      <MeetupDateBlock day={zonedInput(invite.startsAt).date} />
      <span className="meetup-row-text">
        <strong className="block font-semibold">{invite.title}</strong>
        <span className="hint mt-1 block">
          Quick invite · <InvitationTime startsAt={invite.startsAt} /> · {meetupTypeLabels[invite.meetupType]}
        </span>
      </span>
      <span className="meetup-chip wait">{historyLabels.completed}</span>
    </Link>
  </li>;
}

export function MeetupRow({ meetup, memberId, now, highlight = false, historyStatus, grouped = true, onRetainDate, reply }: {
  meetup: MeetupSummary; memberId: number; now: number; highlight?: boolean; historyStatus?: HistoryStatus;
  grouped?: boolean; onRetainDate?: (id: number | null) => void;
  // Given where the list offers Yes, Maybe, and No beside the row.
  reply?: { resource: MeetupResource; inlineReply: InlineReply; onReply?: (meetupId: number) => void };
}) {
  const { api } = useOutletContext<AppContext>();
  const retain = grouped && meetup.seriesId && onRetainDate;
  const series = grouped ? meetup.seriesId : undefined;
  const showFit = meetup.seriesId || meetup.organizerId !== memberId;
  const path = `/meetups/${meetup.id}`;
  return <li id={`meetup-row-${meetup.id}`} className={`meetup-row${highlight ? ' best-suggestion' : ''}`}
    onFocus={retain ? () => retain(meetup.id) : undefined}
    onBlur={retain ? event => {
      if (!event.currentTarget.contains(event.relatedTarget)) retain(null);
    } : undefined}>
    <Link to={series && historyStatus ? seriesPath(series, true) : path} className="meetup-link"
      aria-description={series && historyStatus ? 'View past dates in this series' : undefined}>
      <MeetupDateBlock day={meetupDay(meetup)} />
      <span className="meetup-row-text">
        <strong className="block font-semibold">{meetup.title}</strong>
        <span className="hint mt-1 block">{meetupTimeLine(meetup, { now })}</span>
        {meetup.seriesAdjusted && <span className="hint mt-1 block">Time adjusted for a clock change.</span>}
      </span>
      <MeetupStatusChip meetup={meetup} now={now} viewerId={memberId} />
    </Link>
    {meetup.hasVideoCall && meetup.confirmedStart && <JoinVideoCall key={meetup.confirmedStart} compact api={api} path={path}
      start={Date.parse(meetup.confirmedStart)} durationMinutes={meetup.durationMinutes} label={`Join call for ${meetup.title}`} />}
    {reply && canReplyToMeetup(meetup, now) && <div className="meetup-row-reply">
      {showFit && <ScheduleFit fits={meetup.proposalFitsSchedule} />}
      <RsvpControls meetup={meetup} resource={reply.resource} viewerId={memberId} inlineReply={reply.inlineReply}
        onReply={() => reply.onReply?.(meetup.id)} />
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

export function ProjectedDateRow({ meetup, resource, memberId, now, onMaterialized, replies = true }: {
  meetup: ProjectedMeetup; resource: MeetupResource; memberId: number; now: number;
  onMaterialized?: (meetupId: number, answer: Rsvp) => void; replies?: boolean;
}) {
  return <li className="meetup-row">
    <Link className="meetup-link" to={`${seriesPath(meetup.seriesId)}&date=${meetup.seriesOrdinal}`}>
      <MeetupDateBlock day={meetupDay(meetup)} />
      <span className="meetup-row-text">
        <strong className="block font-semibold">{meetup.title}</strong>
        <span className="hint mt-1 block">{meetupTimeLine(meetup, { now })}</span>
        {meetup.seriesAdjusted && <span className="hint mt-1 block">Time adjusted for a clock change.</span>}
      </span>
      <MeetupStatusChip meetup={meetup} now={now} viewerId={memberId} />
    </Link>
    {replies && canReplyToMeetup(meetup, now) && <div className="meetup-row-reply">
      <ScheduleFit fits={meetup.proposalFitsSchedule} />
      <RsvpControls meetup={meetup} resource={resource} viewerId={memberId} compact onMaterialized={onMaterialized} />
    </div>}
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

  return <section className="grid gap-3 mb-5" aria-labelledby={heading}>
    <div>
      <h3 id={heading} className="break-words text-base font-bold tracking-tight">{meetup.title}</h3>
      <p className="subtitle break-words">{meetupLine(meetup)}</p>
      {meetup.description && <p className="mt-2 whitespace-pre-wrap break-words">{meetup.description}</p>}
      {meetup.seriesAdjusted && <p className="hint mt-2">Time adjusted for a clock change.</p>}
    </div>
    <div className="panel detail-panel attendee-meetup">
      <WhenWhere heading="h4" meetup={meetup} viewerId={member.id} />
      <ScheduleFit fits={meetup.proposalFitsSchedule} />
      <DetailRsvp heading="h4" meetup={meetup} resource={{ ...resource, refreshing: pending }} />
      <div className="meetup-keep mt-3">
        {(member.id === meetup.organizerId || member.isAdmin) && <Button variant="quiet" onClick={manageDate}
          disabled={pending} pending={manage.pending}>Manage this date</Button>}
        <Button variant="quiet" onClick={share} disabled={pending}>Share to Chat</Button>
      </div>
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
  const { api, member, showSaveSuccess, meetupDrafts } = useOutletContext<AppContext>();
  const [planningTimeZone] = useState(member.homeTimeZone);
  const [initial] = useState<MeetupDraftValues>(() => {
    const durationMinutes = source?.durationMinutes ?? 60;
    return {
      form: {
        title: idea?.title ?? source?.title ?? '', description: idea?.description ?? source?.description ?? '', welcomeNote: '',
        meetingSpot: source?.meetingSpot ?? '', meetingAddress: source?.meetingAddress ?? '', meetupType: source?.meetupType ?? 'inPerson',
        date: source || idea ? '' : zonedInput(Date.now(), planningTimeZone).date, durationMinutes: String(durationMinutes),
      },
      otherLength: !meetupLengths.some(([minutes]) => minutes === durationMinutes),
      repeat: 'none', ends: 'never', endDate: '', more: false,
    };
  });
  const storeKey = meetupDraftKey(member.id, { duplicate: source?.id, idea: idea?.id });
  const [values, setValues] = useState(() => meetupDrafts.get(storeKey) ?? initial);
  const { form, repeat, ends, endDate, pick, more, otherLength } = values;
  const update = useCallback((patch: Partial<MeetupDraftValues>) => setValues(previous => ({ ...previous, ...patch })), []);
  const change = (patch: Partial<MeetupForm>) => setValues(previous => ({ ...previous, form: { ...previous.form, ...patch } }));
  const onPick = useCallback((pick?: TimePick) => update({ pick }), [update]);
  const edited = JSON.stringify({ ...values, more: false }) !== JSON.stringify(initial);
  const proposed = useRef(false);
  useEffect(() => {
    if (proposed.current) return;
    if (edited) meetupDrafts.set(storeKey, values);
    else meetupDrafts.delete(storeKey);
  }, [meetupDrafts, storeKey, values, edited]);
  const action = useAction();
  const navigate = useNavigate();
  const formElement = useRef<HTMLFormElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const detailsId = useId();
  const choiceTrigger = useRef<HTMLElement | null>(null);
  const creationKeys = useRef(new Map<string, string>());
  const frequency = repeat === 'none' ? undefined : repeat;
  const [choice, setChoice] = useState<ScheduleChoice>();
  // The title and start the server says are already taken.
  const [collision, setCollision] = useState<string>();
  const [duplicate, setDuplicate] = useState(false);
  const [dst, setDst] = useState(false);
  const settings = {
    startDate: form.date, endDate: form.date,
    durationMinutes: Number(form.durationMinutes), planningTimeZone,
  };
  const recurrence = { frequency, endDate: ends === 'date' ? endDate : null };
  const virtual = form.meetupType === 'virtual';
  const draft = {
    title: form.title.trim(), description: form.description.trim() || null, meetupType: form.meetupType,
    welcomeNote: form.welcomeNote.trim() || null,
    meetingSpot: virtual ? null : form.meetingSpot.trim() || null,
    meetingAddress: virtual ? null : form.meetingAddress.trim() || null,
    ...settings,
  };
  const preview = useTimeOptions<SeriesPreview>('/meetups/series-preview', api,
    frequency && choice ? { ...draft, ...choice, recurrence } : null);
  const collisionKey = (start: string) => JSON.stringify([draft.title, start]);
  const collided = Boolean(choice && collision === collisionKey(choice.start));
  const disabled = action.pending || Boolean(choice);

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
        proposed.current = true;
        meetupDrafts.delete(storeKey);
        if (idea) {
          showSaveSuccess('Meetup created from idea.');
          navigate(`/meetups/${id}`, { replace: true });
        } else {
          if (seriesId) showSaveSuccess(`${frequencyLabel(frequency)} meetups proposed.`);
          navigate(seriesId ? seriesPath(seriesId) : '/meetups', { replace: true, state: { proposedId: id, recurring: Boolean(seriesId) } });
        }
      } catch (error) {
        if (requestError(error).code === 'meetup-duplicate') {
          setCollision(collisionKey(selection.start));
          setDuplicate(false);
          if (frequency) preview.refresh();
          else setChoice(selection);
        }
        idea?.refresh();
        throw error;
      }
    });
  }

  // Opens More Details for a field it hides, then shows the browser's message on the first invalid field.
  function reportInvalid() {
    const invalid = formElement.current?.querySelector<HTMLInputElement>('input:invalid, textarea:invalid, select:invalid');
    if (!invalid) return false;
    if (details.current?.contains(invalid)) flushSync(() => update({ more: true }));
    invalid.reportValidity();
    return true;
  }

  function submit(selection: ScheduleChoice) {
    if (idea?.disabled || reportInvalid()) return;
    choiceTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    action.clear();
    if (frequency || source || collision === collisionKey(selection.start)) setChoice(selection);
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
          : undefined} />
      {idea && <p className="panel mb-4">From an activity idea · {idea.interestCount} interested.
        Members reply to your proposed time separately.</p>}
      {children}
      <form ref={formElement} data-plan onSubmit={event => event.preventDefault()}
        data-release-editing={Boolean(frequency) || action.pending || edited || undefined}>
        <fieldset className="flex min-w-0 flex-col gap-4" disabled={idea?.disabled}>
          <Field label="What are we doing?" name="title" required maxLength={120} disabled={disabled} value={form.title}
            onChange={event => change({ title: event.target.value })} />
          <WhenFields date={form.date} duration={form.durationMinutes} other={otherLength} disabled={disabled}
            onDate={date => change({ date })} onDuration={(durationMinutes, otherLength) =>
              setValues(previous => ({ ...previous, otherLength, form: { ...previous.form, durationMinutes } }))} />
          <TimeChooser api={api} path="/meetups/time-options" settings={settings} action={action} onSubmit={submit}
            pick={pick} onPick={onPick} seriesFrequency={frequency} disabled={idea?.disabled} reviewing={Boolean(choice)} showFeedback
            review={start => frequency ? 'dates' : source || collision === collisionKey(start) ? 'meetup' : undefined}>
            <div className="grid min-w-0 gap-2">
              <MeetupTypeSelector label="Where?" disabled={disabled} value={form.meetupType} onChange={meetupType => change({ meetupType })} />
              {virtual ? <p className="hint">A private video link is created when you confirm a time.</p>
                : <LocationFields spot={form.meetingSpot} address={form.meetingAddress} disabled={disabled}
                  spotPlaceholder="Add a place, or decide later"
                  onSpot={meetingSpot => change({ meetingSpot })} onAddress={meetingAddress => change({ meetingAddress })} />}
            </div>
            <div className="min-w-0">
              <button type="button" className="plan-more" aria-expanded={more} aria-controls={detailsId}
                onClick={() => update({ more: !more })}>
                <span className="min-w-0">
                  <span className="block font-semibold">More Details</span>
                  <span className="hint block">{idea ? 'Description and welcome note' : 'Description, welcome note, repeat'}</span>
                </span>
                <ChevronRight size={18} aria-hidden="true" className={`shrink-0 ${more ? 'rotate-90' : ''}`} />
              </button>
              <div id={detailsId} ref={details} hidden={!more}>
                <div className="grid min-w-0 gap-4 pt-4">
                  <DescriptionField value={form.description} disabled={disabled} onChange={description => change({ description })} />
                  <WelcomeNoteField value={form.welcomeNote} disabled={disabled} onChange={welcomeNote => change({ welcomeNote })} />
                  {!idea && <div className={`grid gap-3${frequency ? ' sm:grid-cols-2' : ''}`}>
                    <Field as="select" label="Repeat" value={repeat} disabled={disabled}
                      onChange={event => update({ repeat: event.target.value as typeof repeat })}>
                      <option value="none">Does not repeat</option>
                      <option value="weekly">Weekly</option>
                      <option value="daily">Daily</option>
                    </Field>
                    {frequency && <Field as="select" label="Ends" value={ends} disabled={disabled}
                      onChange={event => update({ ends: event.target.value === 'date' ? 'date' : 'never' })}>
                      <option value="never">Never</option>
                      <option value="date">On date</option>
                    </Field>}
                    {frequency && ends === 'date' && <Field label="Series end date" type="date" required min={form.date} value={endDate}
                      disabled={disabled} onChange={event => update({ endDate: event.target.value })} />}
                  </div>}
                  {frequency && <p className="hint">Browse dates eight weeks ahead. Reply and confirm separately for each date. The crew gets one invitation.</p>}
                </div>
              </div>
            </div>
          </TimeChooser>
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
            <Feedback action={action} />
          </SeriesReview>}
          {!frequency && choice && <SeriesReview title={collided ? 'Review Duplicate Meetup' : 'Review Meetup'}>
            <p className="break-words font-semibold">{draft.title}</p>
            <p>{meetupDateTime(choice.start, { planningTimeZone })} · {durationLabel(settings.durationMinutes)}</p>
            <p className="hint break-words">{virtual ? meetupTypeLabels.virtual
              : [draft.meetingSpot, draft.meetingAddress].filter(Boolean).join(', ') || 'No place yet'}</p>
            {collided && <DuplicateAcknowledgment checked={duplicate} setChecked={setDuplicate} disabled={action.pending} />}
            <div className="flex flex-wrap gap-2">
              <Button variant="quiet" disabled={action.pending} onClick={resetChoice}>Choose another time</Button>
              <Button disabled={action.pending || (collided && !duplicate)} pending={action.pending}
                onClick={() => create(choice, collided)}>Propose this time</Button>
            </div>
            <Feedback action={action} />
          </SeriesReview>}
        </fieldset>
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
    <DescriptionField value={form.description.get()} disabled={disabled} onChange={value => form.description.set(value)} />
    {future || form.meetupType.get() === 'inPerson'
      ? <LocationFields spot={form.meetingSpot.get()} address={form.meetingAddress.get()} disabled={disabled}
        addressHint={future ? 'Location details apply to in-person dates.' : undefined}
        onSpot={value => form.meetingSpot.set(value)} onAddress={value => form.meetingAddress.set(value)} />
      : <p className="hint">A private video link is created when you confirm a time.</p>}
    <WelcomeNoteField value={form.welcomeNote.get()} disabled={disabled} onChange={value => form.welcomeNote.set(value)} />
    {!scheduled && <>
      <Field label="Date" name="date" type="date" required disabled={disabled} value={form.date.get()}
        onChange={event => form.date.set(event.target.value)} />
      <Field label="Duration (minutes)" name="durationMinutes" type="number" required min={1} max={1440} step={1}
        disabled={disabled} value={form.durationMinutes.get()} onChange={event => form.durationMinutes.set(event.target.value)} />
    </>}
  </>;
}

function DescriptionField({ value, disabled, onChange }: { value: string; disabled?: boolean; onChange: (value: string) => void }) {
  return <Field as="textarea" label="Description" name="description" optional rows={4} maxLength={meetupDescriptionMaxLength}
    className="resize-y" disabled={disabled} value={value} onChange={event => onChange(event.target.value)} />;
}

function LocationFields({ spot, address, disabled, spotPlaceholder, addressHint, onSpot, onAddress }: {
  spot: string; address: string; disabled?: boolean; spotPlaceholder?: string; addressHint?: string;
  onSpot: (value: string) => void; onAddress: (value: string) => void;
}) {
  return <>
    <Field label="Location name" name="meetingSpot" optional maxLength={200} disabled={disabled} value={spot}
      placeholder={spotPlaceholder} onChange={event => onSpot(event.target.value)} />
    <Field label="Location address" name="meetingAddress" optional maxLength={200} disabled={disabled} value={address}
      hint={addressHint} onChange={event => onAddress(event.target.value)} />
  </>;
}

function WelcomeNoteField({ value, disabled, onChange }: { value: string; disabled?: boolean; onChange: (value: string) => void }) {
  return <Field as="textarea" label={welcomeNoteLabel} name="welcomeNote" optional rows={4} maxLength={meetupWelcomeNoteMaxLength}
    hint="Visible to everyone who can open this meetup, including before they RSVP. Keep personal details out of this note."
    className="resize-y" disabled={disabled} value={value} onChange={event => onChange(event.target.value)} />;
}

// The day and length questions of the planning form.
function WhenFields({ date, duration, other, disabled, onDate, onDuration }: {
  date: string; duration: string; other: boolean; disabled?: boolean;
  onDate: (date: string) => void; onDuration: (duration: string, other: boolean) => void;
}) {
  const name = useId();
  const lengths = [...meetupLengths.map(([minutes, label]) => [String(minutes), label] as const), ['other', 'Other'] as const];
  return <>
    <div data-question="day" className="min-w-0">
      <Field label="What day?" name="date" type="date" required disabled={disabled} value={date}
        onChange={event => onDate(event.target.value)} />
    </div>
    <div data-question="length" className="grid min-w-0 gap-2">
      <fieldset disabled={disabled} className="min-w-0">
        <legend className="mb-1.5 text-xs font-semibold">How long?</legend>
        <div className="flex flex-wrap gap-2">
          {lengths.map(([value, label]) => <label key={value} className="plan-length">
            <input className="peer sr-only" type="radio" name={name} value={value}
              checked={other ? value === 'other' : value === duration}
              onChange={() => onDuration(value === 'other' ? duration : value, value === 'other')} />
            <span className="button w-full">{label}</span>
          </label>)}
        </div>
      </fieldset>
      {other && <Field label="Duration (minutes)" name="durationMinutes" type="number" required min={1} max={1440} step={1}
        disabled={disabled} value={duration} onChange={event => onDuration(event.target.value, true)} />}
    </div>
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
  const menuButton = useRef<HTMLButtonElement>(null);
  useFocusRescue();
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

  const openSharing = () => {
    crew.refresh();
    setSharing(true);
  };
  const seriesLink = meetup?.seriesId && <Link className="button quiet mt-3 w-fit"
    to={seriesPath(meetup.seriesId, Boolean(historyStatus))}>
    <CalendarDays size={16} aria-hidden="true" className="shrink-0" />View series dates
  </Link>;
  const scheduledStart = confirmed ?? meetup?.proposedStart ?? null;
  const virtual = meetup?.meetupType === 'virtual';
  const calendar = meetup && confirmed ? {
    title: meetup.title, start: confirmed, end: meetupEnd(confirmed, meetup.durationMinutes), url: urls.share(path),
    meetingSpot: virtual ? 'Virtual' : [meetup.meetingSpot, meetup.meetingAddress].filter(Boolean).join(', '),
  } : undefined;
  const calendarNote = meetup?.seriesId ? <p className="hint mt-2">
    This adds one meetup. Update or remove it manually in your calendar if the meetup changes.
  </p> : undefined;
  // Calendar and Share are buttons for the organizer and anyone who may come. Otherwise they wait in the menu.
  const keeps = isOrganizer || meetup?.rsvp === 'yes' || meetup?.rsvp === 'maybe';
  const choosingTime = isOrganizer && !seriesStarted && (confirmed
    ? !completed && choosingReplacement.get() : !meetup?.proposedStart || choosingReplacement.get());
  const canReplaceProposal = !seriesStarted && !choosingTime;
  const canConfirmProposal = !historyStatus;
  const helpFindTime = Boolean(meetup && !scheduledStart && !isOrganizer && !historyStatus);
  const scheduleKey = meetup && JSON.stringify([meetup.proposalVersion, meetup.startDate, meetup.endDate, meetup.durationMinutes, meetup.meetupType]);

  return <>
    <div className="meetup-toolbar">
      <Link to="/meetups" className="back-link" ref={photoFocusFallback}>← Meetups</Link>
      {meetup && <MeetupActions api={api} meetup={meetup} resource={resource} isOrganizer={isOrganizer} completed={completed}
        menuButton={menuButton} calendar={keeps ? undefined : calendar} calendarNote={calendarNote}
        onShare={keeps ? undefined : openSharing} />}
    </div>
    {error && <RequestError onRetry={refresh}>{error}</RequestError>}
    {!meetup && !error && <Loading />}
    {meetup && <>
      <Intro title={meetup.title} summary={meetupLine(meetup)}>
        {meetup.description && <p className="mt-2 whitespace-pre-wrap break-words">{meetup.description}</p>}
        {meetup.seriesAdjusted && <p className="hint mt-2">Time adjusted for a clock change in {meetup.planningTimeZone}.</p>}
      </Intro>
      {sharing && <ShareToChatDialog attachment={{ meetupId: meetup.id }} onClose={() => {
        setSharing(false);
        (shareButton.current ?? menuButton.current)?.focus({ preventScroll: true });
      }} />}
      <section className="panel detail-panel attendee-meetup" aria-label="When and Where">
        <WhenWhere meetup={meetup} viewerId={member.id} history={historyStatus}
          join={virtual && confirmed && <JoinVideoCall api={api} path={path} start={Date.parse(confirmed)}
            durationMinutes={meetup.durationMinutes} onlyWhenOpen />} />
        {seriesLink && <div>{seriesLink}</div>}
        {!isOrganizer && !confirmed && meetup.proposedStart && <ScheduleFit fits={meetup.proposalFitsSchedule} />}
        {replyResource && <DetailRsvp meetup={meetup} resource={replyResource} />}
        {keeps && <MeetupKeep calendar={calendar} calendarNote={calendarNote} shareButton={shareButton} onShare={openSharing} />}
        {isOrganizer && !confirmed && meetup.proposedStart && meetup.rsvpTally && (canConfirmProposal || canReplaceProposal) && <OrganizerProposal
          key={JSON.stringify([meetup.startDate, meetup.endDate, meetup.durationMinutes, meetup.meetupType])}
          meetup={meetup} action={update} confirming={update.pending && confirming}
          waitingForReplies={Boolean(replyResource && meetup.rsvpTally.awaitingReply)}
          onChoose={canReplaceProposal ? () => choosingReplacement.set(true) : undefined}
          onConfirm={canConfirmProposal ? confirmTime : undefined} />}
      </section>
      {isOrganizer && confirmed && !completed && !seriesStarted && !choosingReplacement.get() && <div className="mt-4">
        <Button variant="quiet" data-replace-time onClick={() => choosingReplacement.set(true)}>Reschedule meetup</Button>
      </div>}
      {choosingTime && <div className="mt-4">
        <OrganizerTimeChooser key={scheduleKey} meetup={meetup} path={path} api={api} action={update} refresh={refresh}
          onPropose={proposeTime} onCancel={scheduledStart ? () => choosingReplacement.set(false) : undefined} />
      </div>}
      {isOrganizer && <Feedback action={update} />}
      {helpFindTime && <HelpFindTime organizerName={meetup.organizerName} startDate={meetup.startDate} endDate={meetup.endDate}
        counted={Boolean(meetup.freeTimeCounted)} />}
      {!confirmed && !helpFindTime && <div className="mt-3 flex">
        <Link to="/free-time" className="button meetup-action"><Clock size={14} aria-hidden="true" className="shrink-0" />Free Time</Link>
      </div>}
      {attendees && scheduledStart && <WhosComing attendees={attendees} onProfile={openProfile}
        notReplied={confirmed ? undefined : meetup.rsvpTally?.awaitingReply} />}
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

function MeetupActions({ api, meetup, resource: { path, refresh, refreshing, error }, isOrganizer, completed, menuButton, calendar, calendarNote, onShare }: {
  api: ApiRequest; meetup: MeetupDetails; resource: MeetupResource & { path: string }; isOrganizer: boolean; completed: boolean;
  menuButton: RefObject<HTMLButtonElement>; calendar?: CalendarEvent; calendarNote?: ReactNode; onShare?: () => void;
}) {
  const { showSaveSuccess } = useOutletContext<AppContext>();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const items = useId();
  const calendarLabel = useId();
  const navigate = useNavigate();
  const deletion = useAction();
  const copyLink = useAction();
  const disabled = refreshing || Boolean(error);
  const focusMenu = () => menuButton.current?.focus({ preventScroll: true });
  // The menu opens again without an earlier Copy Link error.
  function dismiss() {
    setOpen(false);
    if (copyLink.error) copyLink.clear();
  }
  function close() {
    dismiss();
    focusMenu();
  }

  return <div ref={menu} className="meetup-menu" onKeyDown={event => {
    if (event.key === 'Escape' && open) close();
  }} onBlur={event => {
    // A press on the backdrop focuses the page around the menu first. Its click then closes the menu.
    const next = event.relatedTarget;
    if (next && !menu.current?.contains(next) && !next.contains(menu.current)) dismiss();
  }}>
    <Button ref={menuButton} variant="quiet icon" aria-label="More actions" aria-expanded={open} aria-controls={items}
      onClick={() => open ? close() : setOpen(true)}><Ellipsis size={18} aria-hidden="true" /></Button>
    {open && <div className="meetup-menu-backdrop" aria-hidden="true" onClick={close} />}
    <div id={items} className="meetup-menu-items" hidden={!open} onClick={event => {
      const item = (event.target as Element).closest('a, button');
      // Copying keeps the menu open until it has worked, to show its progress or what went wrong.
      if (item && !item.hasAttribute('data-keep-open') && menu.current?.contains(item)) close();
    }}>
      <Button variant="quiet" data-keep-open disabled={copyLink.pending} pending={copyLink.pending}
        onClick={() => copyLink.run(async () => {
          try {
            await navigator.clipboard.writeText(urls.share(path));
          } catch {
            throw new Error('Could not copy the link. Copy the URL from your browser’s address bar.');
          }
          close();
          showSaveSuccess('Meetup link copied.');
        })}><Copy size={16} aria-hidden="true" />Copy Link</Button>
      <Feedback action={copyLink} className="px-3 empty:hidden" />
      {onShare && <Button variant="quiet" aria-haspopup="dialog" onClick={onShare}>
        <MessageCircle size={16} aria-hidden="true" />Share to Chat
      </Button>}
      {calendar && <div role="group" aria-labelledby={calendarLabel}>
        <p id={calendarLabel} className="meetup-tools-label px-3 pt-2">Calendar</p>
        <AddToCalendar {...calendar} />
        {calendarNote}
      </div>}
      {meetup.canManage && <>
        {!completed && <Link to={`/meetups/new?duplicate=${meetup.id}`} className="button quiet">
          <Copy size={16} aria-hidden="true" />Duplicate Meetup
        </Link>}
        <Button variant="quiet" aria-haspopup="dialog" aria-disabled={disabled || deletion.pending} onClick={() => {
          if (!disabled && !deletion.pending) setEditing(true);
        }}><Pencil size={16} aria-hidden="true" />Edit Meetup</Button>
        {meetup.series ? <Button variant="quiet text-error" aria-haspopup="dialog" disabled={disabled} onClick={() => setCanceling(true)}>
          <Trash2 size={16} aria-hidden="true" />Delete Meetup
        </Button> : <ConfirmModeration title="Delete meetup" variant="quiet text-error" recordReason={!isOrganizer} returnFocus={menuButton}
          description={`Permanently delete “${meetup.title}”, its RSVPs, and all its shared photos? Reported photos remain in report evidence for 90 days after submission.`}
          action={deletion} disabled={disabled}
          onConfirm={reason => deletion.run(async () => {
            await api(path, { method: 'DELETE', body: reason ? { reason } : undefined });
            navigate('/meetups', { replace: true });
          })}>
          <Trash2 size={16} aria-hidden="true" />Delete Meetup
        </ConfirmModeration>}
      </>}
    </div>
    {editing && <EditMeetup api={api} meetup={meetup} path={path} refresh={refresh} completed={completed} onClose={() => {
      setEditing(false);
      focusMenu();
    }} />}
    {canceling && <CancelSeriesMeetup api={api} meetup={meetup} path={path} refresh={refresh} isOrganizer={isOrganizer}
      onClose={() => { setCanceling(false); focusMenu(); }} />}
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

function OrganizerProposal({ meetup, action, confirming, waitingForReplies, onChoose, onConfirm }: {
  meetup: MeetupDetails; action: MeetupAction; confirming: boolean; waitingForReplies: boolean; onChoose?: () => void;
  onConfirm?: (location: { meetingSpot?: string | null; meetingAddress?: string | null }) => void;
}) {
  const [spotDraft, setSpotDraft] = useState<string>();
  const [addressDraft, setAddressDraft] = useState<string>();
  const meetingSpot = spotDraft ?? meetup.meetingSpot ?? '';
  const meetingAddress = addressDraft ?? meetup.meetingAddress ?? '';
  const editing = action.pending || meetingSpot !== (meetup.meetingSpot ?? '') || meetingAddress !== (meetup.meetingAddress ?? '');
  return <div className="mt-4 border-t border-border pt-4" data-release-editing={editing || undefined}>
    {waitingForReplies && <p className="hint mb-3">Waiting for the crew to respond. Give everyone a day or two to reply before confirming.</p>}
    <div className="flex flex-wrap gap-2">
      {onChoose && <Button variant="quiet" data-replace-time onClick={onChoose}>Propose another time</Button>}
      {onConfirm && <ConfirmAction title="Confirm this time" variant="primary" action={action} pending={confirming}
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
      </ConfirmAction>}
    </div>
  </div>;
}

function DetailRsvp({ meetup, resource, heading: Heading = 'h3' }: {
  meetup: MeetupSummary | ProjectedMeetup; resource: MeetupResource; heading?: 'h3' | 'h4';
}) {
  const { member } = useOutletContext<AppContext>();
  return <div className="mt-4 border-t border-border pt-4">
    <Heading id="rsvp-question" className="text-base font-bold">Can you make it?</Heading>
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

const replySentences: Record<Rsvp, string> = { yes: 'You’re going.', maybe: 'You might make it.', no: 'You can’t make it.' };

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

export function RsvpControls({ meetup, resource: { refresh, refreshing, error }, viewerId, inlineReply, compact = Boolean(inlineReply), quiet, showLabels, pending, onSaved, tally, onMaterialized, onReply }: {
  meetup: MeetupSummary | ProjectedMeetup; resource: MeetupResource; viewerId: number; inlineReply?: InlineReply; compact?: boolean;
  pending?: State<boolean | undefined>; onSaved?: (answer: Rsvp | null) => void; tally?: RsvpCounts;
  onMaterialized?: (meetupId: number, answer: Rsvp) => void; onReply?: () => void;
  // Leaves the reply line unannounced, where background refreshes must not be read out.
  quiet?: boolean;
  // Draws the labels in a compact reply too.
  showLabels?: boolean;
}) {
  const { api, member, showSaveSuccess } = useOutletContext<AppContext>();
  const action = useAction(inlineReply?.state);
  const [pendingReply, setPendingReply] = useState<Rsvp>();
  const focus = inlineReply?.focus;
  const options = useRef<HTMLDivElement>(null);
  const busy = Boolean(pending?.get()) || action.pending || refreshing;
  const blocked = busy || Boolean(error);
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
    onReply?.();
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
        {compact && showLabels && <span>{label} </span>}
        {counts && <span className="text-xs tabular-nums">{counts[answer]}</span>}
        {!compact && label}
      </Button>)}
    </div>
    {!compact && <p className="hint mt-3" role={quiet ? undefined : 'status'}>
      {meetup.rsvp === null ? 'Awaiting your reply' : `${replySentences[meetup.rsvp]} ${member.showMeetupAttendance === false
        ? 'You appear as “Crew member” in response lists.' : 'The crew can see your reply.'}`}
    </p>}
    <Feedback action={action} className={compact ? `${inlineReply ? 'meetup-inline-feedback col-span-full ' : ''}mt-0 ${action.error ? '' : 'sr-only'}` : ''} />
  </>;
}

function meetupEnd(start: string, durationMinutes: number) {
  return new Date(Date.parse(start) + durationMinutes * 60_000).toISOString();
}

function OrganizerTimeChooser({ meetup, path, api, action, refresh, onPropose, onCancel }: {
  meetup: MeetupDetails; path: string; api: ApiRequest; action: MeetupAction;
  refresh: () => void;
  onPropose: (choice: ScheduleChoice, settings: ScheduleSettings) => void; onCancel?: () => void;
}) {
  const currentStart = meetup.confirmedStart ?? meetup.proposedStart;
  const [date, setDate] = useState(meetup.startDate);
  const [{ duration, otherLength }, setLength] = useState(() => ({
    duration: String(meetup.durationMinutes), otherLength: !meetupLengths.some(([minutes]) => minutes === meetup.durationMinutes),
  }));
  const [pick, setPick] = useState<TimePick>();
  const [scope, setScope] = useState<SeriesScope>('one');
  const [choice, setChoice] = useState<ScheduleChoice>();
  const choiceTrigger = useRef<HTMLElement | null>(null);
  const settings = {
    startDate: date, endDate: date === meetup.startDate ? meetup.endDate : date,
    durationMinutes: Number(duration), planningTimeZone: meetup.planningTimeZone,
  };
  const heading = useId();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Opening the chooser removes the button that was pressed, so focus moves here.
    if (onCancel && document.activeElement === document.body) title.current?.focus();
  }, []);
  function cancel() {
    flushSync(() => onCancel!());
    document.querySelector<HTMLElement>('[data-replace-time]')?.focus();
  }
  return <section className="results space-y-4" aria-labelledby={heading} data-plan data-release-editing={Boolean(currentStart || pick) || undefined}>
    <div className="section-heading">
      <h2 id={heading} ref={title} tabIndex={-1}>{meetup.confirmedStart ? 'Reschedule Meetup' : currentStart ? 'Replace the Proposal' : 'Time together, found'}</h2>
      {onCancel && <Button variant="quiet" disabled={action.pending} onClick={cancel}>Cancel</Button>}
    </div>
    {meetup.confirmedStart && <p className="hint">Proposing another time reopens the meetup for replies.</p>}
    <MeetupTimeZone zone={meetup.planningTimeZone} />
    {meetup.series && <ScopeFields scope={scope} disabled={action.pending}
      setScope={value => { setScope(value); setChoice(undefined); action.clear(); }} />}
    {currentStart && <WhenFields date={date} duration={duration} other={otherLength} disabled={action.pending || Boolean(choice)}
      onDate={setDate} onDuration={(duration, otherLength) => setLength({ duration, otherLength })} />}
    <TimeChooser api={api} path={`${path}/time-options`} settings={settings} action={action} pick={pick} onPick={setPick}
      proposalVersion={meetup.proposalVersion} currentStart={scope === 'future' ? undefined : currentStart}
      currentDuration={meetup.durationMinutes} availabilityOptional={Boolean(meetup.seriesId)}
      seriesFrequency={scope === 'future' ? meetup.seriesFrequency ?? 'weekly' : undefined}
      review={meetup.series ? () => 'dates' : undefined} reviewing={Boolean(choice)}
      onSubmit={selection => {
        if (!meetup.series) return onPropose(selection, settings);
        choiceTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setChoice(selection);
      }} />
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
  pick?: TimePick; onPick: (pick?: TimePick) => void;
  onSubmit: (choice: ScheduleChoice) => void;
  // Which review, if any, stands between this start and proposing it.
  review?: (start: string) => 'dates' | 'meetup' | undefined;
  reviewing?: boolean; disabled?: boolean; showFeedback?: boolean; children?: ReactNode;
  currentStart?: string | null; currentDuration?: number;
  proposalVersion?: number; seriesFrequency?: SeriesFrequency; availabilityOptional?: boolean;
};

// Brings a question into view, clear of the button that stays at the bottom, then focuses it.
function askAt(element: HTMLElement | null | undefined) {
  element?.scrollIntoView({ block: 'center' });
  element?.focus({ preventScroll: true });
}

// The time question, followed by `children` and the one button that says and does what comes next.
function TimeChooser({ api, path, settings, action, pick, onPick, onSubmit, review, reviewing, disabled, showFeedback, children,
  currentStart, currentDuration, proposalVersion, seriesFrequency, availabilityOptional = Boolean(seriesFrequency) }: TimeChooserProps) {
  const { startDate, endDate, durationMinutes, planningTimeZone } = settings;
  const hasDate = Boolean(startDate && endDate);
  const validLength = Number.isInteger(durationMinutes) && durationMinutes >= 1 && durationMinutes <= 1440;
  const hasSettings = hasDate && validLength;
  const body = { ...settings, proposalVersion };
  const options = useTimeOptions<TimeSuggestions>(path, api, hasSettings ? body : null);
  const noFreeTime = options.data?.hasFreeTime === false;
  const nearbyPicked = pick?.kind === 'listed' && Boolean(pick.nearby);
  const [nearbyOpen, setNearbyOpen] = useState(nearbyPicked);
  // A chosen nearby time stays checked against its list while that list is closed.
  const nearby = useTimeOptions<{ suggestions: MeetupSuggestion[]; total: number }>(path, api,
    hasSettings && (nearbyOpen || nearbyPicked) && !noFreeTime ? { ...body, nearby: true } : null);
  const proposedStart = durationMinutes === currentDuration ? currentStart : undefined;
  const shownProposedStart = useRef(proposedStart);
  if (!nearby.refreshing) shownProposedStart.current = proposedStart;
  const nearbySuggestions = nearby.data?.suggestions.filter(suggestion => suggestion.start !== shownProposedStart.current) ?? [];

  const typed: Extract<TimePick, { kind: 'other' }> | undefined = pick?.kind === 'other' ? pick
    : noFreeTime ? { kind: 'other', time: '', occurrence: '' } : undefined;
  const date = typed?.date && typed.date >= startDate && typed.date <= endDate ? typed.date : startDate;
  const instants = typed?.time && hasSettings ? zonedInstants(date, typed.time, planningTimeZone) : [];
  const ambiguous = !seriesFrequency && instants.length > 1;
  const instant = ambiguous ? instants.find(value => value === typed?.occurrence) : instants[0];
  const unchanged = Boolean(instant) && instant === currentStart && durationMinutes === currentDuration;
  const previewBody = instant && !unchanged ? { ...body, start: instant } : null;
  const preview = useTimeOptions<TimePreview>(path, api, previewBody);
  const previewKey = previewBody ? JSON.stringify(previewBody) : undefined;
  const acknowledged = Boolean(previewKey) && typed?.acknowledged === previewKey;
  const needsAcknowledgment = Boolean(preview.data && !availabilityOptional && !preview.data.organizerFits);

  // A listed time belongs to the day and length it was listed for.
  const [cleared, setCleared] = useState(false);
  const listFor = pick?.kind === 'listed' ? (pick.nearby ? nearby : options) : undefined;
  // The list as shown: nearby dates leave out the time the meetup already has.
  const shownList = pick?.kind === 'listed' && pick.nearby ? nearbySuggestions : options.data?.suggestions;
  const gone = pick?.kind === 'listed' && (noFreeTime || Boolean(listFor?.data && !listFor.refreshing && !listFor.error
    && !shownList?.some(suggestion => suggestion.start === pick.start)));
  const shownDay = useRef(startDate);
  useEffect(() => {
    const dayChanged = shownDay.current !== startDate;
    shownDay.current = startDate;
    if (gone || (dayChanged && pick?.kind === 'listed')) {
      onPick(undefined);
      setCleared(true);
    } else if (dayChanged && startDate && pick?.kind === 'other' && pick.time
      && !zonedInstants(startDate, pick.time, planningTimeZone).length) {
      onPick({ ...pick, time: '', occurrence: '' });
      setCleared(true);
    }
  }, [startDate, gone]);
  useEffect(() => {
    // Saying you are available covers one time only.
    if (typed?.acknowledged && typed.acknowledged !== previewKey) onPick({ ...typed, acknowledged: undefined });
  }, [previewKey]);

  const choose = (next: TimePick) => {
    setCleared(false);
    action.clear();
    onPick(next);
  };
  const type = (patch: Partial<Extract<TimePick, { kind: 'other' }>>) => typed && choose({ ...typed, ...patch });

  const listed = pick?.kind === 'listed' && !gone ? pick : undefined;
  const start = listed?.start ?? (typed && !unchanged ? instant ?? (ambiguous ? instants[0] : undefined) : undefined);
  const step = planStep({
    review: start ? review?.(start) : undefined, hasDate, validLength, start,
    checking: listed ? Boolean(listFor?.refreshing) : Boolean(previewBody) && (preview.refreshing || (!preview.data && !preview.error)),
    failed: listed ? Boolean(listFor?.error) : Boolean(preview.error),
    needsOccurrence: !listed && ambiguous && !instant,
    needsAcknowledgment: !listed && needsAcknowledgment && !acknowledged,
  }, chosen => meetupDateTime(chosen, { planningTimeZone }));
  const blocked = action.pending || disabled || step.kind === 'wait';

  const question = useRef<HTMLFieldSetElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  function ask(missing: PlanQuestion) {
    const form = bar.current?.closest('[data-plan]');
    const within = (selector: string) => question.current?.querySelector<HTMLElement>(selector);
    if (missing === 'day') askAt(form?.querySelector<HTMLElement>('[data-question="day"] input'));
    else if (missing === 'length') askAt(form?.querySelector<HTMLElement>('[data-question="length"] input[type="number"]'));
    else if (missing === 'occurrence') askAt(within('select'));
    else if (missing === 'acknowledgment') askAt(within('input[type="checkbox"]'));
    else if (missing === 'retry') {
      // More than one request can have failed. Go to the one behind the chosen time.
      if (listed?.nearby) flushSync(() => setNearbyOpen(true));
      const failed = !listed ? '[data-time-fields]' : `[aria-label="${listed.nearby ? 'Nearby Dates' : 'Selected dates'}"]`;
      askAt(within(`${failed} .text-error + button`));
    }
    else askAt(within(`input[type="${typed ? 'time' : 'radio'}"]:not(:disabled)`) ?? question.current);
  }
  function press() {
    if (blocked) return;
    if (step.kind === 'ask') return ask(step.question);
    if (listed) onSubmit({ start: listed.start, ...(listed.nearby && { nearby: true }) });
    else if (instant) onSubmit({ start: instant,
      ...(!availabilityOptional && !preview.data?.organizerFits && { acknowledgeAvailability: true }) });
  }

  // The save toast sits above the button, whatever height its label wraps to.
  useEffect(() => {
    const element = bar.current!;
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() => root.setProperty('--plan-actions-height', `${element.offsetHeight}px`));
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.removeProperty('--plan-actions-height');
    };
  }, []);

  const radios = useId();
  const option = (suggestion: MeetupSuggestion, total: number, { nearbyDate = false, best = false, stale = false }) => {
    const impact = `${radios}-${suggestion.start}-impact`;
    return <div className="time-option" key={suggestion.start}>
      <label>
        <input type="radio" name={radios} checked={listed?.start === suggestion.start} disabled={action.pending || stale}
          aria-describedby={suggestion.impact ? impact : undefined}
          onChange={() => choose({ kind: 'listed', start: suggestion.start, nearby: nearbyDate })} />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{nearbyDate && `${meetupDate(suggestion.start)} · `}
            {meetupHours(suggestion.start, suggestion.end, undefined, { planningTimeZone })}</span>
          {best && <span className="hint block">Best for the crew</span>}
        </span>
        <span className={`meetup-chip ${best ? 'go' : 'wait'}`}>{suggestion.count} of {total} free</span>
      </label>
      {suggestion.impact && <div id={impact} className="pb-3"><ScheduleChanges impact={suggestion.impact} /></div>}
    </div>;
  };

  const shownPreview = useRef(previewBody);
  if (preview.data && !preview.refreshing) shownPreview.current = previewBody;
  const shown = shownPreview.current;
  const shownEnd = shown && new Date(Date.parse(shown.start) + shown.durationMinutes * 60_000).toISOString();
  const timeFields = typed && <div className="grid grid-cols-1 min-w-0 gap-3" data-time-fields>
    {startDate !== endDate && <Field label="Start date" type="date" min={startDate} max={endDate}
      value={date} disabled={action.pending} onChange={event => type({ date: event.target.value })} />}
    <Field label="Start time" type="time" value={typed.time} disabled={action.pending}
      onChange={event => type({ time: event.target.value })} />
    {instants.length > 1 && seriesFrequency && <p className="hint">This time occurs twice when the clocks change. {frequencyLabel(seriesFrequency)} meetups use the earlier time.</p>}
    {ambiguous && <Field as="select" label="Time occurrence" value={instant ?? ''} disabled={action.pending}
      onChange={event => type({ occurrence: event.target.value })} hint="This time occurs twice when the clocks change.">
      <option value="">Choose an occurrence</option>
      {instants.map((value, index) => <option value={value} key={value}>
        {index === 0 ? 'First' : 'Second'} · {new Intl.DateTimeFormat('en-US', {
          timeZone: planningTimeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
        }).format(new Date(value))}
      </option>)}
    </Field>}
    {hasSettings && typed.time && !instants.length && <p className="note" role="status">Choose a time that exists on this date.</p>}
    {unchanged && <p className="hint" role="status">This time is already scheduled.</p>}
    {previewBody && !preview.error && !preview.data && preview.refreshing && <Loading />}
    {preview.error && <RequestError onRetry={preview.refresh} pending={preview.refreshing}>{preview.error}</RequestError>}
    {preview.data && !preview.error && <div className="panel" role="status">
      {shown && shownEnd && <p className="hint mb-2">{meetupDate(shown.start, shown.planningTimeZone)} · {
        meetupHours(shown.start, shownEnd, shown.planningTimeZone)
      }</p>}
      <p className="font-semibold">{preview.data.count} of {preview.data.total} available for the full {durationLabel(shown?.durationMinutes ?? durationMinutes)}</p>
      {!noFreeTime && <p className="hint mt-1">{preview.data.organizerFits ? 'Fits your saved availability.'
        : 'Your saved availability doesn’t cover the full meetup.'}</p>}
      {preview.data.impact && <ScheduleChanges impact={preview.data.impact} />}
    </div>}
    {needsAcknowledgment && !preview.error && <label className="flex items-start gap-2">
      <input type="checkbox" className="mt-1" checked={acknowledged} disabled={action.pending || preview.refreshing}
        onChange={event => type({ acknowledged: event.target.checked ? previewKey : undefined })} />
      <span>I’m available for this meetup. Keep my saved free time as is.</span>
    </label>}
  </div>;

  return <>
    <fieldset ref={question} className="min-w-0" tabIndex={-1} hidden={reviewing}>
      <legend className="mb-1.5 text-xs font-semibold">What time?</legend>
      <div className="grid grid-cols-1 min-w-0 gap-3">
        <p className="note empty:sr-only" role="status">{cleared && 'The time you picked no longer applies. Pick a time again.'}</p>
        {!hasSettings ? <p className="hint">Choose a day and a length to see times.</p>
          : noFreeTime ? <>
            {timeFields}
            <div className="plan-offer">
              <Clock size={20} aria-hidden="true" className="shrink-0 text-primary" />
              <div className="min-w-0">
                <p className="font-semibold">Want suggestions?</p>
                <p className="hint">Add your free time and we’ll find when most of the crew can come.</p>
                <Link to="/free-time" className="text-link inline-flex min-h-11 items-center">Add My Free Time</Link>
              </div>
            </div>
          </> : <>
            <section aria-label="Selected dates" className="grid min-w-0 gap-2" aria-busy={(options.data && options.refreshing) || undefined}>
              {options.error ? <RequestError onRetry={options.refresh} pending={options.refreshing}>{options.error}</RequestError>
                : !options.data ? <Loading />
                : <>
                  <p className="hint relative pr-6">{options.refreshing && <Spinner className="absolute inset-y-0 right-0 my-auto" />}
                    {options.data.responded} of {options.data.total} have free time in this date range</p>
                  {options.data.suggestions.map((suggestion, index) =>
                    option(suggestion, options.data!.total, { best: index === 0, stale: options.refreshing }))}
                  {!options.data.suggestions.length && <p className="note">{currentStart
                    ? 'No other times on the selected dates fit your saved availability.'
                    : `Your saved free time has no room for ${durationLabel(durationMinutes)} on ${startDate === endDate ? 'this date' : 'these dates'}. See nearby dates or pick another time.`}</p>}
                </>}
            </section>
            {(options.data || options.error || typed) && <>
              <div className="time-option">
                <label>
                  <input type="radio" name={radios} checked={Boolean(typed)} disabled={action.pending}
                    onChange={() => choose({ kind: 'other', time: '', occurrence: '' })} />
                  <span className="min-w-0 flex-1 font-semibold">Pick another time</span>
                </label>
                {timeFields && <div className="pb-3">{timeFields}</div>}
              </div>
              <Button variant="quiet" className="justify-between" aria-expanded={nearbyOpen}
                onClick={() => setNearbyOpen(!nearbyOpen)}>
                See nearby dates<ChevronRight size={16} aria-hidden="true" className={`shrink-0 ${nearbyOpen ? 'rotate-90' : ''}`} />
              </Button>
              {nearbyOpen && <section aria-label="Nearby Dates" className="grid min-w-0 gap-2" aria-busy={nearby.refreshing || undefined}>
                <p className="hint relative pr-6">Up to 3 days before or after
                  {nearby.data && !nearby.error && nearby.refreshing && <Spinner className="absolute inset-y-0 right-0 my-auto" />}</p>
                {nearby.error && <RequestError onRetry={nearby.refresh} pending={nearby.refreshing}>{nearby.error}</RequestError>}
                {!nearby.data && !nearby.error && <Loading />}
                {nearby.data && !nearby.error && (nearbySuggestions.length
                  ? nearbySuggestions.map(suggestion => option(suggestion, nearby.data!.total, { nearbyDate: true, stale: nearby.refreshing }))
                  : <p className="note" role="status">{shownProposedStart.current ? 'No other nearby times fit your saved availability for the full meetup.'
                    : 'No nearby times fit your saved availability for the full meetup.'}</p>)}
              </section>}
            </>}
          </>}
      </div>
    </fieldset>
    {children}
    <div className="plan-actions" ref={bar} hidden={reviewing}>
      {showFeedback && !reviewing && <Feedback action={action} className="empty:sr-only" />}
      <Button className="w-full" aria-disabled={blocked || undefined} pending={action.pending || step.kind === 'wait'}
        onClick={press}>{step.label}</Button>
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
