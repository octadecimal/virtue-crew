import { addDays, pacificInput, pacificInstants } from './time.ts';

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

export function availabilityInput(window: { start: string | number | Date; end: string | number | Date }) {
  const start = pacificInput(window.start);
  const end = pacificInput(window.end);
  const input = { date: start.date, start: start.time, end: end.time };
  return {
    ...input,
    endDate: availabilityEndDate(input) === end.date ? '' : end.date,
    startInstant: new Date(window.start).toISOString(),
    endInstant: new Date(window.end).toISOString(),
  };
}

function chooseInstant(date: string, time: string, selection?: string) {
  const options = pacificInstants(date, time);
  if (!options.length) throw new Error('Choose a valid Pacific time. The clock skips an hour when daylight saving starts.');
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

export function availabilityWindow(input: AvailabilityInput) {
  const start = chooseInstant(input.date, input.start, input.startInstant);
  const end = chooseInstant(availabilityEndDate(input), input.end, input.endInstant);
  if (end <= start) throw new Error('The end of a window must be after its start.');
  return { start, end };
}
