import { useHookstate, type Immutable, type State } from '@hookstate/core';
import { Lock, Plus, X } from 'lucide-react';
import { useId, useRef, useState, type ChangeEvent, type ChangeEventHandler, type ComponentPropsWithoutRef, type FormEvent } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useAction, useResource, type ApiRequest } from './api';
import type { AppContext } from './app-types';
import { availabilityEndDate, availabilityInput, availabilityWindow, daysOfWeek, displayDays, selectedOccurrence, weeklySummary } from './availability.ts';
import { deviceTimeZone, timeZoneOptions, zonedInput, zonedInstants } from './time.ts';
import { Button, Feedback, Field, Intro, Loading, RequestError } from './ui';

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
  const { api, member, setMember, crew } = useOutletContext<AppContext>();
  const { data, error, refresh } = useResource<Availability>('/me/availability', api);
  const save = useAction();

  return (
    <>
      <Intro title="My Free Time"
        summary="Set the hours you’re usually free and add extra windows for specific dates. Meetups use your saved hours to find times that work for the crew.">
        <div className="mt-4 flex items-start gap-3 rounded-xl border border-primary/25 bg-primary/10 px-4 py-3">
          <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
          <div>
            <h2>Your schedule is private</h2>
            <p className="mt-1 text-xs text-muted">No one else can see your saved hours.</p>
          </div>
        </div>
      </Intro>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && <FreeTimeEditor data={data} api={api} save={save} onZoneSave={(homeTimeZone) => {
        setMember({ ...member, homeTimeZone });
        crew.refresh();
      }} />}
    </>
  );
}

type FreeTimeEditorProps = {
  data: Availability; api: ApiRequest; save: ReturnType<typeof useAction>; formId?: string;
  onSave?: (hasFreeTime: boolean) => void | Promise<void>; onZoneSave?: (timeZone: string) => void;
};

export function FreeTimeEditor({ data, api, save, onSave, onZoneSave, formId }: FreeTimeEditorProps) {
  const { showSaveSuccess } = useOutletContext<AppContext>();
  // Keep an open draft in its original zone so travel cannot reinterpret unsaved hours.
  const [inputTimeZone] = useState(deviceTimeZone);
  const [homeTimeZone, setHomeTimeZone] = useState(data.homeTimeZone);
  const [zones] = useState(() => timeZoneOptions(data.homeTimeZone));
  const windows = useHookstate<TimeWindowRow[]>(() => data.windows.map((window) => ({ ...availabilityInput(window, inputTimeZone), id: ++nextRow })));
  const weekly = useHookstate<WeeklyRuleRow[]>(() => data.weekly.map((rule) => ({
    ...rule, id: ++nextRow, exceptions: rule.exceptions.map((change) => ({ ...change, id: ++nextRow })),
  })));
  const saved = useRef<{ windows: ReturnType<typeof windowsByTime>; weekly: string; homeTimeZone: string } | null>(null);
  if (!saved.current) saved.current = {
    windows: windowsByTime(data.windows), weekly: weeklySignature(data.weekly), homeTimeZone: data.homeTimeZone,
  };
  const baseline = useRef<string>();
  baseline.current ??= draftSignature(data.windows.map(window => availabilityInput(window, inputTimeZone)), data.weekly);
  const weeklyDraft = weekly.get({ noproxy: true });
  const draft = draftSignature(windows.get({ noproxy: true }), weeklyDraft);
  const zoneChanged = homeTimeZone !== saved.current.homeTimeZone;
  const editing = save.pending || baseline.current !== draft || zoneChanged;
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
      const current = { windows: windowsByTime(dates), weekly: weeklySignature(rules), homeTimeZone };
      const add = [...current.windows].filter(([key]) => !previous.windows.has(key)).map(([, window]) => window);
      const remove = [...previous.windows].filter(([key]) => !current.windows.has(key)).map(([, window]) => window);
      const weeklyChanged = current.weekly !== previous.weekly;
      if (!inSetup || add.length || remove.length || weeklyChanged || zoneChanged) {
        await api('/me/availability', { method: 'PATCH', body: {
          add, remove, weekly: weeklyChanged ? rules : undefined, ...(zoneChanged && { homeTimeZone }),
        } });
        saved.current = current;
        if (zoneChanged) onZoneSave?.(homeTimeZone);
      }
      baseline.current = draft;
      await onSave?.(rules.length > 0 || dates.some(({ end }) => Date.parse(end) > Date.now()));
      if (!inSetup) showSaveSuccess('Free time saved.');
    });
  }

  return (
    <form id={formId} className="grid gap-5" onSubmit={submit} data-release-editing={editing || undefined}>
      <section aria-labelledby="weekly-title">
        <div className="section-heading">
          <h2 id="weekly-title">Weekly Hours</h2>
          <span className="hint">Home time zone · {homeTimeZone}</span>
        </div>
        <div className="mb-3">
          <Field as="select" label="Home Time Zone" value={homeTimeZone} disabled={save.pending}
            onChange={(event) => setHomeTimeZone(event.target.value)}
            hint="Weekly hours stay in your home time zone while you travel. Saving a new zone keeps the hours you entered and changes when they occur. One-time windows keep their saved instants.">
            {zones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
          </Field>
        </div>
        <p className="hint mb-3">
          Free on Tuesday from 9–11 am and 6–8 pm? Add two weekly windows and select Tuesday in each.
        </p>
        <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Add weekly hours from a preset">
          {weeklyPresets.map(preset => <Button key={preset.label} variant="quiet" disabled={save.pending}
            onClick={() => addWeekly(preset)}><Plus size={15} aria-hidden="true" />{preset.label}</Button>)}
        </div>
        <div className="grid gap-2">
          {weekly.map((row, index) => <WeeklyRow key={row.id.get()} row={row} index={index}
            disabled={save.pending} remove={() => weekly.set((current) => current.filter((item) => item.id !== row.id.get()))} />)}
        </div>
        <Button variant="quiet" className="mt-3" disabled={save.pending} onClick={() => addWeekly()}>
          <Plus size={15} aria-hidden="true" />{weekly.length ? 'Add Another Time' : 'Add a Weekly Time'}
        </Button>
      </section>

      <section className="border-t border-border pt-5" aria-labelledby="one-time-title">
        <div className="section-heading"><h2 id="one-time-title">One-Time Windows</h2>
          <span className="hint">Device time zone · {inputTimeZone}</span></div>
        <p className="hint mb-3">Add as many dates and times as you like, such as this Saturday morning and next Wednesday evening. These times don’t repeat.</p>
        <div className="grid gap-2">
          {windows.map((row, index) => <WindowRow key={row.id.get()} row={row} index={index} disabled={save.pending} timeZone={inputTimeZone}
            remove={() => windows.set((current) => current.filter((item) => item.id !== row.id.get()))} />)}
        </div>
        <Button variant="quiet" className="mt-3" disabled={save.pending} onClick={() => windows.set((current) => [
          ...current, { id: ++nextRow, date: today, endDate: '', start: '', end: '', startInstant: '', endInstant: '', focus: true },
        ])}><Plus size={15} aria-hidden="true" />Add a Date and Time</Button>
      </section>

      <section className="panel" aria-labelledby="weekly-summary-title">
        <h2 id="weekly-summary-title">Weekly Schedule Summary</h2>
        <p className="hint mt-1">Usual hours in {homeTimeZone}. One-time changes are shown above.</p>
        {summary.length ? <dl className="mt-2 grid gap-1">
          {summary.map(({ day, times }) => <div key={day} className="flex flex-wrap gap-x-2">
            <dt className="font-semibold">{day}</dt>
            <dd>{times.join(', ')}</dd>
          </div>)}
        </dl> : <p className="hint mt-2">No weekly hours entered.</p>}
      </section>

      {!onSave && (
        <div>
          <div className="form-actions mt-0">
            <Button type="submit" disabled={save.pending}>{save.pending ? 'Saving…' : 'Save free time'}</Button>
          </div>
          <Feedback action={save} showPending={false} />
        </div>
      )}
    </form>
  );
}

function WeeklyRow({ row, index, disabled, remove }: RowControls & { row: State<WeeklyRuleRow>; disabled: boolean }) {
  const { days, start, end, focus } = row.get({ noproxy: true });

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
      </fieldset>
      <Button variant="icon" onClick={remove} aria-label={`Remove weekly window ${index + 1}`}>
        <X size={19} aria-hidden="true" />
      </Button>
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
          hint={endDate > value.date && isEarlierTime(value.start, value.end) ? overnightExplanation : undefined}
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
