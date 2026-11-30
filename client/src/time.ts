const timeZone = 'America/Los_Angeles';
const forInputs = new Intl.DateTimeFormat('en-US', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const calendar = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric',
});
const weekday = new Intl.DateTimeFormat('en-US', {
  timeZone, weekday: 'long', month: 'long', day: 'numeric',
});
const clock = new Intl.DateTimeFormat('en-US', {
  timeZone, hour: 'numeric', minute: '2-digit',
});
const clockWithZone = new Intl.DateTimeFormat('en-US', {
  timeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});
const timestampOptions: Intl.DateTimeFormatOptions = {
  timeZone, month: 'short', day: 'numeric', year: 'numeric',
  hour: 'numeric', minute: '2-digit',
};
const timestamp = new Intl.DateTimeFormat('en-US', timestampOptions);
const timestampWithZone = new Intl.DateTimeFormat('en-US', { ...timestampOptions, timeZoneName: 'short' });

const dayMs = 86_400_000;
const midnight = (date: string) => new Date(`${date}T00:00:00Z`);

export function addDays(date: string, days: number) {
  return new Date(+midnight(date) + days * dayMs).toISOString().split('T')[0];
}

function wallTime(instant: string | number | Date) {
  const parts = Object.fromEntries(forInputs.formatToParts(new Date(instant))
    .map(({ type, value }) => [type, value] as const));
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export function pacificInput(instant: string | number | Date) {
  const [date, time] = wallTime(instant).split('T');
  return { date, time: time.slice(0, 5) };
}

export function pacificInstants(date: string, time: string) {
  const wall = `${date}T${time}:00`;
  const utc = Date.parse(`${wall}Z`);
  if (!Number.isFinite(utc)) return [];

  // Bracket the wall clock to find both UTC offsets on clock-change dates.
  const offsets = new Set([-dayMs, dayMs].map((shift) => {
    const sample = utc + shift;
    return Date.parse(`${wallTime(sample)}Z`) - sample;
  }));
  return [...offsets].map((offset) => utc - offset)
    .filter((instant) => wallTime(instant) === wall)
    .sort((a, b) => a - b)
    .map((instant) => new Date(instant).toISOString());
}

export function dateRange(start: string, end: string) {
  return calendar.formatRange(midnight(start), midnight(end));
}

export function meetupDate(instant: string | number | Date) {
  return weekday.format(new Date(instant));
}

export function meetupHours(start: string, end: string) {
  const first = pacificInput(start);
  const last = pacificInput(end);
  const showZone = pacificInstants(first.date, first.time).length > 1
    || pacificInstants(last.date, last.time).length > 1
    || Date.parse(`${wallTime(end)}Z`) - Date.parse(`${wallTime(start)}Z`) !== Date.parse(end) - Date.parse(start);
  const format = showZone ? clockWithZone : clock;
  if (last.date !== first.date) return `${format.format(new Date(start))} – ${meetupDate(end)}, ${format.format(new Date(end))}`;
  if (showZone) return `${format.format(new Date(start))} – ${format.format(new Date(end))}`;
  return clock.formatRange(new Date(start), new Date(end));
}

export function pacificTimestamp(instant: string | number | Date, { showZone = true } = {}) {
  return (showZone ? timestampWithZone : timestamp).format(new Date(instant));
}

export function durationLabel(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return [hours && `${hours} ${hours === 1 ? 'hour' : 'hours'}`, remainder && `${remainder} min`]
    .filter(Boolean).join(' ');
}
