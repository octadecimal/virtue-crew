const encoder = new TextEncoder();

function utc(value) {
  return new Date(value).toISOString().replace(/[-:]|\.\d{3}/g, '');
}

function escapeText(value) {
  return value
    .replace(/[\uD800-\uDFFF]/gu, '\uFFFD')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/[\\,;]/g, '\\$&')
    .replace(/\r\n|\r|\n/g, '\\n');
}

function fold(line) {
  let folded = '';
  let width = 0;
  for (const character of line) {
    const bytes = encoder.encode(character).length;
    if (width + bytes > 75) {
      folded += '\r\n ';
      width = 1;
    }
    folded += character;
    width += bytes;
  }
  return folded;
}

export function googleCalendarUrl({ title, start, end, meetingSpot, url }) {
  const params = new URLSearchParams({
    action: 'TEMPLATE', text: title, dates: `${utc(start)}/${utc(end)}`,
    location: meetingSpot || '', details: url,
  });
  return `https://calendar.google.com/calendar/r/eventedit?${params}`;
}

export function meetupCalendar({ title, start, end, meetingSpot, url }) {
  const meetupUrl = new URL(url).href;
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Virtue Crew//Meetups//EN',
    'BEGIN:VEVENT',
    'UID:' + escapeText(meetupUrl),
    'DTSTAMP:' + utc(Date.now()),
    'DTSTART:' + utc(start),
    'DTEND:' + utc(end),
    'SUMMARY:' + escapeText(title),
    ...(meetingSpot ? ['LOCATION:' + escapeText(meetingSpot)] : []),
    'URL:' + meetupUrl,
    'DESCRIPTION:' + escapeText(meetupUrl),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].map(fold).join('\r\n');
}
