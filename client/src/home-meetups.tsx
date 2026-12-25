// Home's meetups and the members free to call. The server picks what comes first; this only shows it.
import { CalendarDays, ChevronRight } from 'lucide-react';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import type { HomeDashboard, HomeMeetupRow, HomeReason } from '../../server/src/home-types';
import { useResource, type ApiRequest, type RequestOptions } from './api';
import type { AppContext, CrewMember } from './app-types';
import { CrewRow } from './crew-directory';
import { useRowHold } from './crew-hold';
import { placeCrew, type CrewPlacement } from './crew-list';
import { JoinVideoCall, MeetupStatusChip } from './meetup-format';
import { canReplyToMeetup, compareMeetupDates, meetupDay, meetupStart } from './meetup-status.ts';
import {
  MeetupRow, ProjectedDateRow, RsvpControls, seriesPath, useMeetupEvents, useMeetupNow, type MeetupSummary, type ProjectedMeetup,
} from './meetups';
import { isAndroid, nativeResume } from './native';
import { dateRange, meetupDateTime, zonedInput } from './time.ts';
import { RequestError } from './ui';

type Featured = NonNullable<HomeDashboard['featured']>;

// One meetup is the same before and after a series date gets a meetup of its own.
export const meetupKey = (row: HomeMeetupRow) => row.seriesId ? `series-${row.seriesId}-${row.seriesOrdinal}` : `meetup-${row.id}`;
export const meetupPath = (row: HomeMeetupRow) => row.id === null
  ? `${seriesPath(row.seriesId!)}&date=${row.seriesOrdinal}` : `/meetups/${row.id}`;
export const asSummary = (row: HomeMeetupRow) => row as MeetupSummary;

// Keeps what is on screen while it is in use, so a refresh never puts something else under a finger or
// focus, and keeps focus from falling to the page when what had it moves or goes.
function useHeld<T>(fresh: T | undefined, merge: (shown: T, fresh: T) => T) {
  const { focusContent } = useOutletContext<AppContext>();
  const { ref, element, held, releases } = useRowHold();
  const [shown, setShown] = useState(fresh);
  const focused = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (fresh === undefined) return;
    const active = document.activeElement as HTMLElement | null;
    focused.current = element.current?.contains(active) ? active : null;
    const inUse = held();
    setShown(current => current !== undefined && inUse ? merge(current, fresh) : fresh);
  }, [fresh, releases]);

  useLayoutEffect(() => {
    const last = focused.current;
    focused.current = null;
    if (!last || document.activeElement !== document.body) return;
    if (last.isConnected) last.focus({ preventScroll: true });
    else focusContent();
  }, [shown]);

  return { ref, shown };
}

const keepFeatured = (shown: HomeDashboard, fresh: HomeDashboard): HomeDashboard => {
  if (!shown.featured) return fresh;
  const key = meetupKey(shown.featured.meetup);
  if (fresh.featured && meetupKey(fresh.featured.meetup) === key) return fresh;
  const meetup = fresh.yourMeetups.find(row => meetupKey(row) === key) ?? shown.featured.meetup;
  return { ...fresh, featured: { ...shown.featured, meetup } };
};

// After a reply the card keeps its meetup until the member leaves Home, refreshed from that meetup itself.
export function useHomeCard(data: HomeDashboard | null, api: ApiRequest) {
  const [pinned, setPinned] = useState<Featured | null>(null);
  const target = useRef<HomeMeetupRow | null>(null);
  const load = useCallback(async (_key: string, options: RequestOptions) => {
    const { id, seriesId, seriesOrdinal } = target.current!;
    if (id !== null) return api<HomeMeetupRow>(`/meetups/${id}`, options);
    // A series date with no meetup of its own yet, unless someone has just made one.
    const sameDate = (row: HomeMeetupRow) => row.seriesOrdinal === seriesOrdinal;
    const date = (await api<HomeMeetupRow[]>(`/meetups/series/${seriesId}/dates`, options))?.find(sameDate)
      ?? (await api<HomeMeetupRow[]>(`/meetups?series=${seriesId}`, options))?.find(sameDate);
    if (!date) throw Object.assign(new Error('This meetup is no longer available.'), { status: 404 });
    return date;
  }, [api]);
  const detail = useResource<HomeMeetupRow>(pinned ? `home-card:${meetupKey(pinned.meetup)}` : null, load);
  const { ref, shown } = useHeld(data ?? undefined, keepFeatured);

  return {
    ref,
    featured: pinned ?? shown?.featured ?? null,
    pinned: Boolean(pinned),
    row: pinned ? detail.data ?? pinned.meetup : shown?.featured?.meetup ?? null,
    detail,
    pin(featured: Featured) {
      target.current = featured.meetup;
      setPinned(featured);
    },
    // The reply gave a series date its meetup.
    materialized(id: number, rsvp: HomeMeetupRow['rsvp']) {
      setPinned(current => {
        if (!current) return current;
        target.current = { ...current.meetup, id, rsvp };
        return { ...current, meetup: target.current };
      });
    },
  };
}

type HomeCardState = ReturnType<typeof useHomeCard>;

const reasonLabels: Record<HomeReason, string> = {
  replyNeeded: 'Up Next · Reply Needed', today: 'Up Next · Today', upNext: 'Up Next', findingTime: 'Finding a Time',
};

// A kept card is labelled from how its meetup stands now, not by picking again.
function keptReason(row: HomeMeetupRow, reason: HomeReason, now: number): HomeReason {
  const start = meetupStart(asSummary(row));
  if (!start) return 'findingTime';
  if (row.rsvp === null && canReplyToMeetup(asSummary(row), now)) return 'replyNeeded';
  return reason === 'today' && meetupDay(asSummary(row)) <= zonedInput(now).date ? 'today' : 'upNext';
}

export function HomeCard({ card, next, resource }: {
  card: HomeCardState;
  // The meetup offered once this card has been replied to, or is gone.
  next: HomeMeetupRow | undefined;
  resource: { refresh: () => void; refreshing: boolean; error: string };
}) {
  const { api, member } = useOutletContext<AppContext>();
  const { featured, row, pinned, detail } = card;
  const now = useMeetupNow(useMemo(() => row, [row]));
  const section = useRef<HTMLElement | null>(null);
  const focused = useRef<Element | null>(null);
  const hold = card.ref;
  const setSection = useCallback((node: HTMLElement | null) => {
    section.current = node;
    hold(node);
  }, [hold]);
  // A reply button or Join call can go while it has focus, when the meetup starts or is canceled.
  useLayoutEffect(() => {
    if (focused.current && !focused.current.isConnected && document.activeElement === document.body) {
      focused.current = null;
      section.current?.focus({ preventScroll: true });
    }
  });

  const gone = pinned && detail.errorStatus === 404;
  const reason = featured && row ? pinned ? keptReason(row, featured.reason, now) : featured.reason : 'upNext';
  const start = row && meetupStart(asSummary(row));
  const showReplies = row && canReplyToMeetup(asSummary(row), now) && (pinned || row.rsvp === null);
  const nextLink = pinned && next && <Link to={meetupPath(next)}
    className="text-link relative z-10 mt-3 flex min-h-[44px] items-center justify-between gap-2 [overflow-wrap:anywhere]">
    <span className="min-w-0">Next: {next.title}</span>
    <ChevronRight size={16} className="shrink-0" aria-hidden="true" />
  </Link>;

  return <section ref={setSection} tabIndex={-1}
    onFocus={event => { focused.current = event.target; }}
    // Focus the member moved away is not brought back. A window losing focus leaves it where it was.
    onBlur={event => {
      if (document.activeElement !== event.target && !event.currentTarget.contains(event.relatedTarget)) focused.current = null;
    }}
    className="panel detail-panel relative isolate border-primary/25 bg-gradient-to-br from-primary/[0.06] to-card"
    aria-labelledby="home-next-meetup">
    <h2 id="home-next-meetup" className="flex items-center gap-2 text-xs font-semibold text-primary">
      <CalendarDays size={16} className="shrink-0" aria-hidden="true" />
      {gone ? 'Up Next' : reasonLabels[reason]}
    </h2>
    {gone ? <>
      <p className="mt-2">This meetup is no longer available.</p>
      {nextLink}
    </> : row ? <Fragment key={meetupKey(row)}>
      <div className="mt-3 flex items-center justify-between gap-3">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h3 className="text-lg font-semibold leading-snug tracking-tight">
            <Link to={meetupPath(row)} className="next-meetup-link" aria-label={`View Meetup: ${row.title}`}>{row.title}</Link>
          </h3>
          <p className="mt-1 text-sm">
            {!start ? `${dateRange(row.startDate, row.endDate)} · Time to come` : <>
              {!row.confirmedStart && 'Proposed · '}
              <time dateTime={start}>{meetupDateTime(Date.parse(start), { planningTimeZone: row.planningTimeZone })}</time>
            </>}
            {row.seriesFrequency && ` · Recurs ${row.seriesFrequency === 'daily' ? 'Daily' : 'Weekly'}`}
          </p>
          <p className="hint mt-1">{row.meetupType === 'virtual' ? 'Online'
            : [row.meetingSpot, row.meetingAddress].filter(Boolean).join(' · ') || 'Location to be decided'}</p>
        </div>
        <ChevronRight size={17} className="shrink-0 text-primary" aria-hidden="true" />
      </div>
      {pinned && detail.error && <div className="relative z-10">
        <RequestError onRetry={detail.refresh} pending={detail.refreshing}>{detail.error}</RequestError>
      </div>}
      {showReplies ? <div className="relative z-10 mt-4 [&_.feedback:empty]:sr-only">
        <p id="rsvp-question" className="hint font-semibold">Can you make it?</p>
        <RsvpControls meetup={row as MeetupSummary | ProjectedMeetup} viewerId={member.id} compact={false} quiet
          resource={pinned ? detail : resource} onReply={() => { if (featured && !pinned) card.pin(featured); }}
          onMaterialized={card.materialized} />
      </div> : <p className="mt-3 flex">
        <MeetupStatusChip meetup={asSummary(row)} now={now} viewerId={member.id} />
      </p>}
      {row.hasVideoCall && row.confirmedStart && <JoinVideoCall key={`${row.id}:${row.confirmedStart}`} compact api={api}
        path={`/meetups/${row.id}`} start={Date.parse(row.confirmedStart)} durationMinutes={row.durationMinutes} />}
      {featured && featured.replyNeeded > 0 && <Link to="/meetups"
        className="text-link relative z-10 mt-3 flex min-h-[44px] items-center justify-between gap-2 border-t border-border/60 pt-2">
        <span className="min-w-0">{featured.replyNeeded === 1 ? '1 more needs your reply'
          : `${featured.replyNeeded} more need your reply`}</span>
        <ChevronRight size={16} className="shrink-0" aria-hidden="true" />
      </Link>}
      {nextLink}
    </Fragment> : <p className="hint mt-2">{next ? 'Nothing needs you right now. See Your Meetups for what is coming.'
      : 'No upcoming meetups yet. You can make the next plan.'}</p>}
  </section>;
}

const keepOrder = (shown: HomeMeetupRow[], fresh: HomeMeetupRow[]) => {
  const current = new Map(fresh.map(row => [meetupKey(row), row]));
  return shown.flatMap(row => current.get(meetupKey(row)) ?? []);
};

// The meetups under the card: up to three, without the one on it.
export function otherMeetups(data: HomeDashboard, cardRow: HomeMeetupRow | null) {
  const cardKey = cardRow && meetupKey(cardRow);
  const rows = [...(data.featured ? [data.featured.meetup] : []), ...data.yourMeetups]
    .filter(row => meetupKey(row) !== cardKey);
  return { next: rows[0], rows: [...rows].sort((a, b) => compareMeetupDates(asSummary(a), asSummary(b))).slice(0, 3) };
}

export function YourMeetups({ rows, resource }: {
  rows: HomeMeetupRow[];
  resource: { refresh: () => void; refreshing: boolean; error: string };
}) {
  const { member } = useOutletContext<AppContext>();
  const { ref, shown = [] } = useHeld(rows, keepOrder);
  const now = useMeetupNow(useMemo(() => shown.map(asSummary), [shown]));
  return <section className={shown.length ? 'min-w-0' : 'hidden'} aria-labelledby="home-meetups" ref={ref}>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3">
      <h2 id="home-meetups">Your Meetups</h2>
      <Link to="/meetups" className="text-link flex min-h-[44px] items-center">See All</Link>
    </div>
    <ul className="meetup-list">
      {shown.map(row => row.id === null
        ? <ProjectedDateRow key={meetupKey(row)} meetup={row as unknown as ProjectedMeetup} resource={resource}
          memberId={member.id} now={now} replies={false} />
        : <MeetupRow key={meetupKey(row)} meetup={asSummary(row)} memberId={member.id} now={now} />)}
    </ul>
  </section>;
}

/** Loads Home's data again when something it shows changes: on `events` from Chat, and as its meetups start, end, and come within a day. */
export function useHomeRefresh(refresh: () => void, data: HomeDashboard | null, events: readonly string[], cardRow: HomeMeetupRow | null = null) {
  const { chat, member } = useOutletContext<AppContext>();
  useMeetupEvents(refresh, member.id);
  useEffect(refresh, [chat.historyRevision, refresh]);
  useEffect(() => {
    if (!data) return;
    const now = Date.now();
    // Meetups start, end, and come within a day; the server then picks again.
    const deadlines = [...(data.featured ? [data.featured.meetup] : []), ...data.yourMeetups, ...(cardRow ? [cardRow] : [])]
      .flatMap(meetup => {
        const start = Date.parse(meetup.confirmedStart ?? meetup.proposedStart ?? '');
        return [start - 86_400_000, start, start + meetup.durationMinutes * 60_000];
      }).concat(data.ideasGainingInterest.map(idea => idea.expiresAt));
    const nextDeadline = Math.min(...deadlines.filter(time => time > now));
    if (!Number.isFinite(nextDeadline)) return;
    const timer = window.setTimeout(refresh, Math.min(nextDeadline - now, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [cardRow, data, refresh]);
  useEffect(() => {
    for (const event of events) chat.updates.addEventListener(event, refresh);
    window.addEventListener('focus', refresh);
    if (isAndroid) window.addEventListener(nativeResume, refresh);
    return () => {
      for (const event of events) chat.updates.removeEventListener(event, refresh);
      window.removeEventListener('focus', refresh);
      if (isAndroid) window.removeEventListener(nativeResume, refresh);
    };
  }, [chat.updates, events, refresh]);
}

/** The first two meetups in the order the server picked them. They stay in place while they are in use. */
export function useUpNext(data: HomeDashboard | null) {
  const rows = useMemo(() => data ? [...(data.featured ? [data.featured.meetup] : []), ...data.yourMeetups] : undefined, [data]);
  const { ref, shown } = useHeld(rows, keepOrder);
  return { ref, rows: useMemo(() => shown?.slice(0, 2) ?? [], [shown]) };
}

// The members to offer a call: up to four of the free ones, where they sit on Crew.
const callable = (placement: CrewPlacement) => placement.ids.flatMap(id => {
  const person = placement.free.has(id) ? placement.people.get(id) : undefined;
  return person && !person.blocked ? person : [];
}).slice(0, 4);

/** Who to offer a call. Rows in use stay in place. Without a crew list to trust, nobody is free, not even in a row in use. */
export function useFreeToCall(data: CrewMember[] | null) {
  const { member, focusContent } = useOutletContext<AppContext>();
  const { ref, element, held, releases } = useRowHold();
  const [placement, setPlacement] = useState(() => data ? placeCrew(data, member.id) : undefined);

  useLayoutEffect(() => {
    const row = element.current?.contains(document.activeElement) ? document.activeElement!.closest('li') : null;
    const next = data ? placeCrew(data, member.id, held() ? placement : undefined) : undefined;
    // The focused row is about to go. Move focus to the page first.
    if (row && !(next && callable(next).some(person => person.id === Number(row.dataset.member)))) focusContent();
    setPlacement(next);
  }, [data, releases]);

  return { ref, free: data && placement ? callable(placement) : [] };
}

export function FreeToCall() {
  const { member, crew } = useOutletContext<AppContext>();
  const { ref, free } = useFreeToCall(crew.data);
  if (crew.error) return <RequestError onRetry={crew.refresh}>{crew.error}</RequestError>;
  return <section className={free.length ? 'min-w-0' : 'hidden'} aria-labelledby="home-free" ref={ref}>
    <h2 id="home-free" className="mb-3 text-success">Free to Call Now</h2>
    <ul className="crew-list" aria-labelledby="home-free">
      {free.map(person => <CrewRow key={person.id} person={person} viewerId={member.id} free />)}
    </ul>
  </section>;
}

/** Keeps the crew list the app already loaded fresh while Home is on screen. */
export function useCrewRefresh(refresh: () => void) {
  useEffect(() => {
    let timer: number | undefined;
    function sync() {
      window.clearInterval(timer);
      if (document.visibilityState !== 'visible') return;
      refresh();
      timer = window.setInterval(refresh, 30_000);
    }
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [refresh]);
}
