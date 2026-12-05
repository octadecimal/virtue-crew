import { addDays, deviceTimeZone, zonedInput, zonedInstants } from './time.ts';

interface AvailabilityDateInput {
  date: string;
  endDate?: string;
  start: string;
  end: string;
}

interface AvailabilityInput extends AvailabilityDateInput {
  startInstant?: string;
  endInstant?: string;
}

export function availabilityEndDate({ date, endDate, start, end }: AvailabilityDateInput) {
  if (endDate) return endDate;
  return date && start && end && end < start ? addDays(date, 1) : date;
}

export function availabilityInput(window: { start: string | number | Date; end: string | number | Date }, timeZone = deviceTimeZone()) {
  const start = zonedInput(window.start, timeZone);
  const end = zonedInput(window.end, timeZone);
  const input = { date: start.date, start: start.time, end: end.time };
  return {
    ...input,
    endDate: availabilityEndDate(input) === end.date ? '' : end.date,
    startInstant: new Date(window.start).toISOString(),
    endInstant: new Date(window.end).toISOString(),
  };
}

function chooseInstant(date: string, time: string, timeZone: string, selection?: string) {
  const options = zonedInstants(date, time, timeZone);
  if (!options.length) throw new Error(`Choose a valid local time in ${timeZone}. The clock can skip times when it changes.`);
  if (selection && selectedOccurrence(options, selection)) return selection;
  if (options.length === 1) return options[0];
  throw new Error('Choose the first or second occurrence of each repeated time.');
}

export function selectedOccurrence(options: readonly string[], selection?: string) {
  const instant = Date.parse(selection ?? '');
  return options.find((option) => {
    const offset = instant - Date.parse(option);
    return offset >= 0 && offset < 60_000;
  });
}

export function availabilityWindow(input: AvailabilityInput, timeZone = deviceTimeZone()) {
  const start = chooseInstant(input.date, input.start, timeZone, input.startInstant);
  const end = chooseInstant(availabilityEndDate(input), input.end, timeZone, input.endInstant);
  if (end <= start) throw new Error('The end of a window must be after its start.');
  return { start, end };
}

export const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const displayDays = [1, 2, 3, 4, 5, 6, 0];
const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
const timeOfDay = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const formatTime = (time: string) => clock.format(new Date('2000-01-01T' + time + ':00Z'));

type WeeklyHours = { days: readonly number[]; start: string; end: string };
const completeHours = ({ start, end }: WeeklyHours) => timeOfDay.test(start) && timeOfDay.test(end) && start !== end;

export function weeklyOverview(rules: readonly WeeklyHours[]) {
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const week = daysOfWeek.map((): { from: number; until: number }[] => []);
  for (const { days, start, end } of rules.filter(completeHours)) {
    const from = minutes(start);
    const until = minutes(end);
    for (const day of days) {
      if (!displayDays.includes(day)) continue;
      week[day].push({ from, until: until < from ? 1440 : until });
      if (until < from && until > 0) week[(day + 1) % 7].push({ from: 0, until });
    }
  }
  return displayDays.map(day => ({ day: daysOfWeek[day], slots: week[day] }));
}

export function weeklySummary(rules: readonly WeeklyHours[]) {
  const complete = rules.filter(completeHours)
    .sort((first, second) => first.start.localeCompare(second.start));
  return displayDays.flatMap(day => {
    const times = complete.filter(rule => rule.days.includes(day)).map(({ start, end }) => ({
      start: formatTime(start),
      end: formatTime(end),
      overnight: end < start,
    }));
    return times.length ? [{ day: daysOfWeek[day], times }] : [];
  });
}
