import { CalendarPlus } from 'lucide-react';
import { meetupCalendar } from './calendar.js';

export function AddToCalendar({ title, start, end, meetingSpot, url }) {
  const calendar = meetupCalendar({ title, start, end, meetingSpot, url });

  return (
    <a className="button quiet" href={'data:text/calendar;charset=utf-8,' + encodeURIComponent(calendar)}
      download="meetup.ics">
      <CalendarPlus size={16} aria-hidden="true" />Add to calendar
    </a>
  );
}
