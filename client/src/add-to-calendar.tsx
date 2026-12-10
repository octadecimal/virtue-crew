import { CalendarPlus, Download } from 'lucide-react';
import { googleCalendarUrl, meetupCalendar, type CalendarEvent } from './calendar.ts';

export function AddToCalendar({ title, start, end, meetingSpot, url }: CalendarEvent) {
  const calendar = meetupCalendar({ title, start, end, meetingSpot, url });

  return (
    <>
      <a className="button quiet" aria-label="Add to Google Calendar"
        href={googleCalendarUrl({ title, start, end, meetingSpot, url })}>
        <CalendarPlus size={16} aria-hidden="true" />Google
      </a>
      <a className="button quiet" href={'data:text/calendar;charset=utf-8,' + encodeURIComponent(calendar)}
        aria-label="Apple / .ics, download for Apple Calendar" download="meetup.ics">
        <Download size={16} aria-hidden="true" />Apple / .ics
      </a>
    </>
  );
}
