import { useHookstate } from '@hookstate/core';
import { ArrowRight, CalendarDays, ChevronRight, Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { AddToCalendar } from './add-to-calendar.jsx';
import { useAction, useResource } from './api.js';
import { dateRange, durationLabel, meetupDate, meetupHours, pacificInput, pacificTimestamp } from './time.js';
import { Button, ConfirmAction, CopyLink, Feedback, Field, Intro, Loading, RequestError } from './ui.jsx';

function useMeetupResource(id) {
  const { api, member } = useOutletContext();
  const path = id === undefined ? '/meetups' : `/meetups/${encodeURIComponent(id)}`;
  const resource = useResource(path, api);
  const { refresh } = resource;
  const memberId = member.id;

  useEffect(() => {
    const events = new EventSource('/api/meetups/events');
    events.onopen = () => refresh();
    events.onmessage = (event) => {
      if (id === undefined || event.data === id) refresh();
    };
    events.onerror = () => {
      // A rejected connection can mean the session ended. Let the resource request handle the 401.
      if (events.readyState === EventSource.CLOSED) refresh();
    };
    return () => events.close();
  }, [id, memberId, refresh]);

  return { path, ...resource };
}

export function Meetups() {
  const { api, member, focusContent } = useOutletContext();
  const { data, error, refresh } = useMeetupResource();

  return (
    <>
      <SetupReminder key={member.id} member={member} api={api} onDismiss={focusContent} />
      <Intro eyebrow="Find time together" title="Meetups"
        summary="See what’s coming up and find a time that works for the crew." />
      <Link to="/meetups/new" className="button primary mb-5 flex w-full"><Plus size={16} aria-hidden="true" />New meetup</Link>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && (data.length ? (
        <>
          <MeetupGroup title="Finding a time" meetups={data.filter((meetup) => !meetup.confirmedStart)} />
          <MeetupGroup title="Confirmed" meetups={data.filter((meetup) => meetup.confirmedStart)} />
        </>
      ) : <p className="note">No meetups yet. Create one to find a time together.</p>)}
    </>
  );
}

function SetupReminder({ member, api, onDismiss }) {
  const dismissalKey = `setup-reminder-dismissed:${member.id}`;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(dismissalKey) === 'true';
    } catch {
      return false;
    }
  });
  const { data, error } = useResource('/me/availability', api);
  const needsName = !member.displayName.trim();
  const needsSchedule = data && !error &&
    !data.weekly.length && !data.windows.some((window) => Date.parse(window.end) > Date.now());

  if (dismissed || (!needsName && !needsSchedule)) return null;

  return (
    <section className="setup-reminder" aria-labelledby="setup-reminder-title">
      <h2 id="setup-reminder-title">Finish setting up your account</h2>
      <Button variant="icon" aria-label="Dismiss setup reminder" onClick={() => {
        try {
          sessionStorage.setItem(dismissalKey, 'true');
        } catch {
          // Still dismiss for the current page if browser storage is blocked.
        }
        setDismissed(true);
        onDismiss();
      }}>
        <X size={19} aria-hidden="true" />
      </Button>
      <ul>
        {needsName && <li><Link to="/profile">
          Add your display name in Profile <ArrowRight size={16} aria-hidden="true" />
        </Link></li>}
        {needsSchedule && <li><Link to="/free-time">
          Add weekly hours or a one-time window in My Free Time <ArrowRight size={16} aria-hidden="true" />
        </Link></li>}
      </ul>
    </section>
  );
}

function MeetupGroup({ title, meetups }) {
  if (!meetups.length) return null;
  return (
    <section className="mb-6">
      <h2 className="mb-3">{title}</h2>
      <ul className="grid gap-2.5">
        {meetups.map((meetup) => (
          <li key={meetup.id}>
            <Link to={`/meetups/${meetup.id}`} className="panel meetup-link">
              <span className="avatar"><CalendarDays size={17} aria-hidden="true" /></span>
              <span className="min-w-0 break-words">
                <strong className="block font-semibold">{meetup.title}</strong>
                <span className="hint mt-1 block">
                  {meetup.confirmedStart ? pacificTimestamp(meetup.confirmedStart) : dateRange(meetup.startDate, meetup.endDate)}
                  {' · '}{durationLabel(meetup.durationMinutes)}
                </span>
              </span>
              <ChevronRight size={17} className="ml-auto shrink-0 text-muted" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function NewMeetup() {
  const { api } = useOutletContext();
  const today = pacificInput(Date.now()).date;
  const form = useHookstate({ title: '', meetingSpot: '', date: today, durationMinutes: '60' });
  const action = useAction();
  const navigate = useNavigate();

  function submit(event) {
    event.preventDefault();
    action.run(async () => {
      const { title, meetingSpot, date, durationMinutes } = form.get({ noproxy: true });
      const { id } = await api('/meetups', {
        method: 'POST',
        body: { title: title.trim(), meetingSpot: meetingSpot.trim() || null,
          startDate: date, endDate: date, durationMinutes: Number(durationMinutes) },
      });
      navigate(`/meetups/${id}`, { replace: true });
    });
  }

  return (
    <>
      <Link to="/" className="back-link">← Meetups</Link>
      <Intro eyebrow="Make a plan" title="New meetup"
        summary="Choose a date and a duration. Suggestions use the crew’s saved free time." />
      <form className="grid gap-4" onSubmit={submit}>
        <Field label="Title" name="title" required maxLength={120} value={form.title.get()}
          onChange={(event) => form.title.set(event.target.value)} />
        <Field label="Location" name="meetingSpot" optional maxLength={200} value={form.meetingSpot.get()}
          onChange={(event) => form.meetingSpot.set(event.target.value)} />
        <Field label="Date" name="date" type="date" required value={form.date.get()}
          onChange={(event) => form.date.set(event.target.value)} />
        <Field label="Duration (minutes)" name="durationMinutes" type="number" required min={1} max={1440} step={1}
          value={form.durationMinutes.get()} onChange={(event) => form.durationMinutes.set(event.target.value)}
          hint="Dates and times are shown in Pacific time." />
        <div className="form-actions mt-0">
          <Button type="submit" disabled={action.pending}>Create meetup</Button>
          <Feedback action={action} />
        </div>
      </form>
    </>
  );
}

export function Meetup() {
  const { id } = useParams();
  return <MeetupPage key={id} id={id} />;
}

function MeetupPage({ id }) {
  const { api, member } = useOutletContext();
  const { path, data: meetup, error, refresh } = useMeetupResource(id);
  const savedConfirmation = useHookstate(null);
  const showNearby = useHookstate(false);
  const confirm = useAction();
  const confirmed = (meetup?.confirmedStart && {
    start: meetup.confirmedStart, meetingSpot: meetup.meetingSpot,
  }) || savedConfirmation.get({ noproxy: true });
  const confirmedDate = confirmed && pacificInput(confirmed.start).date;
  const isOrganizer = member.id === meetup?.organizerId;

  function confirmTime(start, meetingSpot, nearby = false) {
    confirm.run(async () => {
      await api(`${path}/confirm`, {
        method: 'POST', body: { start, meetingSpot, ...(nearby && { nearby: true }) },
      });
      savedConfirmation.set({ start, meetingSpot });
      refresh();
    });
  }

  return (
    <>
      <Link to="/" className="back-link">← Meetups</Link>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!meetup && !error && <Loading />}
      {meetup && (
        <>
          <Intro eyebrow={confirmed ? 'Meetup confirmed' : 'Find time together'} title={meetup.title}
            summary={confirmed ? undefined : 'Suggestions use the crew’s saved weekly hours and one-time windows.'}>
            <div className="facts">
              <span className="fact">{dateRange(confirmedDate || meetup.startDate, confirmedDate || meetup.endDate)}</span>
              <span className="fact">{durationLabel(meetup.durationMinutes)} together</span>
              <span className="fact">{meetup.organizerName} is organizing</span>
            </div>
            {!confirmed && meetup.meetingSpot && <p className="mt-3 break-words">{meetup.meetingSpot}</p>}
          </Intro>
          <Link to="/free-time" className="button quiet mb-5">My Free Time</Link>
          {confirmed ? (
            <ConfirmedMeetup path={path} meetup={meetup} {...confirmed} />
          ) : (
            <>
              <section className="results" id="suggestions" aria-labelledby="results-title">
                <div className="section-heading">
                  <h2 id="results-title">Time together, found</h2>
                  <span className="hint">Full {durationLabel(meetup.durationMinutes)} overlaps</span>
                </div>
                <p className="response">
                  <span className="dot" aria-hidden="true" />
                  {meetup.responded} of {meetup.total} have free time in this date range
                </p>
                {meetup.suggestions.length ? (
                  <Suggestions suggestions={meetup.suggestions} total={meetup.total}
                    action={confirm} onConfirm={isOrganizer ? confirmTime : undefined} initialMeetingSpot={meetup.meetingSpot} />
                ) : (
                  <p className="note">{meetup.responded
                    ? 'The saved hours don’t cover a full meetup yet.'
                    : 'Suggestions appear when a crew member has enough free time in this date range.'}</p>
                )}
                {meetup.suggestions.length > 0 && meetup.suggestions[0].count < meetup.total &&
                  <p className="hint mt-2.5">No suggested time works for everyone yet.</p>}
                <p className="hint mt-3">{isOrganizer
                  ? 'When you’re ready, confirm a time and share the meetup link.'
                  : `${meetup.organizerName} will confirm the meetup time.`}</p>
                {isOrganizer && !showNearby.get() && (
                  <Button variant="quiet" className="mt-3" onClick={() => showNearby.set(true)}>Try nearby dates</Button>
                )}
              </section>
              {isOrganizer && showNearby.get() && (
                <NearbySuggestions path={path} api={api} action={confirm} initialMeetingSpot={meetup.meetingSpot}
                  onConfirm={(start, meetingSpot) => confirmTime(start, meetingSpot, true)} />
              )}
              <Feedback action={confirm} />
            </>
          )}
          <footer className="footer">
            <strong>Only invited crew members can open a shared meetup link.</strong>
            {!confirmed && <p className="mt-1">Exact hours stay private. The crew sees suggested times and how many people can make them.</p>}
          </footer>
        </>
      )}
    </>
  );
}

function NearbySuggestions({ path, api, action, onConfirm, initialMeetingSpot }) {
  const { data, error, refresh } = useResource(`${path}/nearby`, api);
  return (
    <section className="results mt-5" aria-labelledby="nearby-title">
      <div className="section-heading">
        <h2 id="nearby-title">Nearby Dates</h2>
        <span className="hint">Up to 3 days before or after</span>
      </div>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && (data.suggestions.length ? (
        <Suggestions suggestions={data.suggestions} total={data.total} action={action} onConfirm={onConfirm}
          initialMeetingSpot={initialMeetingSpot} />
      ) : <p className="note" role="status">No nearby times cover a full meetup.</p>)}
    </section>
  );
}

function Suggestions({ suggestions, total, action, onConfirm, initialMeetingSpot }) {
  return (
    <div className="grid gap-2.5">
      {suggestions.map((suggestion, index) => (
        <Suggestion key={suggestion.start} suggestion={suggestion} first={index === 0}
          total={total} action={action} onConfirm={onConfirm} initialMeetingSpot={initialMeetingSpot} />
      ))}
    </div>
  );
}

function Suggestion({ suggestion, total, first, onConfirm, action, initialMeetingSpot }) {
  const meetingSpot = useHookstate(initialMeetingSpot ?? '');
  return (
    <article className={`panel suggestion ${first ? 'best-suggestion' : ''}`}>
      {first && <p className="eyebrow col-span-full mb-0">Best overlap</p>}
      <div>
        <h3>{meetupDate(suggestion.start)}</h3>
        <p className="hint mt-1 text-xs">{meetupHours(suggestion.start, suggestion.end)} Pacific</p>
      </div>
      <div className="text-right">
        <strong className="block text-lg leading-none">{suggestion.count}/{total}</strong>
        <span className="hint mt-1 block">can make it</span>
      </div>
      <div className="suggestion-actions">
        <p className="hint">{suggestion.includesMe ? 'Includes your availability' : 'Outside your saved availability'}</p>
        {onConfirm && (
          <ConfirmAction title="Confirm meetup" action={action}
            onConfirm={() => onConfirm(suggestion.start, meetingSpot.get().trim() || null)}
            fields={<Field label="Location" name="meetingSpot" optional maxLength={200} value={meetingSpot.get()}
              onChange={(event) => meetingSpot.set(event.target.value)} />}
            description={`Set the meetup for ${meetupDate(suggestion.start)} at ${meetupHours(suggestion.start, suggestion.end)} Pacific?`}>
            Confirm this time
          </ConfirmAction>
        )}
      </div>
    </article>
  );
}

function ConfirmedMeetup({ path, meetup, start, meetingSpot }) {
  const end = new Date(Date.parse(start) + meetup.durationMinutes * 60_000).toISOString();
  const url = new URL(path, window.location.origin).href;
  return (
    <section className="panel best-suggestion">
      <p className="eyebrow">Confirmed time</p>
      <h2>{meetupDate(start)}</h2>
      <p className="subtitle mt-1">{meetupHours(start, end)} Pacific</p>
      {meetingSpot && <p className="mt-3 break-words">{meetingSpot}</p>}
      <div className="mt-4"><AddToCalendar title={meetup.title} start={start} end={end} meetingSpot={meetingSpot} url={url} /></div>
      <p className="hint mt-4">Share the meetup link through any channel.</p>
      <CopyLink label="Meetup link" url={url} />
    </section>
  );
}
