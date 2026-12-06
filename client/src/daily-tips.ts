import { addDays, pacificDate } from './time.ts';

export const dailyTips = [
  'install-app', 'idea-interest', 'enable-notifications', 'meetup-rsvp', 'anyone-free',
  'activity-idea', 'interested-invite', 'add-free-time', 'unavailable-time', 'create-meetup',
  'organize-idea', 'meetup-calendar', 'join-virtual-meetup', 'greet-chat', 'private-message',
  'create-poll', 'chat-mention', 'connection-reminders', 'update-profile', 'quiet-hours',
] as const;

// shortcut: changing catalog order or length changes old chat tips; version the catalog before doing either.
export function dailyTip(date: string) {
  const day = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
  return dailyTips[((day % dailyTips.length) + dailyTips.length) % dailyTips.length];
}

export function homeTipDate(instant: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant);
  const hour = Number(parts.find(part => part.type === 'hour')?.value);
  const minute = Number(parts.find(part => part.type === 'minute')?.value);
  const date = pacificDate(instant);
  return hour * 60 + minute < 8 * 60 + 30 ? addDays(date, -1) : date;
}
