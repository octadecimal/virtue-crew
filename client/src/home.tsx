import { CalendarDays, CalendarPlus, CalendarX, ChevronDown, ChevronRight, CircleCheck, Clock, Lightbulb, Megaphone, Phone, Sparkles, UserRoundPlus, UsersRound } from 'lucide-react';
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import type { HomeDashboard, HomeMeetupChange } from '../../server/src/home-types';
import { activityIdeasPath } from './activity-ideas';
import { dailyTip, homeTipDate } from './daily-tips';
import { TipContent } from './daily-tip-content';
import { useResource } from './api';
import type { AppContext } from './app-types';
import { myRemindersPath } from './connection-reminders';
import { FreeToCall, HomeCard, otherMeetups, useCrewRefresh, useHomeCard, YourMeetups } from './home-meetups';
import { useMeetupEvents } from './meetups';
import { LegalFooter } from './legal-footer';
import { isAndroid, nativeResume } from './native';
import { AnyoneFree } from './spontaneous';
import { dateRange, durationLabel, meetupDateTime, shortDate } from './time';
import { Intro, Loading, RelativeTime, RequestError } from './ui';

const activityLabels = {
  member: ['New member', UserRoundPlus], meetup: ['New meetup', CalendarDays],
  invitation: ['Anyone Free?', UsersRound], attendance: ['RSVPs', CircleCheck],
  'meetup-updated': ['Meetup update', Clock], 'meetup-canceled': ['Meetup canceled', CalendarX],
  idea: ['Activity idea', Lightbulb], 'idea-converted': ['Meetup from an idea', Lightbulb],
  announcement: ['Announcement', Megaphone], milestone: ['Crew celebration', Sparkles],
} as const;

const quickActions = [
  { path: '/meetups/anyone-free/new', label: 'Anyone Free?', Icon: UsersRound },
  { path: '/meetups/new', label: 'Plan a Meetup', Icon: CalendarPlus },
  { path: '/crew?show=available', label: 'Call Someone', Icon: Phone },
];

const itemLink = 'text-link font-semibold decoration-transparent hover:decoration-current focus-visible:decoration-current';
const cardLink = `${itemLink} block min-h-[44px] py-2.5 text-base leading-snug [overflow-wrap:anywhere]`;
const desktopLayout = window.matchMedia('(min-width: 1024px)');

function subscribeToLayout(update: () => void) {
  desktopLayout.addEventListener('change', update);
  return () => desktopLayout.removeEventListener('change', update);
}

const changeLabels = { time: 'Time', dates: 'Date range', location: 'Location', format: 'Format', duration: 'Duration' };

function MeetupComparison({ changes }: { changes: HomeMeetupChange[] }) {
  return <div className="mt-3 grid gap-3 rounded-lg border border-border/60 bg-secondary/30 p-3 [overflow-wrap:anywhere]">
    {changes.map(change => {
      const sides = ['before', 'after'] as const;
      return <div key={change.field}>
        <p className="text-xs font-semibold">{changeLabels[change.field]}</p>
        <div className="mt-1 grid gap-2 min-[561px]:grid-cols-2">
          {sides.map(side => {
            let value: ReactNode;
            let label = side === 'before' ? 'Before' : 'Now';
            switch (change.field) {
              case 'time': {
                const time = change[side];
                if ('start' in time) {
                  if (side === 'after' && time.status === 'proposed') label = 'New proposal';
                  value = <>{side === 'before' && time.status === 'proposed' && 'Proposed · '}
                    <time dateTime={new Date(time.start).toISOString()}>
                      {meetupDateTime(time.start, { planningTimeZone: time.planningTimeZone })}
                    </time></>;
                } else {
                  value = <>{dateRange(time.startDate, time.endDate)} · Time to come</>;
                }
                break;
              }
              case 'dates':
                value = dateRange(change[side].startDate, change[side].endDate);
                break;
              case 'location': {
                const location = change[side];
                value = location ? [location.spot, location.address].filter(Boolean).join(' · ') || 'Location to be decided' : 'Online';
                break;
              }
              case 'format':
                value = change[side] === 'virtual' ? 'Online' : 'In person';
                break;
              case 'duration':
                value = durationLabel(change[side]);
                break;
            }
            return <div key={side} className="min-w-0">
              <p className="text-sm text-muted">{label}</p>
              <p className={side === 'before' ? 'text-sm text-muted' : 'text-sm font-semibold'}>{value}</p>
            </div>;
          })}
        </div>
      </div>;
    })}
  </div>;
}

function ActivityRow({ item }: { item: HomeDashboard['attention'][number] }) {
  const [label, Icon] = activityLabels[item.kind];
  const changes = item.changes?.length ? item.changes : undefined;
  return <li className="min-w-0"><Link to={item.href} className="panel flex min-w-0 items-start gap-3 break-words hover:border-primary/30">
    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
      <Icon size={18} aria-hidden="true" />
    </span>
    <div className="min-w-0 flex-1">
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm text-muted">
        <span>{changes ? item.detail ?? label : label}</span>
        <RelativeTime instant={item.createdAt} />
      </p>
      <p className={`${itemLink} mt-1 block text-base leading-snug`}>{item.title}</p>
      {changes ? <>
        <MeetupComparison changes={changes} />
        <p className="mt-3 flex items-center gap-1 text-sm font-semibold text-link">
          View meetup <ChevronRight size={16} aria-hidden="true" />
        </p>
      </> : item.detail && <p className="hint mt-1 leading-relaxed">{item.kind === 'attendance' ? `${item.detail} said yes` : item.detail}</p>}
    </div>
  </Link></li>;
}

function HomeDisclosure({ id, title, desktop, children }: { id: string; title: string; desktop: boolean; children: ReactNode }) {
  return <section aria-labelledby={id}>
    <details open={desktop} className="group">
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center [&::-webkit-details-marker]:hidden">
        <h2 id={id} className="flex w-full items-center justify-between gap-2">
          {title}<ChevronDown size={16} className="shrink-0 text-muted group-open:rotate-180" aria-hidden="true" />
        </h2>
      </summary>
      {children}
    </details>
  </section>;
}

export function Home() {
  const { api, chat, crew, member } = useOutletContext<AppContext>();
  const [tipDate, setTipDate] = useState(() => homeTipDate(new Date()));
  useEffect(() => {
    const update = () => setTipDate(homeTipDate(new Date()));
    const timer = window.setInterval(update, 60_000);
    window.addEventListener('focus', update);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', update); };
  }, []);
  const tip = dailyTip(tipDate);
  const { data, error, refresh: refreshHome, refreshing } = useResource<HomeDashboard>('/home', chat.chatApi);
  const desktop = useSyncExternalStore(subscribeToLayout, () => desktopLayout.matches);
  const card = useHomeCard(data, api);
  const refreshCard = card.detail.refresh;
  // The kept card refreshes whenever Home does.
  const refresh = useCallback(() => { refreshHome(); refreshCard(); }, [refreshHome, refreshCard]);
  const cardRow = card.row;
  useCrewRefresh(crew.refresh);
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
    const events = ['activity-ideas', 'attendance', 'boundaries', 'announcements', 'quick-invites', 'change', 'message', 'reconnect'];
    for (const event of events) chat.updates.addEventListener(event, refresh);
    window.addEventListener('focus', refresh);
    if (isAndroid) window.addEventListener(nativeResume, refresh);
    return () => {
      for (const event of events) chat.updates.removeEventListener(event, refresh);
      window.removeEventListener('focus', refresh);
      if (isAndroid) window.removeEventListener(nativeResume, refresh);
    };
  }, [chat.updates, refresh]);
  const ideas = data?.ideasGainingInterest ?? [];
  const free = crew.error ? 0 : crew.data?.filter(person => person.availableToChat && person.id !== member.id && !person.blocked).length ?? 0;
  const others = data ? otherMeetups(data, cardRow) : undefined;
  const resource = { refresh, refreshing, error };
  const reminders = data?.reminders ?? [];
  const attention = data?.attention ?? [];
  const expandedKeys = new Set(attention.filter(item => item.changes?.length).map(item => item.key));
  const feed = data?.feed.filter(item => !expandedKeys.has(item.key)) ?? [];
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const todayLabel = today.toDateString();
  const yesterdayLabel = yesterday.toDateString();
  const remindersCard = reminders.length > 0 && <div className="panel">
    <HomeDisclosure id="home-reminders" title="Private Reminders" desktop={desktop}>
      <ul className="divide-y divide-border/60">
        {reminders.map(reminder => <li key={reminder.id}>
          <Link to={myRemindersPath} className={cardLink}>
            Connect with {reminder.displayName}
            {reminder.note && <span className="hint mt-0.5 block font-normal">{reminder.note}</span>}
          </Link>
        </li>)}
      </ul>
    </HomeDisclosure>
  </div>;
  const ideasCard = ideas.length > 0 && <section className="min-w-0" aria-labelledby="home-ideas">
    <h2 id="home-ideas" className="mb-3">Ideas Gaining Interest</h2>
    <div className="panel">
      <ul className="divide-y divide-border/60">
        {ideas.map(idea => <li key={idea.id}>
          <Link to={`${activityIdeasPath}/${idea.id}`} className={cardLink}>
            {idea.title}<span className="hint mt-0.5 block font-normal">{idea.interestCount} interested</span>
          </Link>
        </li>)}
      </ul>
      <Link to={activityIdeasPath} className={`${cardLink} flex items-center gap-1 border-t border-border/60`}>
        Browse activity ideas <ChevronRight size={16} className="shrink-0" aria-hidden="true" />
      </Link>
    </div>
  </section>;
  return <>
    <Intro title="Home" summary="Good to see you. Here’s what’s happening around the crew." />
    {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
    {!data && !error && <Loading />}
    <div className="grid items-start gap-6 min-[1024px]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6">
        {data && <HomeCard card={card} next={others?.next} resource={resource} />}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(5rem,1fr))] gap-3">
          {quickActions.map(({ path, label, Icon }) => <Link key={path} to={path}
            className="button quiet min-w-0 flex-col gap-1 rounded-xl border-border bg-card/60 px-1 hover:bg-secondary min-[561px]:flex-row min-[561px]:gap-2 min-[561px]:px-4 min-[1024px]:flex-col min-[1024px]:gap-1 min-[1024px]:px-1 min-[1200px]:flex-row min-[1200px]:gap-2 min-[1200px]:px-4">
            <Icon size={18} aria-hidden="true" className="shrink-0 text-primary" />
            <span className="min-w-0 text-center">
              {label}
              {Icon === Phone && free > 0 && <span className="block text-xs font-medium text-success">{free} free now</span>}
            </span>
          </Link>)}
        </div>
        <div className="empty:hidden [&>*]:mb-0"><AnyoneFree /></div>
        {attention.length > 0 && <section aria-labelledby="home-attention">
          <h2 id="home-attention" className="mb-1">Updates to Your Meetups</h2>
          <p className="hint mb-3">See recent confirmations, changes, and cancellations for meetups you organized or said yes to.</p>
          <ul className="grid gap-2">{attention.map(item => <ActivityRow key={item.key} item={item} />)}</ul>
        </section>}
        {others && <YourMeetups rows={others.rows} resource={resource} />}
        {remindersCard}
        {desktop && ideasCard}
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6">
        {desktop && <FreeToCall />}
        <section className="min-w-0" aria-labelledby="home-feed">
        <h2 id="home-feed" className="mb-3">Around the Crew</h2>
        {feed.length > 0 && <ul className="grid gap-3">{feed.flatMap((item, index) => {
          const date = new Date(item.createdAt);
          const day = date.toDateString();
          const previous = feed[index - 1];
          const label = !previous || day === new Date(previous.createdAt).toDateString() ? ''
            : day === todayLabel ? 'Today' : day === yesterdayLabel ? 'Yesterday'
              : shortDate(date);
          return [
            label && <li key={`date-${item.key}`} className="home-date-divider" role="separator" aria-label={label}>{label}</li>,
            <ActivityRow key={item.key} item={item} />,
            ...(!desktop && ideasCard && index === Math.min(2, feed.length - 1)
              ? [<li key="home-ideas" className="my-3">{ideasCard}</li>] : []),
          ];
        })}</ul>}
        {data && feed.length === 0 && <div className="panel">
          <p>It’s quiet around the crew right now.</p>
          <p className="mt-2 flex flex-wrap gap-x-4">
            <Link to="/meetups" className="text-link">Browse meetups</Link>
            <Link to="/crew" className="text-link">Meet the crew</Link>
          </p>
        </div>}
        {!desktop && feed.length === 0 && ideasCard && <div className="mt-6">{ideasCard}</div>}
      </section>
      </div>
    </div>
    <section className="panel mt-8" aria-labelledby="home-tip">
      <h2 id="home-tip" className="flex items-center gap-2 text-sm text-primary"><Lightbulb size={17} aria-hidden="true" /> Today’s Crew Tip</h2>
      <TipContent tip={tip} />
    </section>
    <LegalFooter />
  </>;
}
