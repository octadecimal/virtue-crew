export function deviceTimeZone() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone && zone !== 'Etc/Unknown' ? zone : 'UTC';
}
// A saved zone can be newer than this engine, which would throw, so its own name stands for it.
export function canonicalTimeZone(timeZone: string) {
  try {
    return new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
  } catch {
    return timeZone;
  }
}
const supportedTimeZones = Intl.supportedValuesOf('timeZone');

const commonUsTimeZones = [
  ['America/New_York', 'Eastern'], ['America/Chicago', 'Central'], ['America/Denver', 'Mountain'],
  ['America/Phoenix', 'Arizona'], ['America/Los_Angeles', 'Pacific'], ['America/Anchorage', 'Alaska'],
  ['Pacific/Honolulu', 'Hawaii'],
] as const;
// Some engines report an older name as it is, so canonicalizing alone would list a zone twice.
// Both names of each renamed zone end up as the same identity, whichever one an engine lists.
const sameTimeZones: Record<string, string> = {
  'US/Eastern': 'America/New_York', EST5EDT: 'America/New_York',
  'US/Central': 'America/Chicago', CST6CDT: 'America/Chicago',
  'US/Mountain': 'America/Denver', MST7MDT: 'America/Denver', Navajo: 'America/Denver', 'America/Shiprock': 'America/Denver',
  'US/Arizona': 'America/Phoenix', MST: 'America/Phoenix',
  'US/Pacific': 'America/Los_Angeles', PST8PDT: 'America/Los_Angeles',
  'US/Alaska': 'America/Anchorage', 'US/Hawaii': 'Pacific/Honolulu', HST: 'Pacific/Honolulu',
  'US/East-Indiana': 'America/Indianapolis', 'America/Indiana/Indianapolis': 'America/Indianapolis',
  'Etc/UTC': 'UTC', 'Etc/GMT': 'UTC', GMT: 'UTC',
  'Asia/Kolkata': 'Asia/Calcutta', 'Europe/Kyiv': 'Europe/Kiev', 'Asia/Ho_Chi_Minh': 'Asia/Saigon',
  'Asia/Kathmandu': 'Asia/Katmandu', 'Asia/Yangon': 'Asia/Rangoon', 'America/Nuuk': 'America/Godthab',
  'America/Argentina/Buenos_Aires': 'America/Buenos_Aires',
};
const timeZoneIdentity = (zone: string) => canonicalTimeZone(sameTimeZones[zone] ?? zone);

export function timeZoneOptions(selected: string) {
  const values = new Map<string, string>();
  for (const zone of [...commonUsTimeZones.map(([id]) => id), ...supportedTimeZones, 'UTC', deviceTimeZone()]) {
    const identity = timeZoneIdentity(zone);
    if (!values.has(identity)) values.set(identity, zone);
  }
  // The saved value stays as it is, so opening a form never rewrites it.
  values.set(timeZoneIdentity(selected), selected);
  const common = commonUsTimeZones.map(([id, label]) => {
    const identity = timeZoneIdentity(id);
    const value = values.get(identity)!;
    values.delete(identity);
    return { value, label: label as string };
  });
  return { common, other: [...values.values()].sort().map(value => ({ value, label: value })) };
}

const calendarOptions: Intl.DateTimeFormatOptions = {
  timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric',
};
const calendar = new Intl.DateTimeFormat('en-US', calendarOptions);
const calendarWithWeekday = new Intl.DateTimeFormat('en-US', { ...calendarOptions, weekday: 'short' });
const weekdayOptions: Intl.DateTimeFormatOptions = {
  weekday: 'long', month: 'long', day: 'numeric',
};
const clockOptions: Intl.DateTimeFormatOptions = {
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
};
const timestampOptions: Intl.DateTimeFormatOptions = {
  month: 'short', day: 'numeric', year: 'numeric',
  hour: 'numeric', minute: '2-digit',
};
const inputFormats = new Map<string, Intl.DateTimeFormat>();

const dayMs = 86_400_000;
const midnight = (date: string) => new Date(`${date}T00:00:00Z`);

export function addDays(date: string, days: number) {
  return new Date(+midnight(date) + days * dayMs).toISOString().split('T')[0];
}

export function sobrietyDuration(date: string, now = new Date()) {
  const start = midnight(date);
  // Use UTC midnights as civil dates so a clock change never shortens a day.
  const today = new Date(0);
  today.setUTCFullYear(now.getFullYear(), now.getMonth(), now.getDate());
  if (!(start < today)) return [];

  const anniversary = (months: number) => {
    const day = new Date(start);
    day.setUTCMonth(day.getUTCMonth() + months + 1, 0);
    day.setUTCDate(Math.min(start.getUTCDate(), day.getUTCDate()));
    return day;
  };
  let months = (today.getUTCFullYear() - start.getUTCFullYear()) * 12 + today.getUTCMonth() - start.getUTCMonth();
  if (anniversary(months) > today) months--;
  return ([
    ['year', Math.floor(months / 12)],
    ['month', months % 12],
    ['day', (+today - +anniversary(months)) / dayMs],
  ] as const).filter(([, value]) => value > 0);
}

function wallTime(instant: string | number | Date, timeZone: string) {
  let forInputs = inputFormats.get(timeZone);
  if (!forInputs) {
    forInputs = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    inputFormats.set(timeZone, forInputs);
  }
  const parts = Object.fromEntries(forInputs.formatToParts(new Date(instant))
    .map(({ type, value }) => [type, value] as const));
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export function zonedInput(instant: string | number | Date, timeZone = deviceTimeZone()) {
  const [date, time] = wallTime(instant, timeZone).split('T');
  return { date, time: time.slice(0, 5) };
}

export function zonedInstants(date: string, time: string, timeZone = deviceTimeZone()) {
  const wall = `${date}T${time}:00`;
  const utc = Date.parse(`${wall}Z`);
  if (!Number.isFinite(utc)) return [];

  // Bracket the wall clock to find both UTC offsets on clock-change dates.
  const offsets = new Set([-dayMs, dayMs].map((shift) => {
    const sample = utc + shift;
    return Date.parse(`${wallTime(sample, timeZone)}Z`) - sample;
  }));
  return [...offsets].map((offset) => utc - offset)
    .filter((instant) => wallTime(instant, timeZone) === wall)
    .sort((a, b) => a - b)
    .map((instant) => new Date(instant).toISOString());
}

function shouldShowYear(targetDate: string, nowDate: string) {
  const targetYear = Number(targetDate.slice(0, 4));
  const nowYear = Number(nowDate.slice(0, 4));
  if (targetYear === nowYear) return false;
  if (targetDate > nowDate) {
    const nowMonth = Number(nowDate.slice(5, 7)) - 1;
    const nowDay = Number(nowDate.slice(8, 10));
    const maxDay = new Date(Date.UTC(nowYear, nowMonth + 7, 0)).getUTCDate();
    const horizon = new Date(Date.UTC(nowYear, nowMonth + 6, Math.min(nowDay, maxDay))).toISOString().slice(0, 10);
    if (targetDate <= horizon) return false;
  }
  return true;
}

function zoneDiffers(planningTimeZone?: string, fallbackTimeZone?: string) {
  const compare = planningTimeZone ?? fallbackTimeZone;
  if (!compare) return false;
  return canonicalTimeZone(compare) !== canonicalTimeZone(deviceTimeZone());
}

export function shortDate(value: string | number | Date, { showWeekday = false, timeZone = deviceTimeZone(), now = new Date() }: {
  showWeekday?: boolean; timeZone?: string; now?: Date;
} = {}) {
  const civil = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const zone = civil ? 'UTC' : timeZone;
  const instant = civil ? midnight(value) : new Date(value);
  const targetDate = civil ? value : zonedInput(instant, zone).date;
  const nowDate = zonedInput(now, civil ? deviceTimeZone() : zone).date;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: zone, month: 'short', day: 'numeric',
    ...(showWeekday && { weekday: 'short' }),
    ...(shouldShowYear(targetDate, nowDate) && { year: 'numeric' }),
  }).format(instant);
}

export function dateRange(start: string, end: string, { showWeekday = false, now = new Date() } = {}) {
  const nowDate = zonedInput(now, deviceTimeZone()).date;
  const includeYear = shouldShowYear(start, nowDate) || shouldShowYear(end, nowDate);
  if (!includeYear) {
    if (start.slice(0, 4) !== end.slice(0, 4)) {
      return `${shortDate(start, { showWeekday, now })} – ${shortDate(end, { showWeekday, now })}`;
    }
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC', month: 'short', day: 'numeric', ...(showWeekday && { weekday: 'short' }),
    }).formatRange(midnight(start), midnight(end));
  }
  return (showWeekday ? calendarWithWeekday : calendar).formatRange(midnight(start), midnight(end));
}

export function meetupDateTime(instant: string | number | Date, {
  timeZone = deviceTimeZone(), planningTimeZone, now = new Date(), weekdayOnly = false,
}: {
  // weekdayOnly is for places that already show the date. A year still needs the full date.
  timeZone?: string; planningTimeZone?: string; now?: Date; weekdayOnly?: boolean;
} = {}) {
  const date = new Date(instant);
  const includeYear = shouldShowYear(zonedInput(date, timeZone).date, zonedInput(now, timeZone).date);
  const includeZone = zoneDiffers(planningTimeZone, timeZone);
  const datePart = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', ...((!weekdayOnly || includeYear) && { month: 'short', day: 'numeric' }),
    ...(includeYear && { year: 'numeric' }),
  }).format(date);
  const timePart = new Intl.DateTimeFormat('en-US', {
    timeZone, hour: 'numeric', minute: '2-digit', ...(includeZone && { timeZoneName: 'short' }),
  }).format(date);
  return `${datePart} · ${timePart}`;
}

export function relativeTime(instant: string | number | Date, now = new Date()) {
  const date = new Date(instant);
  const diffMs = +now - +date;
  if (diffMs > -60_000 && diffMs < 60_000) return 'Just now';
  if (diffMs >= 0 && diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)} min ago`;
  const zone = deviceTimeZone();
  const targetDay = zonedInput(date, zone).date;
  const todayDay = zonedInput(now, zone).date;
  if (targetDay === todayDay && diffMs >= 0) return `${Math.floor(diffMs / 3_600_000)} hr ago`;
  if (targetDay === addDays(todayDay, -1)) return 'Yesterday';
  return shortDate(date, { timeZone: zone, now });
}

export function meetupDate(instant: string | number | Date, timeZone = deviceTimeZone(), { now = new Date() } = {}) {
  const date = new Date(instant);
  const includeYear = shouldShowYear(zonedInput(date, timeZone).date, zonedInput(now, timeZone).date);
  return new Intl.DateTimeFormat('en-US', { ...weekdayOptions, timeZone, ...(includeYear && { year: 'numeric' }) }).format(date);
}

export function meetupHours(start: string, end: string, timeZone = deviceTimeZone(), { planningTimeZone, now = new Date() }: {
  planningTimeZone?: string; now?: Date;
} = {}) {
  const clockWithZone = new Intl.DateTimeFormat('en-US', { ...clockOptions, timeZone });
  const first = new Date(start);
  const last = new Date(end);
  const firstZone = clockWithZone.formatToParts(first).find(part => part.type === 'timeZoneName')?.value;
  const lastZone = clockWithZone.formatToParts(last).find(part => part.type === 'timeZoneName')?.value;
  const includeZone = firstZone !== lastZone || zoneDiffers(planningTimeZone, timeZone);
  const clockFormat = includeZone ? clockWithZone : new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
  if (zonedInput(start, timeZone).date !== zonedInput(end, timeZone).date) {
    return `${clockFormat.format(first)} – ${meetupDate(end, timeZone, { now })}, ${clockFormat.format(last)}`;
  }
  if (firstZone !== lastZone) return `${clockWithZone.format(first)} – ${clockWithZone.format(last)}`;
  // Intl's compact range does not always include the zone.
  const range = clockFormat.formatRange(first, last);
  return includeZone && lastZone && !range.endsWith(lastZone) ? `${range} ${lastZone}` : range;
}

export function localTimestamp(instant: string | number | Date, { showZone = true, showWeekday = false, timeZone }: {
  showZone?: boolean; showWeekday?: boolean; timeZone?: string;
} = {}) {
  return new Intl.DateTimeFormat('en-US', {
    ...timestampOptions, timeZone, ...(showWeekday && { weekday: 'short' }), ...(showZone && { timeZoneName: 'short' }),
  }).format(new Date(instant));
}

export function clockTime(instant: string | number | Date) {
  return new Date(instant).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

export function durationLabel(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return [hours && `${hours} ${hours === 1 ? 'hour' : 'hours'}`, remainder && `${remainder} min`]
    .filter(Boolean).join(' ');
}

export function pacificDate(instant: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
}
