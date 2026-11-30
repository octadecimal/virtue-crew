import { useHookstate } from '@hookstate/core';
import { Plus, X } from 'lucide-react';
import { useId, useRef } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useAction, useResource } from './api.js';
import { availabilityEndDate, availabilityInput, availabilityWindow, selectedOccurrence } from './availability.js';
import { addDays, pacificInput, pacificInstants } from './time.js';
import { Button, Feedback, Field, Intro, Loading, RequestError } from './ui.jsx';

const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekdays = [1, 2, 3, 4, 5];
const displayDays = [...weekdays, 6, 0];
const overnightExplanation = 'An earlier end time continues into the next day.';
const isEarlierTime = (start, end) => Boolean(start && end && end < start);
const weekdayOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const windowsByTime = (windows) => new Map(windows.map((window) => [`${window.start}/${window.end}`, window]));
const weeklySignature = (rules) => JSON.stringify(rules, ['days', 'start', 'end', 'exceptions', 'date']);
let nextRow = 0;

export function FreeTime() {
  const { api } = useOutletContext();
  const { data, error, refresh } = useResource('/me/availability', api);
  const save = useAction();

  return (
    <>
      <Intro title="My Free Time"
        summary="Set the hours you’re usually free and add extra windows for specific dates. Meetups use your saved hours to find times that work for the crew." />
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && <FreeTimeEditor data={data} api={api} save={save} />}
    </>
  );
}

export function FreeTimeEditor({ data, api, save, onSave, formId }) {
  const windows = useHookstate(() => data.windows.map((window) => ({ ...availabilityInput(window), id: ++nextRow })));
  const weekly = useHookstate(() => data.weekly.map((rule) => ({
    ...rule, id: ++nextRow, exceptions: rule.exceptions.map((change) => ({ ...change, id: ++nextRow })),
  })));
  const saved = useRef(null);
  if (!saved.current) saved.current = { windows: windowsByTime(data.windows), weekly: weeklySignature(data.weekly) };
  const today = pacificInput(Date.now()).date;
  const inSetup = Boolean(onSave);

  function submit(event) {
    event.preventDefault();
    save.run(async () => {
      const dates = windows.get({ noproxy: true }).map((row, index) => {
        try {
          return availabilityWindow(row);
        } catch (error) {
          throw new Error(`Window ${index + 1}: ${error.message}`);
        }
      });
      const rules = weekly.get({ noproxy: true }).map(({ days, start, end, exceptions }, index) => {
        if (!days.length) throw new Error(`Choose at least one day for weekly window ${index + 1}.`);
        if (start === end) throw new Error(`Weekly window ${index + 1} needs different start and end times.`);
        return {
          days, start, end,
          exceptions: exceptions.map(({ date, start, end }) => {
            if (!days.includes(weekdayOf(date))) {
              throw new Error(`The date change on ${date} must fall on a selected day in weekly window ${index + 1}.`);
            }
            if (start !== null && start === end) throw new Error(`The replacement on ${date} needs different start and end times.`);
            return { date, start, end };
          }),
        };
      });
      const current = { windows: windowsByTime(dates), weekly: weeklySignature(rules) };
      const add = [...current.windows].filter(([key]) => !saved.current.windows.has(key)).map(([, window]) => window);
      const remove = [...saved.current.windows].filter(([key]) => !current.windows.has(key)).map(([, window]) => window);
      const weeklyChanged = current.weekly !== saved.current.weekly;
      if (add.length || remove.length || weeklyChanged) {
        await api('/me/availability', { method: 'PATCH', body: { add, remove, weekly: weeklyChanged ? rules : undefined } });
        saved.current = current;
      }
      await onSave?.(rules.length > 0 || dates.some(({ end }) => Date.parse(end) > Date.now()));
    }, onSave ? '' : 'Free time saved.');
  }

  return (
    <form id={formId} className="grid gap-5" onSubmit={submit}>
      <section aria-labelledby="weekly-title">
        <div className="section-heading"><h2 id="weekly-title">{inSetup ? "Your usual weekly schedule" : "Weekly hours"}</h2><span className="hint">Pacific time</span></div>
        <p className="hint mb-3">{inSetup
          ? 'Add the times you’re free each week, like weekday evenings and weekend mornings. You can add more than one time per day.'
          : 'Use the same hours on one or more days. ' + overnightExplanation}</p>
        <div className="grid gap-2">
          {weekly.map((row, index) => <WeeklyRow key={row.id.get()} row={row} index={index} today={today} inSetup={inSetup}
            disabled={save.pending} remove={() => weekly.set((current) => current.filter((item) => item.id !== row.id.get()))} />)}
        </div>
        <Button variant="plain" disabled={save.pending} onClick={() => weekly.set((current) => [
          ...current, { id: ++nextRow, days: [], start: '', end: '', exceptions: [], focus: true },
        ])}><Plus size={15} aria-hidden="true" />{inSetup ? "Add weekly hours" : "Add weekly window"}</Button>
      </section>

      <section className="border-t border-border pt-5" aria-labelledby="one-time-title">
        <div className="section-heading"><h2 id="one-time-title">{onSave ? "Just one day" : "One-time windows"}</h2><span className="hint">Pacific time</span></div>
        <p className="hint mb-3">{inSetup
          ? 'Add as many dates and times as you like, such as this Saturday morning and next Wednesday evening. These times don’t repeat.'
          : 'Add extra free time on specific dates.'}</p>
        <div className="grid gap-2">
          {windows.map((row, index) => <WindowRow key={row.id.get()} row={row} index={index} disabled={save.pending} inSetup={inSetup}
            remove={() => windows.set((current) => current.filter((item) => item.id !== row.id.get()))} />)}
        </div>
        <Button variant="plain" disabled={save.pending} onClick={() => windows.set((current) => [
          ...current, { id: ++nextRow, date: today, endDate: '', start: '', end: '', startInstant: '', endInstant: '', focus: true },
        ])}><Plus size={15} aria-hidden="true" />{inSetup ? "Add a one-time date" : "Add a window"}</Button>
      </section>

      {!onSave && (
        <div>
          <div className="form-actions mt-0">
            <Button type="submit" disabled={save.pending}>Save free time</Button>
            <p className="hint">Your exact hours stay private. The crew sees suggested times.</p>
          </div>
          <Feedback action={save} />
        </div>
      )}
    </form>
  );
}

function Select({ label, children, ...props }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select className="control" {...props}>{children}</select>
    </label>
  );
}

function WeeklyRow({ row, index, today, disabled, remove, inSetup }) {
  const { days, start, end, focus } = row.get({ noproxy: true });

  function addDateChange() {
    row.exceptions.set((current) => {
      let date = today;
      while (!days.includes(weekdayOf(date)) || current.some((change) => change.date === date)) {
        date = addDays(date, 1);
      }
      return [...current, { id: ++nextRow, date, start: null, end: null, focus: true }];
    });
  }

  return (
    <fieldset className="panel weekly-row" disabled={disabled} aria-label={`Weekly window ${index + 1}`}>
      <fieldset className="min-w-0">
        <legend className="hint font-semibold mb-1">Days of week</legend>
        <div className="flex flex-wrap gap-1.5">
          {displayDays.map((day) => (
            <label className="weekday-option" key={day}>
              <input type="checkbox" aria-label={daysOfWeek[day]} checked={days.includes(day)} autoFocus={focus && day === 1}
                onChange={(event) => row.days.set(event.target.checked
                  ? [...days, day].sort((first, second) => first - second)
                  : days.filter((selected) => selected !== day))} />
              {daysOfWeek[day].slice(0, 3)}
            </label>
          ))}
        </div>
        <Button variant="plain" onClick={() => row.days.set(weekdays)}>Weekdays</Button>
      </fieldset>
      <Button variant="icon" onClick={remove} aria-label={`Remove weekly window ${index + 1}`}>
        <X size={19} aria-hidden="true" />
      </Button>
      <div className="weekly-hours">
        <Field label="Start time" type="time" required value={start} onChange={(event) => row.start.set(event.target.value)} />
        <Field label="End time" type="time" required value={end}
          hint={inSetup && isEarlierTime(start, end) ? overnightExplanation : undefined}
          onChange={(event) => row.end.set(event.target.value)} />
      </div>
      <div className="col-span-full grid gap-2 border-t border-border pt-1">
        {row.exceptions.map((change, index) => (
          <DateChange key={change.id.get()} change={change} index={index} inSetup={inSetup}
            remove={() => row.exceptions.set((current) => current.filter((item) => item.id !== change.id.get()))} />
        ))}
        <Button className="justify-self-start" variant="plain" disabled={!days.length} onClick={addDateChange}>Change one date</Button>
      </div>
    </fieldset>
  );
}

function DateChange({ change, index, remove, inSetup }) {
  const { date, start, end, focus } = change.get({ noproxy: true });
  const replace = start !== null;
  return (
    <fieldset className="date-change" aria-label={`Date change ${index + 1}`}>
      <Field label="Date" type="date" required value={date} autoFocus={focus}
        onChange={(event) => change.date.set(event.target.value)} />
      <Select label="Change" value={replace ? 'replace' : 'skip'}
        onChange={(event) => {
          const time = event.target.value === 'replace' ? '' : null;
          change.merge({ start: time, end: time });
        }}>
        <option value="skip">Skip this date</option>
        <option value="replace">Replace hours</option>
      </Select>
      <Button variant="icon" className="window-remove" onClick={remove} aria-label={`Remove date change ${index + 1}`}>
        <X size={19} aria-hidden="true" />
      </Button>
      {replace && <div className="replacement-hours">
        <Field label="Start time" type="time" required value={start} onChange={(event) => change.start.set(event.target.value)} />
        <Field label="End time" type="time" required value={end}
          hint={inSetup && isEarlierTime(start, end) ? overnightExplanation : undefined}
          onChange={(event) => change.end.set(event.target.value)} />
      </div>}
    </fieldset>
  );
}

function WindowRow({ row, index, disabled, remove, inSetup }) {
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
        <Field label="Date" type="date" required value={value.date} autoFocus={value.focus} onChange={changeStartDate} />
      </div>
      <div className="window-start">
        <Field label="From" type="time" required value={value.start} onChange={changeStartTime} />
        {startOptions.length > 1 && <Occurrence id={`${id}-start`} label="Start time occurrence" options={startOptions}
          value={value.startInstant} onChange={(event) => row.startInstant.set(event.target.value)} />}
      </div>
      <div className="window-end">
        <Field label="Until" type="time" required value={value.end}
          hint={inSetup && endDate > value.date && isEarlierTime(value.start, value.end) ? overnightExplanation : undefined}
          onChange={changeEndTime} />
        {endOptions.length > 1 && <Occurrence id={`${id}-end`} label="End time occurrence" options={endOptions}
          value={value.endInstant} onChange={(event) => row.endInstant.set(event.target.value)} />}
      </div>
      <Button variant="icon" className="window-remove" onClick={remove} aria-label={`Remove window ${index + 1}`}>
        <X size={19} aria-hidden="true" />
      </Button>
      {showEndDate && <div className="col-span-full">
        <Field label="End date" type="date" required value={endDate} min={value.date}
          onChange={(event) => row.merge({ endDate: event.target.value, endInstant: '' })} />
      </div>}
    </fieldset>
  );
}

function Occurrence({ id, label, options, value, onChange }) {
  return (
    <div className="field mt-2">
      <label htmlFor={id}>{label}</label>
      <select className="control" id={id} required value={selectedOccurrence(options, value) ?? ''} onChange={onChange}>
        <option value="" disabled>Choose an occurrence</option>
        <option value={options[0]}>First occurrence</option>
        <option value={options[1]}>Second occurrence</option>
      </select>
    </div>
  );
}
