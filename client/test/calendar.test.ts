import assert from 'node:assert/strict';
import test from 'node:test';
import { googleCalendarUrl, meetupCalendar } from '../src/calendar.ts';

const meetup = {
  title: 'Crew dinner',
  start: '2026-12-06T23:30:00-08:00',
  end: '2026-12-07T00:45:00-08:00',
  url: 'https://crew.example/meetups/abc123',
};

test('creates a Google Calendar event with the confirmed meetup details', () => {
  const url = new URL(googleCalendarUrl({ ...meetup, title: 'Dinner & games', meetingSpot: 'Café & patio' }));
  assert.equal(url.origin + url.pathname, 'https://calendar.google.com/calendar/r/eventedit');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    action: 'TEMPLATE', text: 'Dinner & games', dates: '20261207T073000Z/20261207T084500Z',
    location: 'Café & patio', details: meetup.url,
  });
});

test('exports one calendar event with UTC times, a stable UID, and the meetup link', () => {
  const calendar = meetupCalendar(meetup);
  const lines = calendar.split('\r\n');

  assert.equal(lines[0], 'BEGIN:VCALENDAR');
  assert.deepEqual(lines.slice(-3), ['END:VEVENT', 'END:VCALENDAR', '']);
  assert.equal(lines.filter((line) => line === 'BEGIN:VEVENT').length, 1);
  assert.ok(lines.includes('VERSION:2.0'));
  assert.ok(lines.includes('SUMMARY:Crew dinner'));
  assert.ok(lines.includes('DTSTART:20261207T073000Z'));
  assert.ok(lines.includes('DTEND:20261207T084500Z'));
  assert.ok(lines.includes('URL:https://crew.example/meetups/abc123'));
  assert.ok(lines.includes('DESCRIPTION:https://crew.example/meetups/abc123'));
  assert.match(calendar, /\r\nDTSTAMP:\d{8}T\d{6}Z\r\n/);

  const uid = (content: string) => content.match(/\r\nUID:([^\r\n]+)\r\n/)?.[1];
  assert.ok(uid(calendar));
  assert.equal(uid(meetupCalendar({ ...meetup, title: 'Updated dinner' })), uid(calendar));
  assert.notEqual(uid(meetupCalendar({ ...meetup, url: 'https://crew.example/meetups/different' })), uid(calendar));
  assert.ok(!lines.some((line) => line.startsWith('LOCATION:')));
});

test('escapes calendar text so meetup details cannot inject calendar properties', () => {
  const calendar = meetupCalendar({
    ...meetup,
    title: 'Crew, games; dinner\\dessert',
    meetingSpot: 'Hub; 4th floor,\r\nATTENDEE:other\nEnter through lobby',
  });

  const lines = calendar.split('\r\n');
  assert.ok(lines.includes('SUMMARY:Crew\\, games\\; dinner\\\\dessert'));
  assert.ok(lines.includes('LOCATION:Hub\\; 4th floor\\,\\nATTENDEE:other\\nEnter through lobby'));
  assert.ok(!lines.some((line) => line.startsWith('ATTENDEE:')));
});

test('folds long lines at UTF-8 character boundaries within 75 octets', () => {
  const title = 'x'.repeat(65) + '\u{1f4cd}'.repeat(25);
  const calendar = meetupCalendar({ ...meetup, title });

  assert.ok(calendar.includes('\r\n '));
  assert.ok(calendar.split('\r\n').every((line) => Buffer.byteLength(line) <= 75));
  assert.ok(calendar.replace(/\r\n /g, '').split('\r\n').includes('SUMMARY:' + title));
});
