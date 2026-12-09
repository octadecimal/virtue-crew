import { ArrowRight, CalendarCheck, CalendarClock, CalendarPlus, ChevronRight, Lightbulb, Plus, Sunrise, Sunset, Zap } from 'lucide-react';
import type { Ref } from 'react';
import { Link } from 'react-router-dom';
import type { DailyRoundup } from '../../server/src/chat-roundup';
import { quickInvitePath } from './spontaneous';

const dateLabel = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const pacificTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit', hour12: true,
});

export function ChatRoundup({ roundup, rowRef }: { roundup: DailyRoundup; rowRef?: Ref<HTMLLIElement> }) {
  const { date, today, timed, idea, createdAt, edition, snapshot } = roundup;
  const label = dateLabel.format(new Date(date));
  const agenda = snapshot && !today ? 'Plans that day' : 'Happening today';
  const afternoon = edition === 'afternoon';
  const Icon = afternoon ? Sunset : Sunrise;
  return <li ref={rowRef} className="chat-roundup">
    <article aria-label={`${afternoon ? 'Evening roundup' : 'Crew roundup'} for ${label}`}>
      <div className="chat-roundup-date"><Icon size={16} aria-hidden="true" /> <time dateTime={date}>{label}</time></div>
      {(snapshot || today || timed.length > 0) && <section className="chat-roundup-agenda" aria-label={agenda}>
        <div className="chat-roundup-heading">
          <h3>{agenda}</h3>
          {timed.length > 0 && <span>Times in Pacific</span>}
        </div>
        {timed.length > 0 ? <ul>
          {timed.map(entry => {
            const isMeetup = entry.kind !== 'quick-invite';
            const proposed = entry.kind === 'proposed-meetup';
            const Icon = proposed ? CalendarClock : isMeetup ? CalendarCheck : Zap;
            const [clock, period] = pacificTime.format(entry.start).split(/\s+/);
            return <li key={`${isMeetup ? 'meetup' : 'quick-invite'}-${entry.id}`}>
              <Link className="chat-roundup-event" to={`${isMeetup ? '/meetups' : quickInvitePath}/${entry.id}`}>
                <time className="chat-roundup-clock" dateTime={new Date(entry.start).toISOString()}>
                  {clock} <span>{period}</span>
                </time>
                <span>
                  <span className={`chat-roundup-event-type${isMeetup ? '' : ' quick'}`}>
                    <Icon size={11} aria-hidden="true" /> {proposed ? 'Proposed meetup' : isMeetup ? 'Confirmed meetup' : 'Quick invite'}
                  </span>
                  <span className="chat-roundup-title">{entry.title}</span>
                  {(entry.location || entry.organizer) && <span className="chat-roundup-meta">
                    {[entry.location, entry.organizer].filter(Boolean).join(' · ')}
                  </span>}
                </span>
                <ChevronRight size={15} className="text-muted" aria-hidden="true" />
              </Link>
            </li>;
          })}
        </ul> : <>
          <p className="chat-roundup-empty">{snapshot ? 'No plans in this roundup.' : 'No upcoming plans. Get the crew together.'}</p>
          {today && <Link to="/meetups/new" className="chat-roundup-cta">
            <CalendarPlus size={16} aria-hidden="true" /> Plan a meetup <ArrowRight size={15} className="ml-auto" aria-hidden="true" />
          </Link>}
        </>}
      </section>}
      {(snapshot || today || idea) && <section className="chat-roundup-idea" aria-label="Activity ideas">
        <h3><Lightbulb size={14} aria-hidden="true" /> {idea ? snapshot ? 'Idea spotlight' : 'Open idea · No date yet' : 'Activity ideas'}</h3>
        {idea ? <Link to={`/meetups/ideas/${idea.id}`} className="chat-roundup-idea-link">
          <span>
            <span className="chat-roundup-title">{idea.title}</span>
            <span className="chat-roundup-meta">{idea.interestCount} interested{idea.needsOrganizer && (snapshot && !today ? ' · Needed an organizer' : ' · Needs an organizer')}</span>
          </span>
          <ChevronRight size={15} className="text-muted" aria-hidden="true" />
        </Link> : <>
          <p className="chat-roundup-empty">{snapshot ? 'No activity idea in this roundup.' : 'No activity idea in the spotlight today. What would you like to do together?'}</p>
          {today && <Link to="/meetups/ideas/new" className="chat-roundup-cta">
            <Plus size={16} aria-hidden="true" /> Suggest an activity <ArrowRight size={15} className="ml-auto" aria-hidden="true" />
          </Link>}
        </>}
      </section>}
      <div className="chat-roundup-footer">
        <span>{afternoon ? 'Evening roundup' : 'Morning roundup'} · {snapshot && 'As of '}<time dateTime={new Date(createdAt).toISOString()}>{pacificTime.format(createdAt)} Pacific</time></span>
        <Link to="/meetups">Explore meetups <ArrowRight size={14} aria-hidden="true" /></Link>
      </div>
    </article>
  </li>;
}
