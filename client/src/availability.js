import { addDays, pacificInput, pacificInstants } from './time.js';

export function availabilityEndDate({ date, endDate, start, end }) {
  if (endDate) return endDate;
  return date && start && end && end < start ? addDays(date, 1) : date;
}

export function availabilityInput(window) {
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

function chooseInstant(date, time, selection) {
  const options = pacificInstants(date, time);
  if (!options.length) throw new Error('Choose a valid Pacific time. The clock skips an hour when daylight saving starts.');
  if (selectedOccurrence(options, selection)) return selection;
  if (options.length === 1) return options[0];
  throw new Error('Choose the first or second occurrence of each repeated time.');
}

export function selectedOccurrence(options, selection) {
  const instant = Date.parse(selection);
  return options.find((option) => {
    const offset = instant - Date.parse(option);
    return offset >= 0 && offset < 60_000;
  });
}

export function availabilityWindow(input) {
  const start = chooseInstant(input.date, input.start, input.startInstant);
  const end = chooseInstant(availabilityEndDate(input), input.end, input.endInstant);
  if (end <= start) throw new Error('The end of a window must be after its start.');
  return { start, end };
}
