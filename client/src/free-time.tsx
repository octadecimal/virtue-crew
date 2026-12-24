import { useHookstate, type Immutable, type State } from '@hookstate/core';
import { CalendarDays, CalendarOff, CalendarPlus, CalendarSync, Lock, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ChangeEvent, type ChangeEventHandler, type ComponentPropsWithoutRef, type FormEvent } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useAction, useResource, type ApiRequest } from './api';
import type { AppContext } from './app-types';
import { availabilityEndDate, availabilityInput, availabilityWindow, daysOfWeek, displayDays, selectedOccurrence, weeklyOverview, weeklySummary } from './availability.ts';
import { meetupDateTime, zonedInput, zonedInstants } from './time.ts';
import { Button, ConfirmAction, Feedback, Field, Intro, Loading, RequestError } from './ui';

const overnightExplanation = 'An earlier end time continues into the next day.';
type TimeWindow = { start: string; end: string };
type DateOverride = { date: string; start: string | null; end: string | null };
type WeeklyRule = TimeWindow & { days: number[]; exceptions: DateOverride[] };
export type Availability = { windows: TimeWindow[]; weekly: WeeklyRule[]; homeTimeZone: string };

type DateOverrideRow = DateOverride & { id: number };
type WeeklyRuleRow = Omit<WeeklyRule, 'exceptions'> & { id: number; exceptions: DateOverrideRow[]; focus?: boolean };
type TimeWindowRow = ReturnType<typeof availabilityInput> & { id: number; focus?: boolean };
const weeklyPresets = [
  { label: 'Weekday Evenings', days: [1, 2, 3, 4, 5], start: '18:00', end: '20:00' },
  { label: 'Weekend Mornings', days: [0, 6], start: '09:00', end: '11:00' },
];

type RowControls = { index: number; remove: () => void };

const isEarlierTime = (start: string | null, end: string | null) => Boolean(start && end && end < start);
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const windowsByTime = (windows: TimeWindow[]) => new Map(windows.map((window) => [`${window.start}/${window.end}`, window]));
const weeklySignature = (rules: Immutable<WeeklyRule[]>) => JSON.stringify(rules, ['days', 'start', 'end', 'exceptions', 'date']);
const draftSignature = (windows: Immutable<ReturnType<typeof availabilityInput>[]>, weekly: Immutable<WeeklyRule[]>) =>
  JSON.stringify([windows, weekly], ['date', 'endDate', 'start', 'end', 'startInstant', 'endInstant', 'days', 'exceptions']);
let nextRow = 0;

export function FreeTime() {
  const { api, member } = useOutletContext<AppContext>();

  return (
    <>
      <Intro title="My Free Time"
        summary="Set the hours you’re usually free and add extra windows for specific dates. Meetups use your saved hours to find times that work for the crew.">
        <p className="hint mt-3 flex items-start gap-2">
          <Lock size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-primary" />
          <span>Your schedule is private. No one else can see your saved hours.</span>
        </p>
      </Intro>
      <SavedFreeTime api={api} key={member.homeTimeZone} />
    </>
  );
}

function SavedFreeTime({ api }: { api: ApiRequest }) {
  const { data, error, refresh } = useResource<Availability>('/me/availability', api);
  const save = useAction();
  return <>
    {error && <RequestError onRetry={refresh}>{error}</RequestError>}
    {!data && !error && <Loading />}
    {data && <FreeTimeEditor data={data} api={api} save={save} />}
  </>;
}

type FreeTimeEditorProps = {
  data: Availability; api: ApiRequest; save: ReturnType<typeof useAction>; formId?: string;
  onSave?: (hasFreeTime: boolean) => void | Promise<void>;
};

export function FreeTimeEditor({ data, api, save, onSave, formId }: FreeTimeEditorProps) {
  const templatesId = useId();
  const generatedFormId = useId();
  const editorFormId = formId ?? generatedFormId;
  const { showSaveSuccess } = useOutletContext<AppContext>();
  // Keep an open draft in its original zone so travel cannot reinterpret unsaved hours.
  const [inputTimeZone] = useState(data.homeTimeZone);
  const windows = useHookstate<TimeWindowRow[]>(() => data.windows.map((window) => ({ ...availabilityInput(window, inputTimeZone), id: ++nextRow })));
  const weekly = useHookstate<WeeklyRuleRow[]>(() => data.weekly.map((rule) => ({
    ...rule, id: ++nextRow, exceptions: rule.exceptions.map((change) => ({ ...change, id: ++nextRow })),
  })));
  const saved = useRef<{ windows: ReturnType<typeof windowsByTime>; weekly: string } | null>(null);
  if (!saved.current) saved.current = {
    windows: windowsByTime(data.windows), weekly: weeklySignature(data.weekly),
  };
  const baseline = useRef<string>();
  baseline.current ??= draftSignature(data.windows.map(window => availabilityInput(window, inputTimeZone)), data.weekly);
  const weeklyDraft = weekly.get({ noproxy: true });
  const draft = draftSignature(windows.get({ noproxy: true }), weeklyDraft);
  const editing = save.pending || baseline.current !== draft;
  const today = zonedInput(Date.now(), inputTimeZone).date;
  const inSetup = Boolean(onSave);
  const summary = weeklySummary(weeklyDraft);

  function addWeekly({ days, start, end }: Pick<WeeklyRule, 'days' | 'start' | 'end'> = { days: [], start: '', end: '' }) {
    weekly.set(current => [...current, { id: ++nextRow, days: [...days], start, end, exceptions: [], focus: true }]);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    const previous = saved.current;
    event.preventDefault();
    if (!previous) return;
    save.run(async () => {
      const dates = windows.get({ noproxy: true }).map((row, index) => {
        try {
          return availabilityWindow(row, inputTimeZone);
        } catch (error) {
          throw new Error(`Window ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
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
      const add = [...current.windows].filter(([key]) => !previous.windows.has(key)).map(([, window]) => window);
      const remove = [...previous.windows].filter(([key]) => !current.windows.has(key)).map(([, window]) => window);
      const weeklyChanged = current.weekly !== previous.weekly;
      if (!inSetup || add.length || remove.length || weeklyChanged) {
        await api('/me/availability', { method: 'PATCH', body: {
          add, remove, weekly: weeklyChanged ? rules : undefined,
        } });
        saved.current = current;
      }
      baseline.current = draft;
      await onSave?.(rules.length > 0 || dates.some(({ end }) => Date.parse(end) > Date.now()));
      if (!inSetup) showSaveSuccess('Free time saved.');
    });
  }

  const overview = (
    <section className="panel detail-panel" aria-labelledby="weekly-summary-title">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id="weekly-summary-title" className="flex items-center gap-2">
          <CalendarDays size={19} className="text-primary" aria-hidden="true" />Weekly Schedule Summary
        </h2>
        {!inSetup && <span className="hint">{inputTimeZone}</span>}
      </div>
      {!inSetup && <div className="week-overview" aria-hidden="true">
        <div className="week-overview-axis"><span>12 am</span><span>Noon</span><span>12 am</span></div>
        {weeklyOverview(weeklyDraft).map(({ day, slots }) => <div key={day}>
          <span>{day.slice(0, 3)}</span>
          <div className="week-overview-track">
            {slots.map(({ from, until }, index) => <span key={index} className="week-overview-slot"
              style={{ top: `${from / 14.4}%`, height: `${(until - from) / 14.4}%` }} />)}
          </div>
        </div>)}
      </div>}
      {summary.length ? <table className="mt-2 w-full border-collapse">
        <thead className="sr-only"><tr><th scope="col">Day</th><th scope="col">Start</th><th scope="col">End</th></tr></thead>
        {summary.map(({ day, times }) => <tbody key={day} className="border-b border-border last:border-0">
          {times.map(({ start, end, overnight }, index) => <tr key={`${start}/${end}:${index}`}>
            {index === 0 && <th scope="rowgroup" rowSpan={times.length} className="py-2 pr-3 text-left font-semibold">{day}</th>}
            <td className="py-2 pr-3 text-base tabular-nums">{start}</td>
            <td className="py-2 text-base tabular-nums">{end}{overnight && <span className="text-sm text-muted"> (next day)</span>}</td>
          </tr>)}
        </tbody>)}
      </table> : <p className="empty-state mt-3">No weekly hours entered. Add a time under {inSetup ? 'Every Week' : 'Usual Week'} to see it here.</p>}
    </section>
  );

  return (
    <div className="grid gap-[24px]">
      <form id={editorFormId} className="contents" onSubmit={submit} data-release-editing={editing || undefined}>
        {!inSetup && overview}
        <section className="panel detail-panel" aria-labelledby="weekly-title">
          <div className="section-heading">
            <h2 id="weekly-title" className="flex items-center gap-2">
              <CalendarSync size={19} className="text-primary" aria-hidden="true" />{inSetup ? 'Every Week' : 'Usual Week'}
            </h2>
          </div>
          <p className="hint mb-3">
            {inSetup ? 'The same hours, repeating. ' : 'Add times that repeat each week. '}
            Free on Tuesday from 9–11 am and 6–8 pm? Add two weekly windows and select Tuesday in each.
          </p>
          <div className="mb-3" role="group" aria-labelledby={templatesId}>
            <p id={templatesId} className="hint mb-2">Templates</p>
            <div className="flex flex-wrap gap-2">
              {weeklyPresets.map(preset => <Button key={preset.label} variant="quiet"
                className="border-border bg-transparent px-3 font-normal text-muted" disabled={save.pending}
                onClick={() => addWeekly(preset)}><Plus size={15} aria-hidden="true" />{preset.label}</Button>)}
            </div>
            <p className="hint mt-2">Add a starting point, then adjust the days and times.</p>
          </div>
          <div className="grid">
            {weekly.map((row, index) => <WeeklyRow key={row.id.get()} row={row} index={index}
              disabled={save.pending} remove={() => weekly.set((current) => current.filter((item) => item.id !== row.id.get()))} />)}
          </div>
          <Button variant="quiet" className="mt-3" disabled={save.pending} onClick={() => addWeekly()}>
            <Plus size={15} aria-hidden="true" />{weekly.length ? 'Add Another Time' : 'Add a Weekly Time'}
          </Button>
        </section>

        <section className="panel detail-panel" aria-labelledby="one-time-title">
          <div className="section-heading">
            <h2 id="one-time-title" className="flex items-center gap-2">
              <CalendarPlus size={19} className="text-primary" aria-hidden="true" />{inSetup ? 'Just One Day' : 'Specific Dates'}
            </h2>
          </div>
          <p className="hint mb-3">{inSetup ? 'Like this Saturday afternoon.' : 'Add an opening for a particular date.'}</p>
          <div className="grid">
            {windows.map((row, index) => <WindowRow key={row.id.get()} row={row} index={index} disabled={save.pending} timeZone={inputTimeZone}
              remove={() => windows.set((current) => current.filter((item) => item.id !== row.id.get()))} />)}
          </div>
          <Button variant="quiet" className="mt-3" disabled={save.pending} onClick={() => windows.set((current) => [
            ...current, { id: ++nextRow, date: today, endDate: '', start: '', end: '', startInstant: '', endInstant: '', focus: true },
          ])}><Plus size={15} aria-hidden="true" />Add a Date and Time</Button>
        </section>

        {inSetup && overview}
      </form>

      {!inSetup && <OneTimeExceptions api={api} timeZone={inputTimeZone} />}

      {!onSave && (
        <div>
          <div className="form-actions mt-0">
            <Button type="submit" form={editorFormId} className="w-full" disabled={save.pending} pending={save.pending}>Save free time</Button>
          </div>
          <Feedback action={save} />
        </div>
      )}
    </div>
  );
}

type AvailabilityException = TimeWindow & { id: number };

function OneTimeExceptions({ api, timeZone }: { api: ApiRequest; timeZone: string }) {
  const { data, error, refresh, refreshing } = useResource<AvailabilityException[]>('/me/availability-exceptions', api);
  const action = useAction();
  const { showSaveSuccess } = useOutletContext<AppContext>();
  const [adding, setAdding] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [draft, setDraft] = useState({ date: '', endDate: '', start: '', end: '', startInstant: '', endInstant: '' });
  const occurrenceId = useId();
  const titleId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const startOptions = zonedInstants(draft.date, draft.start, timeZone);
  const endOptions = zonedInstants(draft.endDate, draft.end, timeZone);
  const pending = action.pending || refreshing || Boolean(error);
  const entries = data?.filter(entry => Date.parse(entry.end) > now) ?? [];

  useEffect(() => {
    const check = () => { setNow(Date.now()); refresh(); };
    const earliest = data?.reduce((end, entry) => Date.parse(entry.end) > Date.now()
      ? Math.min(end, Date.parse(entry.end)) : end, Infinity) ?? Infinity;
    const timer = window.setTimeout(check, Math.max(100, Math.min(60_000, earliest - Date.now())));
    window.addEventListener('focus', check);
    return () => { window.clearTimeout(timer); window.removeEventListener('focus', check); };
  }, [data, now, refresh]);

  useEffect(() => {
    if (!adding && !pending && returnFocus.current) {
      addButton.current?.focus();
      returnFocus.current = false;
    }
  }, [adding, pending]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    void action.run(async () => {
      const window = availabilityWindow(draft, timeZone);
      if (Date.parse(window.end) <= Date.now()) throw new Error('Choose an exception that has not ended.');
      await api('/me/availability-exceptions', { method: 'POST', body: window });
      returnFocus.current = true;
      setAdding(false);
      setDraft({ date: '', endDate: '', start: '', end: '', startInstant: '', endInstant: '' });
      refresh();
      showSaveSuccess('Exception added.');
    });
  }

  const format = (instant: string) => meetupDateTime(instant, { timeZone, planningTimeZone: timeZone });

  return <section className="panel detail-panel" aria-labelledby={titleId}>
    <div className="section-heading"><h2 id={titleId} className="flex items-center gap-2">
      <CalendarOff size={19} className="text-primary" aria-hidden="true" />One-time Exceptions
    </h2></div>
    <p className="hint">Mark time you won’t be available, like a vacation. These exceptions override your usual week and specific dates.</p>
    <p className="hint mt-2">{timeZone} · Exceptions are saved immediately and removed after they end.</p>
    {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
    {!data && !error && <Loading />}
    {data && <>
      {entries.length ? <ul className="mt-3 divide-y divide-border">
        {entries.map(entry => <li key={entry.id} className="flex items-center justify-between gap-3 py-3">
          <span className="min-w-0 text-base tabular-nums">{format(entry.start)} – {format(entry.end)}</span>
          <ConfirmAction variant="icon" title="Delete this exception?" confirmLabel="Delete exception"
            description="This time will be available again according to your usual week and specific dates."
            triggerLabel={`Delete exception ${format(entry.start)} to ${format(entry.end)}`} disabled={pending}
            action={action} onConfirm={() => { void action.run(async () => {
              await api(`/me/availability-exceptions/${entry.id}`, { method: 'DELETE' });
              refresh();
              showSaveSuccess('Exception deleted.');
            }); }}><Trash2 size={18} aria-hidden="true" /></ConfirmAction>
        </li>)}
      </ul> : <p className="hint mt-4">No upcoming exceptions.</p>}
      {adding ? <form className="mt-4 grid gap-4 border-t border-border pt-4" onSubmit={submit} data-release-editing>
        <fieldset disabled={action.pending} className="grid gap-4 sm:grid-cols-2">
          <div className="grid content-start gap-3">
            <Field label="Start date" type="date" required autoFocus value={draft.date}
              onChange={event => setDraft(current => ({ ...current, date: event.target.value, startInstant: '' }))} />
            <Field label="Start time" type="time" required value={draft.start}
              onChange={event => setDraft(current => ({ ...current, start: event.target.value, startInstant: '' }))} />
            {startOptions.length > 1 && <Occurrence id={`${occurrenceId}-start`} label="Start time occurrence" options={startOptions}
              value={draft.startInstant} onChange={event => setDraft(current => ({ ...current, startInstant: event.target.value }))} />}
          </div>
          <div className="grid content-start gap-3">
            <Field label="End date" type="date" required min={draft.date} value={draft.endDate}
              onChange={event => setDraft(current => ({ ...current, endDate: event.target.value, endInstant: '' }))} />
            <Field label="End time" type="time" required value={draft.end}
              onChange={event => setDraft(current => ({ ...current, end: event.target.value, endInstant: '' }))} />
            {endOptions.length > 1 && <Occurrence id={`${occurrenceId}-end`} label="End time occurrence" options={endOptions}
              value={draft.endInstant} onChange={event => setDraft(current => ({ ...current, endInstant: event.target.value }))} />}
          </div>
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending} pending={action.pending}>Save exception</Button>
          <Button variant="quiet" disabled={action.pending} onClick={() => {
            returnFocus.current = true; setAdding(false); action.clear();
          }}>Cancel</Button>
        </div>
      </form> : <Button ref={addButton} variant="quiet" className="mt-3" disabled={pending} onClick={() => {
        const date = zonedInput(Date.now(), timeZone).date;
        setDraft(current => ({ ...current, date: current.date || date, endDate: current.endDate || date }));
        setAdding(true);
        action.clear();
      }}><Plus size={15} aria-hidden="true" />Add an Exception</Button>}
    </>}
    <Feedback action={action} />
  </section>;
}

function WeeklyRow({ row, index, disabled, remove }: RowControls & { row: State<WeeklyRuleRow>; disabled: boolean }) {
  const { days, start, end, focus } = row.get({ noproxy: true });

  return (
    <fieldset className="weekly-row" disabled={disabled} aria-label={`Weekly window ${index + 1}`}>
      <div className="availability-window-heading">
        <h3>Weekly window {index + 1}</h3>
        <Button variant="icon" onClick={remove} aria-label={`Remove weekly window ${index + 1}`}>
          <X size={19} aria-hidden="true" />
        </Button>
      </div>
      <fieldset className="min-w-0">
        <legend className="hint font-semibold mb-2">Days of week</legend>
        <div className="weekday-options">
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
      </fieldset>
      <div className="weekly-hours">
        <Field label="From" type="time" required value={start} onChange={(event) => row.start.set(event.target.value)} />
        <Field label="Until" type="time" required value={end}
          hint={isEarlierTime(start, end) ? overnightExplanation : undefined}
          onChange={(event) => row.end.set(event.target.value)} />
      </div>
      {row.exceptions.length > 0 && <div className="col-span-full grid gap-2 border-t border-border pt-1">
        {row.exceptions.map((change, index) => (
          <DateChange key={change.id.get()} change={change} index={index}
            remove={() => row.exceptions.set((current) => current.filter((item) => item.id !== change.id.get()))} />
        ))}
      </div>}
    </fieldset>
  );
}

function DateChange({ change, index, remove }: RowControls & { change: State<DateOverrideRow> }) {
  const { date, start, end } = change.get({ noproxy: true });
  const replace = start !== null;
  return (
    <fieldset className="date-change" aria-label={`Date change ${index + 1}`}>
      <Field label="Date" type="date" required value={date}
        onChange={(event) => change.date.set(event.target.value)} />
      <Field as="select" label="Change" value={replace ? 'replace' : 'skip'}
        onChange={(event) => {
          const time = event.target.value === 'replace' ? '' : null;
          change.merge({ start: time, end: time });
        }}>
        <option value="skip">Skip this date</option>
        <option value="replace">Replace hours</option>
      </Field>
      <Button variant="icon" className="window-remove" onClick={remove} aria-label={`Remove date change ${index + 1}`}>
        <X size={19} aria-hidden="true" />
      </Button>
      {replace && <div className="replacement-hours">
        <Field label="From" type="time" required value={start} onChange={(event) => change.start.set(event.target.value)} />
        <Field label="Until" type="time" required value={end ?? ''}
          hint={isEarlierTime(start, end) ? overnightExplanation : undefined}
          onChange={(event) => change.end.set(event.target.value)} />
      </div>}
    </fieldset>
  );
}

function WindowRow({ row, index, disabled, remove, timeZone }: RowControls & { row: State<TimeWindowRow>; disabled: boolean; timeZone: string }) {
  const id = useId();
  const value = row.get({ noproxy: true });
  const endDate = availabilityEndDate(value);
  const startOptions = zonedInstants(value.date, value.start, timeZone);
  const endOptions = zonedInstants(endDate, value.end, timeZone);
  const showEndDate = Boolean(value.endDate || (value.start && value.end && value.end <= value.start));
  const changeStartDate = (event: ChangeEvent<HTMLInputElement>) => row.merge({ date: event.target.value, endDate: '', startInstant: '', endInstant: '' });
  const changeStartTime = (event: ChangeEvent<HTMLInputElement>) => row.merge({ start: event.target.value, startInstant: '', endInstant: '' });
  const changeEndTime = (event: ChangeEvent<HTMLInputElement>) => row.merge({ end: event.target.value, endInstant: '' });

  return (
    <fieldset className="window-row" disabled={disabled} aria-label={`Window ${index + 1}`}>
      <div className="availability-window-heading">
        <h3>Date window {index + 1}</h3>
        <Button variant="icon" onClick={remove} aria-label={`Remove window ${index + 1}`}>
          <X size={19} aria-hidden="true" />
        </Button>
      </div>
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
          hint={endDate > value.date && isEarlierTime(value.start, value.end) ? overnightExplanation : undefined}
          onChange={changeEndTime} />
        {endOptions.length > 1 && <Occurrence id={`${id}-end`} label="End time occurrence" options={endOptions}
          value={value.endInstant} onChange={(event) => row.endInstant.set(event.target.value)} />}
      </div>
      {showEndDate && <div className="col-span-full">
        <Field label="End date" type="date" required value={endDate} min={value.date}
          onChange={(event) => row.merge({ endDate: event.target.value, endInstant: '' })} />
      </div>}
    </fieldset>
  );
}

function Occurrence({ id, label, options, value, onChange }: {
  id: string; label: string; options: readonly string[]; value: string; onChange: ChangeEventHandler<HTMLSelectElement>;
}) {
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
