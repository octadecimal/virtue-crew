import { useHookstate } from '@hookstate/core';
import { CalendarDays, ChevronRight, Plus, X } from 'lucide-react';
import { useId } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { useAction, useResource } from './api.js';
import { availabilityEndDate, availabilityInput, availabilityWindow } from './availability.js';
import { addDays, dateRange, durationLabel, meetupDate, meetupHours, pacificInput, pacificInstants, pacificTimestamp } from './time.js';
import { Button, ConfirmAction, CopyLink, Feedback, Field, Intro, Loading, RequestError } from './ui.jsx';

export function Meetups() {
  const { api } = useOutletContext();
  const { data, error, refresh } = useResource('/meetups', api);

  return (
    <>
      <Intro eyebrow="Find time together" title="Meetups"
        summary="See what’s coming up and find a time that works for the crew." />
      <div className="mb-5 flex justify-end">
        <Link to="/meetups/new" className="button primary"><Plus size={16} aria-hidden="true" />New meetup</Link>
      </div>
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
  const form = useHookstate({ title: '', startDate: today, endDate: today, durationMinutes: '60' });
  const action = useAction();
  const navigate = useNavigate();

  function submit(event) {
    event.preventDefault();
    action.run(async () => {
      const { title, startDate, endDate, durationMinutes } = form.get({ noproxy: true });
      const { id } = await api('/meetups', {
        method: 'POST', body: { title: title.trim(), startDate, endDate, durationMinutes: Number(durationMinutes) },
      });
      navigate(`/meetups/${id}`, { replace: true });
    });
  }

  return (
    <>
      <Link to="/" className="back-link">← Meetups</Link>
      <Intro eyebrow="Make a plan" title="New meetup"
        summary="Choose a date range and a duration. The crew can add their availability once you create the meetup." />
      <form className="grid gap-4" onSubmit={submit}>
        <Field label="Title" name="title" required maxLength={120} value={form.title.get()}
          onChange={(event) => form.title.set(event.target.value)} />
        <div className="profile-fields">
          <Field label="Start date" name="startDate" type="date" required value={form.startDate.get()}
            onChange={(event) => {
              const start = event.target.value;
              form.startDate.set(start);
              if (start > form.endDate.get()) form.endDate.set(start);
            }} />
          <Field label="End date" name="endDate" type="date" min={form.startDate.get()} required
            value={form.endDate.get()} onChange={(event) => form.endDate.set(event.target.value)} />
        </div>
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
  const { data: meetup, error, refresh } = useResource(`/meetups/${encodeURIComponent(id)}`, api);
  const savedConfirmation = useHookstate(null);
  const confirm = useAction();
  const confirmed = savedConfirmation.get() || meetup?.confirmedStart;
  const isOrganizer = member.id === meetup?.organizerId;

  return (
    <>
      <Link to="/" className="back-link">← Meetups</Link>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!meetup && !error && <Loading />}
      {meetup && (
        <>
          <Intro eyebrow={confirmed ? 'Meetup confirmed' : 'Find time together'} title={meetup.title}
            summary={confirmed ? undefined : `Add the gaps around your shifts. We’ll find a good time to get together.`}>
            <div className="facts">
              <span className="fact">{dateRange(meetup.startDate, meetup.endDate)}</span>
              <span className="fact">{durationLabel(meetup.durationMinutes)} together</span>
              <span className="fact">{meetup.organizerName} is organizing</span>
            </div>
          </Intro>
          {confirmed ? (
            <ConfirmedMeetup id={id} meetup={meetup} start={confirmed} />
          ) : (
            <>
              <AvailabilityEditor meetup={meetup} api={api} onSave={refresh} />
              <section className="results" id="suggestions" aria-labelledby="results-title">
                <div className="section-heading">
                  <h2 id="results-title">Time together, found</h2>
                  <span className="hint">Full {durationLabel(meetup.durationMinutes)} overlaps</span>
                </div>
                <p className="response">
                  <span className="dot" aria-hidden="true" />
                  {meetup.responded} of {meetup.total} have shared availability · {meetup.total - meetup.responded} still to reply
                </p>
                {meetup.suggestions.length ? (
                  <div className="grid gap-2.5">
                    {meetup.suggestions.map((suggestion, index) => (
                      <Suggestion key={suggestion.start} suggestion={suggestion} first={index === 0}
                        total={meetup.total} action={confirm} onConfirm={isOrganizer ? () => confirm.run(async () => {
                          await api(`/meetups/${id}/confirm`, { method: 'POST', body: { start: suggestion.start } });
                          savedConfirmation.set(suggestion.start);
                          refresh();
                        }) : undefined} />
                    ))}
                  </div>
                ) : (
                  <p className="note">{meetup.responded
                    ? 'There isn’t a full window yet. Try adding a longer window or wait for more replies.'
                    : 'Suggestions will appear as soon as a crew member adds enough free time.'}</p>
                )}
                {meetup.suggestions.length > 0 && meetup.suggestions[0].count < meetup.total &&
                  <p className="hint mt-2.5">No time works for everyone yet. You can wait for more replies or use the best available option.</p>}
                <p className="hint mt-3">{isOrganizer
                  ? 'When you’re ready, confirm a time and share the meetup link.'
                  : `${meetup.organizerName} will confirm the meetup time.`}</p>
                <Feedback action={confirm} />
              </section>
            </>
          )}
          <footer className="footer">
            <strong>Only invited crew members can open a shared meetup link.</strong>
          </footer>
        </>
      )}
    </>
  );
}

function Suggestion({ suggestion, total, first, onConfirm, action }) {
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
          <ConfirmAction title="Confirm meetup" action={action} onConfirm={onConfirm}
            description={`Set the meetup for ${meetupDate(suggestion.start)} at ${meetupHours(suggestion.start, suggestion.end)} Pacific? This closes availability editing.`}>
            Confirm this time
          </ConfirmAction>
        )}
      </div>
    </article>
  );
}

function ConfirmedMeetup({ id, meetup, start }) {
  const end = new Date(Date.parse(start) + meetup.durationMinutes * 60_000).toISOString();
  return (
    <section className="panel best-suggestion">
      <p className="eyebrow">Confirmed time</p>
      <h2>{meetupDate(start)}</h2>
      <p className="subtitle mt-1">{meetupHours(start, end)} Pacific</p>
      <p className="hint mt-4">Share the meetup link through any channel.</p>
      <CopyLink label="Meetup link" url={new URL(`/meetups/${id}`, window.location.origin).href} />
    </section>
  );
}

let nextWindow = 0;

function AvailabilityEditor({ meetup, api, onSave }) {
  const rows = useHookstate(() => meetup.windows.map((window) => ({ ...availabilityInput(window), id: ++nextWindow })));
  const save = useAction();
  const endLimit = addDays(meetup.endDate, 1);

  function submit(event) {
    event.preventDefault();
    save.run(async () => {
      const windows = rows.get({ noproxy: true }).map((row, index) => {
        try {
          return availabilityWindow(row);
        } catch (error) {
          throw new Error(`Window ${index + 1}: ${error.message}`);
        }
      });
      await api(`/meetups/${meetup.id}/availability`, { method: 'PUT', body: { windows } });
      onSave();
    }, 'Availability saved.');
  }

  function addWindow() {
    const today = pacificInput(Date.now()).date;
    const date = today >= meetup.startDate && today <= meetup.endDate ? today : meetup.startDate;
    rows.set((current) => [
      ...current, { id: ++nextWindow, date, endDate: '', start: '', end: '', startInstant: '', endInstant: '' },
    ]);
  }

  return (
    <form onSubmit={submit}>
      <div className="section-heading"><h2>Your free time</h2><span className="hint">All times in Pacific time</span></div>
      <p className="hint mb-3 text-xs">Add as many windows as you like. You can change them anytime before the meetup is confirmed.</p>
      <div className="grid gap-2">
        {rows.map((row, index) => <WindowRow key={row.id.get()} row={row} index={index} meetup={meetup} endLimit={endLimit}
          disabled={save.pending} remove={() => rows.set((current) => current.filter((item) => item.id !== row.id.get()))} />)}
      </div>
      <Button variant="plain" disabled={save.pending} onClick={addWindow}><Plus size={15} aria-hidden="true" />Add another window</Button>
      <div className="form-actions availability-actions mt-1">
        <Button type="submit" disabled={save.pending}>Save &amp; find good times</Button>
        <p className="hint max-w-52">Your exact windows stay private. The group sees suggested times.</p>
      </div>
      <Feedback action={save} className="mb-4" />
    </form>
  );
}

function WindowRow({ row, index, meetup, endLimit, disabled, remove }) {
  const id = useId();
  const value = row.get({ noproxy: true });
  const endDate = availabilityEndDate(value);
  const startOptions = pacificInstants(value.date, value.start);
  const endOptions = pacificInstants(endDate, value.end);
  const showEndDate = Boolean(value.endDate || (value.start && value.end && value.end <= value.start));
  const changeStartDate = (event) => row.merge({ date: event.target.value, endDate: '', startInstant: '', endInstant: '' });
  const changeStartTime = (event) => row.merge({ start: event.target.value, startInstant: '', endInstant: '' });
  const changeEndTime = (event) => row.merge({ end: event.target.value, endInstant: '' });

  return (
    <fieldset className="panel window-row" disabled={disabled} aria-label={`Window ${index + 1}`}>
      <div className="window-date">
        <Field label="Date" type="date" required value={value.date} min={meetup.startDate} max={meetup.endDate}
          onChange={changeStartDate} />
      </div>
      <div className="window-start">
        <Field label="Start time" type="time" required value={value.start} onChange={changeStartTime} />
        {startOptions.length > 1 && <Occurrence id={`${id}-start`} label="Start time occurrence" options={startOptions}
          value={value.startInstant} onChange={(event) => row.startInstant.set(event.target.value)} />}
      </div>
      <div className="window-end">
        <Field label="End time" type="time" required value={value.end} onChange={changeEndTime} />
        {endOptions.length > 1 && <Occurrence id={`${id}-end`} label="End time occurrence" options={endOptions}
          value={value.endInstant} onChange={(event) => row.endInstant.set(event.target.value)} />}
      </div>
      <Button variant="icon" className="window-remove" onClick={remove} aria-label={`Remove window ${index + 1}`}>
        <X size={19} aria-hidden="true" />
      </Button>
      {showEndDate && <div className="col-span-full">
        <Field label="End date" type="date" required value={endDate} min={value.date} max={endLimit}
          onChange={(event) => row.merge({ endDate: event.target.value, endInstant: '' })} />
      </div>}
    </fieldset>
  );
}

function Occurrence({ id, label, options, value, onChange }) {
  return (
    <div className="field mt-2">
      <label htmlFor={id}>{label}</label>
      <select className="control" id={id} required value={options.includes(value) ? value : ''} onChange={onChange}>
        <option value="" disabled>Choose an occurrence</option>
        <option value={options[0]}>First occurrence</option>
        <option value={options[1]}>Second occurrence</option>
      </select>
    </div>
  );
}
