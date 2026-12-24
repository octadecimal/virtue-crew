// The parts of a meetup's page that answer when, where, and who.
import { CalendarPlus, Check, Clock, HelpCircle, MapPin, MessageCircle, Video, X } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { AddToCalendar } from './add-to-calendar';
import type { CalendarEvent } from './calendar';
import { historyLabels, meetupStart, type HistoryStatus, type MeetupStatusSource } from './meetup-status.ts';
import { dateRange, meetupDate, meetupHours } from './time.ts';
import { Button } from './ui';

type Person = { id?: number; displayName: string };

export function WhenWhere({ heading: Heading = 'h2', meetup, viewerId, history, join }: {
  heading?: 'h2' | 'h4';
  meetup: MeetupStatusSource & { organizerName: string; meetingSpot: string | null; meetingAddress: string | null };
  viewerId: number; history?: HistoryStatus | null; join?: ReactNode;
}) {
  const start = meetupStart(meetup);
  const { startDate, endDate, meetingSpot, meetingAddress, organizerName } = meetup;
  const organizer = meetup.organizerId === viewerId;
  const virtual = meetup.meetupType === 'virtual';
  const Where = virtual ? Video : MapPin;
  const address = meetingAddress && <a className="inline-flex min-h-11 max-w-full items-center underline"
    href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(meetingAddress)}`}
    target="_blank" rel="noopener noreferrer">{meetingAddress}</a>;
  const details = start
    ? [meetupHours(start, new Date(Date.parse(start) + meetup.durationMinutes * 60_000).toISOString(), undefined,
        { planningTimeZone: meetup.planningTimeZone }), !meetup.confirmedStart && 'proposed', history && historyLabels[history]]
    : [history ? historyLabels[history] : organizer ? 'Time to come' : `Time to come from ${organizerName}`];
  return <div className="meetup-when-where">
    <div>
      <Clock size={20} aria-hidden="true" />
      <div>
        <Heading className="text-base font-bold tracking-tight">{start ? meetupDate(start)
          : startDate === endDate ? meetupDate(`${startDate}T12:00:00Z`, 'UTC') : dateRange(startDate, endDate, { showWeekday: true })}</Heading>
        <p className="text-muted">{details.filter(Boolean).join(' · ')}</p>
      </div>
    </div>
    <div>
      <Where size={20} aria-hidden="true" />
      <div>
        {virtual ? <p className="font-semibold">Online</p> : meetingSpot || meetingAddress ? <>
          {meetingSpot && <p className="font-semibold">{meetingSpot}</p>}
          {address && <p>{address}</p>}
        </> : <>
          <p className="font-semibold text-muted">Place to be decided</p>
          <p className="text-muted">{organizer ? 'You haven’t' : `${organizerName} hasn’t`} added one yet</p>
        </>}
        {join}
      </div>
    </div>
  </div>;
}

/** Calendar and Share, once the meetup is one the member means to attend. */
export function MeetupKeep({ calendar, calendarNote, shareButton, onShare }: {
  calendar?: CalendarEvent; calendarNote?: ReactNode; shareButton: RefObject<HTMLButtonElement>; onShare: () => void;
}) {
  const [open, setOpen] = useState(false);
  const choices = useId();
  return <div className="mt-3">
    <div className="meetup-keep">
      {calendar && <Button variant="quiet" aria-expanded={open} aria-controls={choices} onClick={() => setOpen(!open)}>
        <CalendarPlus size={16} aria-hidden="true" />Calendar
      </Button>}
      <Button ref={shareButton} variant="quiet" aria-label="Share to Chat" aria-haspopup="dialog" onClick={onShare}>
        <MessageCircle size={16} aria-hidden="true" />Share
      </Button>
    </div>
    {calendar && <div id={choices} hidden={!open}>
      <div role="group" aria-label="Calendar" className="meetup-keep mt-2"><AddToCalendar {...calendar} /></div>
      {calendarNote}
    </div>}
  </div>;
}

const groups = [
  ['yes', 'Going', Check, 'text-success'],
  ['maybe', 'Maybe', HelpCircle, 'text-[#f6ca7a]'],
  ['no', 'Can’t Make It', X, 'text-error'],
] as const;

export function WhosComing({ attendees, notReplied, onProfile }: {
  attendees: Record<'yes' | 'maybe' | 'no', Person[]>;
  // Only the organizer is sent this.
  notReplied?: number;
  onProfile: (person: { id: number; displayName: string }, trigger: HTMLButtonElement) => void;
}) {
  const title = useId();
  const answered = groups.filter(([answer]) => attendees[answer].length > 0);
  return <section className="mt-6" aria-labelledby={title}>
    <h2 id={title}>Who’s Coming</h2>
    <p className="hint mt-1">For the current meetup time.</p>
    <div className="panel mt-3 divide-y divide-border py-1">
      {answered.map(([answer, label, Icon, color]) => <div key={answer} className="meetup-who">
        <h3 className={`flex items-center gap-2 text-base font-bold ${color}`}>
          <Icon size={16} aria-hidden="true" />{label} · {attendees[answer].length}
        </h3>
        <ul>{attendees[answer].map(({ id, displayName }, index) => <li key={id ?? `hidden-${index}`}>
          {id === undefined ? displayName : <button type="button" className="text-link min-h-11 min-w-0 break-words text-left"
            onClick={event => onProfile({ id, displayName }, event.currentTarget)}>{displayName}</button>}
        </li>)}</ul>
      </div>)}
      {!answered.length && <p className="hint py-3">No replies yet.</p>}
      {notReplied !== undefined && <p className="hint py-3">{notReplied === 0 ? 'Everyone has replied.'
        : notReplied === 1 ? '1 member hasn’t replied.' : `${notReplied} members haven’t replied.`}</p>}
    </div>
  </section>;
}

export function HelpFindTime({ organizerName, startDate, endDate, counted }: {
  organizerName: string; startDate: string; endDate: string; counted: boolean;
}) {
  const title = useId();
  const day = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long' }).format(new Date(`${startDate}T12:00:00Z`));
  return <section className="panel detail-panel best-suggestion mt-3" aria-labelledby={title}>
    <h2 id={title}>{counted ? 'Your Free Time Is Counted' : 'Help Find a Time'}</h2>
    <p className="mt-2 text-muted">{!counted && `Add when you’re free ${startDate === endDate ? `on ${day}` : 'on these dates'}. `}
      {organizerName} sees how many people can come, not your hours.</p>
    <Link to="/free-time" className={`button mt-3 w-full ${counted ? 'quiet' : 'primary'}`}>
      {counted ? 'Free Time' : 'Add My Free Time'}
    </Link>
  </section>;
}

/**
 * The page changes while it is open. When the control that had focus goes away with it,
 * put focus back on the page instead of leaving it on the document body.
 */
export function useFocusRescue() {
  useEffect(() => {
    const main = document.querySelector('main');
    if (!main) return;
    let last: Element | null = null;
    let inMenu = false;
    function focused(event: FocusEvent) {
      last = event.target as Element;
      inMenu = last.closest('.meetup-menu') !== null;
    }
    function blurred(event: FocusEvent) {
      const target = event.target as Element;
      // A removed control also blurs, so look again after the page has settled.
      setTimeout(() => {
        if (last === target && target.isConnected && document.activeElement === document.body) last = null;
      });
    }
    const observer = new MutationObserver(() => {
      if (!last || last.isConnected || document.activeElement !== document.body) return;
      last = null;
      const target = (inMenu && main.querySelector<HTMLElement>('.meetup-menu > button'))
        || main.querySelector<HTMLElement>('h1') || main.querySelector<HTMLElement>('.back-link');
      if (!target) return;
      if (target.tagName === 'H1') target.tabIndex = -1;
      target.focus({ preventScroll: true });
    });
    observer.observe(main, { childList: true, subtree: true });
    main.addEventListener('focusin', focused);
    main.addEventListener('focusout', blurred);
    return () => {
      observer.disconnect();
      main.removeEventListener('focusin', focused);
      main.removeEventListener('focusout', blurred);
    };
  }, []);
}
