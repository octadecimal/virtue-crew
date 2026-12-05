import { CalendarDays, CalendarPlus, CalendarX, CircleCheck, Clock, Lightbulb, Megaphone, MessageCircle, Sparkles, UserRoundPlus, UsersRound } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import type { HomeActivity, HomeDashboard, HomeMeetup } from '../../server/src/home-types';
import { useResource } from './api';
import type { AppContext } from './app-types';
import { unreadLabel } from './chat';
import { myRemindersPath } from './connection-reminders';
import { useMeetupEvents } from './meetups';
import { dateRange, localTimestamp } from './time';
import { Intro, Loading, RequestError } from './ui';

const activityLabels = {
  member: ['New member', UserRoundPlus], meetup: ['New meetup', CalendarDays],
  invitation: ['Anyone free?', UsersRound], attendance: ['RSVPs', CircleCheck],
  'meetup-updated': ['Meetup update', Clock], 'meetup-canceled': ['Meetup canceled', CalendarX],
  idea: ['Activity idea', Lightbulb], 'idea-converted': ['Meetup from an idea', Lightbulb],
  announcement: ['Announcement', Megaphone], milestone: ['Crew celebration', Sparkles],
} as const;

const quickActions = [
  { path: '/meetups/anyone-free/new', label: 'Anyone free?', Icon: UsersRound },
  { path: '/meetups/new', label: 'Plan a meetup', Icon: CalendarPlus },
  { path: '/chat', label: 'Open chat', Icon: MessageCircle },
];

function MeetupTime({ meetup }: { meetup: HomeMeetup }) {
  if (meetup.start === null) return <>{dateRange(meetup.startDate, meetup.endDate)} · Time to be decided</>;
  return <>{!meetup.confirmed && 'Proposed · '}<time dateTime={new Date(meetup.start).toISOString()}>
    {localTimestamp(meetup.start, { showWeekday: true })}
  </time></>;
}

function ActivityRow({ item }: { item: HomeActivity }) {
  const [label, Icon] = activityLabels[item.kind];
  return <li className="panel flex min-w-0 items-start gap-3 break-words">
    <Icon size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-primary" />
    <div className="min-w-0">
      <p className="hint">{label} · <time dateTime={new Date(item.createdAt).toISOString()}>
        {localTimestamp(item.createdAt, { showZone: false })}
      </time></p>
      <Link to={item.href} className="text-link font-semibold">{item.title}</Link>
      {item.detail && <p className="hint mt-1">{item.kind === 'attendance' ? `${item.detail} said yes` : item.detail}</p>}
    </div>
  </li>;
}

export function Home() {
  const { chat, member } = useOutletContext<AppContext>();
  const { data, error, refresh, refreshing } = useResource<HomeDashboard>('/home', chat.chatApi);
  useMeetupEvents(refresh, member.id);
  useEffect(refresh, [chat.historyRevision, refresh]);
  useEffect(() => {
    const events = ['attendance', 'boundaries', 'announcements', 'quick-invites', 'change', 'message', 'reconnect'];
    for (const event of events) chat.updates.addEventListener(event, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      for (const event of events) chat.updates.removeEventListener(event, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [chat.updates, refresh]);
  const next = data?.upcoming[0] ?? data?.invitation;
  const upcoming = data?.upcoming.slice(1) ?? [];
  const unread = chat.unreadCount ?? 0;
  const reminders = data?.reminders ?? [];
  return <>
    <Intro title="Home" summary="Good to see you. Here’s what’s happening around the crew." />
    {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
    {!data && !error && <Loading />}
    {data && <section className="panel detail-panel mb-4" aria-labelledby="home-next-meetup">
      <h2 id="home-next-meetup">{data.upcoming.length || !next ? 'Your next meetup' : 'You’re invited'}</h2>
      {next ? <div className="mt-3 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 break-words">
          <h3>{next.title}</h3>
          <p className="mt-1"><MeetupTime meetup={next} /></p>
          <p className="hint mt-1">{next.meetupType === 'virtual' ? 'Online' : next.meetingSpot ?? 'Meeting spot to be decided'}</p>
        </div>
        <Link to={`/meetups/${next.id}`} className="button primary">View meetup</Link>
      </div> : <p className="hint mt-2">No upcoming meetups yet. You can make the next plan.</p>}
    </section>}
    <div className="mb-8 grid grid-cols-3 gap-2">
      {quickActions.map(({ path, label, Icon }) => <Link key={path} to={path}
        className="button quiet min-w-0 flex-col gap-1 px-1 min-[561px]:flex-row min-[561px]:gap-2 min-[561px]:px-4">
        <Icon size={18} aria-hidden="true" />
        <span>{label}</span>
      </Link>)}
    </div>
    {!!data?.attention.length && <section className="mb-8" aria-labelledby="home-attention">
      <h2 id="home-attention" className="mb-3">Changes to your plans</h2>
      <ul className="grid gap-2">{data.attention.map(item => <ActivityRow key={item.key} item={item} />)}</ul>
    </section>}
    <div className="grid items-start gap-6 min-[760px]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <section aria-labelledby="home-feed">
        <h2 id="home-feed" className="mb-3">Around the crew</h2>
        {!!data?.feed.length && <ul className="grid gap-2">{data.feed.map(item => <ActivityRow key={item.key} item={item} />)}</ul>}
        {data?.feed.length === 0 && <div className="panel">
          <p>It’s quiet around the crew right now.</p>
          <p className="mt-2 flex flex-wrap gap-x-4">
            <Link to="/meetups" className="text-link">Browse meetups</Link>
            <Link to="/crew" className="text-link">Meet the crew</Link>
          </p>
        </div>}
      </section>
      {(upcoming.length > 0 || reminders.length > 0 || unread > 0) && <aside className="grid min-w-0 gap-4" aria-label="Your plans and reminders">
        {upcoming.length > 0 && <section aria-labelledby="home-coming-up">
          <h2 id="home-coming-up" className="mb-3">Coming up</h2>
          <ul className="panel grid gap-3 break-words">{upcoming.map(meetup => <li key={meetup.id}>
            <Link to={`/meetups/${meetup.id}`} className="text-link font-semibold">{meetup.title}</Link>
            <p className="hint"><MeetupTime meetup={meetup} /></p>
          </li>)}</ul>
        </section>}
        {(reminders.length > 0 || unread > 0) && <section aria-labelledby="home-for-you">
          <h2 id="home-for-you" className="mb-3">Just for you</h2>
          <ul className="panel grid gap-3 break-words">
            {reminders.map(reminder => <li key={reminder.id}>
              <Link to={myRemindersPath} className="text-link font-semibold">Connect with {reminder.displayName}</Link>
              {reminder.note && <p className="hint">{reminder.note}</p>}
            </li>)}
            {unread > 0 && <li><Link to="/chat" className="text-link font-semibold">{unreadLabel(unread)}</Link></li>}
          </ul>
        </section>}
      </aside>}
    </div>
  </>;
}
