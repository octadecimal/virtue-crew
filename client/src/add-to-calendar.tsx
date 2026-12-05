import { CalendarPlus, Download } from 'lucide-react';
import { googleCalendarUrl, meetupCalendar, type CalendarEvent } from './calendar.ts';

export function AddToCalendar({ title, start, end, meetingSpot, url }: CalendarEvent) {
  const calendar = meetupCalendar({ title, start, end, meetingSpot, url });

  return (
    <div className="calendar-actions grid grid-cols-2 gap-2">
      <a className="button quiet" href={googleCalendarUrl({ title, start, end, meetingSpot, url })}>
        <CalendarPlus size={16} aria-hidden="true" />Add to Google Calendar
      </a>
      <a className="button quiet" href={'data:text/calendar;charset=utf-8,' + encodeURIComponent(calendar)}
        download="meetup.ics">
        <Download size={16} aria-hidden="true" />Download for Apple Calendar
      </a>
    </div>
  );
}
