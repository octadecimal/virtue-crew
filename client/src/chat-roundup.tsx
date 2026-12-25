import { ArrowRight, CalendarPlus, ChevronRight, Lightbulb, Sunrise, Sunset } from 'lucide-react';
import type { Ref } from 'react';
import { Link } from 'react-router-dom';
import type { DailyRoundup } from '../../server/src/chat-roundup';
import { dailyTip } from './daily-tips';
import { tipEntry } from './daily-tip-content';
import { quickInvitePath } from './spontaneous';
import { addDays, pacificDate } from './time';

const dateLabel = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const pacificTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit', hour12: true,
});
const pacificWeekday = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' });
const pacificMonthDay = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' });

function EntryType({ proposed, isMeetup }: { proposed: boolean; isMeetup: boolean }) {
  return <span className={`chat-roundup-event-type${isMeetup && !proposed ? '' : ' open'}`}>
    {proposed ? 'Proposed meetup' : isMeetup ? 'Confirmed meetup' : 'Quick invite'}
  </span>;
}

export function ChatRoundup({ roundup, rowRef, tipOpen = false, onTipClick, onTipToggle }: {
  roundup: DailyRoundup; rowRef?: Ref<HTMLLIElement>; tipOpen?: boolean; onTipClick?: () => void;
  onTipToggle?: (open: boolean) => void;
}) {
  const { date, today, timed, idea, createdAt, edition, snapshot } = roundup;
  const tip = roundup.tip ? tipEntry(dailyTip(date)) : undefined;
  const label = dateLabel.format(new Date(date));
  const agenda = snapshot && !today ? 'Plans That Day' : 'Happening Today';
  const upcoming = today ? (roundup.upcoming ?? []) : [];
  const tomorrow = addDays(date, 1);
  const afternoon = edition === 'afternoon';
  const Icon = afternoon ? Sunset : Sunrise;
  return <li ref={rowRef} data-message-id={roundup.id} className="chat-roundup">
    <article aria-label={`${afternoon ? 'Evening roundup' : 'Crew roundup'} for ${label}`}>
      <div className="chat-roundup-date"><Icon size={15} aria-hidden="true" /> <time dateTime={date}>{label}</time></div>
      {(snapshot || today || timed.length > 0) && <section className="chat-roundup-section" aria-label={agenda}>
        <h3>{agenda}</h3>
        {timed.length > 0 && <span className="chat-roundup-zone">Times in Pacific</span>}
        {timed.length > 0 ? <ul>
          {timed.map(entry => {
            const isMeetup = entry.kind !== 'quick-invite';
            const proposed = entry.kind === 'proposed-meetup';
            return <li key={`${isMeetup ? 'meetup' : 'quick-invite'}-${entry.id}`}>
              <Link className="chat-roundup-event" to={`${isMeetup ? '/meetups' : quickInvitePath}/${entry.id}`}>
                <time className="chat-roundup-when" dateTime={new Date(entry.start).toISOString()}>{pacificTime.format(entry.start)}</time>
                <span>
                  <span className="chat-roundup-title">{entry.title}</span>{' '}
                  <span className="chat-roundup-detail">
                    <EntryType proposed={proposed} isMeetup={isMeetup} />
                    {(entry.location || entry.organizer) && <span className="chat-roundup-meta">
                      {[entry.location, entry.organizer].filter(Boolean).join(' · ')}
                    </span>}
                  </span>
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </Link>
            </li>;
          })}
        </ul> : <>
          <p className="chat-roundup-empty">{snapshot ? (today && upcoming.length > 0 ? 'Nothing planned for today.' : 'No plans in this roundup.') : 'No upcoming plans. Get the crew together.'}</p>
          {today && <Link to="/meetups/new" className="chat-roundup-cta">
            <CalendarPlus size={16} aria-hidden="true" /> Plan a Meetup <ArrowRight size={15} className="ml-auto" aria-hidden="true" />
          </Link>}
        </>}
      </section>}
      {upcoming.length > 0 && <section className="chat-roundup-section" aria-label="Upcoming Meetups">
        <h3>Upcoming Meetups</h3>
        {timed.length === 0 && <span className="chat-roundup-zone">Times in Pacific</span>}
        <ul>
          {upcoming.map(entry => {
            const isMeetup = entry.kind !== 'quick-invite';
            const proposed = entry.kind === 'proposed-meetup';
            const isTomorrow = pacificDate(new Date(entry.start)) === tomorrow;
            return <li key={`${isMeetup ? 'meetup' : 'quick-invite'}-${entry.id}`}>
              <Link className="chat-roundup-event" to={`${isMeetup ? '/meetups' : quickInvitePath}/${entry.id}`}>
                <time className="chat-roundup-when" dateTime={new Date(entry.start).toISOString()}>
                  {isTomorrow ? 'Tomorrow' : pacificWeekday.format(entry.start)}{' '}
                  <span>{pacificMonthDay.format(entry.start)}</span>
                </time>
                <span>
                  <span className="chat-roundup-title">{entry.title}</span>{' '}
                  <span className="chat-roundup-detail">
                    <EntryType proposed={proposed} isMeetup={isMeetup} />
                    <span className="chat-roundup-meta">
                      {[pacificTime.format(entry.start), entry.location].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </Link>
            </li>;
          })}
        </ul>
      </section>}
      {idea ? <section className="chat-roundup-section" aria-label="Activity Ideas">
        <h3>{snapshot ? 'Idea Spotlight' : 'Open Idea · No Date Yet'}</h3>
        <Link to={`/meetups/ideas/${idea.id}`} className="chat-roundup-event chat-roundup-idea-link">
          <span>
            <span className="chat-roundup-title">{idea.title}</span>{' '}
            <span className="chat-roundup-detail">{idea.interestCount} interested{idea.needsOrganizer && (snapshot && !today ? ' · Needed an organizer' : ' · Needs an organizer')}</span>
          </span>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </section> : today && <section className="chat-roundup-section" aria-label="Activity Ideas">
        <Link to="/meetups/ideas/new" className="chat-roundup-idea-suggest">
          <Lightbulb size={14} aria-hidden="true" /> Suggest an activity <ArrowRight size={13} aria-hidden="true" />
        </Link>
      </section>}
      {tip && <section className="chat-roundup-section" aria-label="Daily Tip">
        <h3>Daily Tip</h3>
        <details className="chat-roundup-tip" open={tipOpen} onToggle={event => event.currentTarget.open !== tipOpen && onTipToggle?.(event.currentTarget.open)}>
          {/* A click is before the toggle, so the chat stops following while the row grows. */}
          <summary className="chat-roundup-event chat-roundup-idea-link" onClick={onTipClick}>
            <span className="chat-roundup-title">{tip[1]}</span>
            <ChevronRight size={16} aria-hidden="true" />
          </summary>
          <div className="tip-answer chat-roundup-tip-answer space-y-2">{tip[2]}</div>
        </details>
      </section>}
      <div className="chat-roundup-footer">
        <span>{afternoon ? 'Evening roundup' : 'Morning roundup'} · {snapshot && 'As of '}<time dateTime={new Date(createdAt).toISOString()}>{pacificTime.format(createdAt)} Pacific</time></span>
        <Link to="/meetups">Explore meetups <ArrowRight size={14} aria-hidden="true" /></Link>
      </div>
    </article>
  </li>;
}
