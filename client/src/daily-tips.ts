import { addDays, pacificDate } from './time.ts';

// Internal editorial flags: FAQs without a dailyTip flag remain available in Help only.
export const faqEditorial: Record<string, { dailyTip?: boolean }> = {
  'install-app': { dailyTip: true },
  'idea-interest': { dailyTip: true },
  'enable-notifications': { dailyTip: true },
  'meetup-rsvp': { dailyTip: true },
  'anyone-free': { dailyTip: true },
  'activity-idea': { dailyTip: true },
  'add-free-time': { dailyTip: true },
  'unavailable-time': { dailyTip: true },
  'organize-idea': { dailyTip: true },
  'meetup-calendar': { dailyTip: true },
  'join-virtual-meetup': { dailyTip: true },
  'create-poll': { dailyTip: true },
  'chat-mention': { dailyTip: true },
  'connection-reminders': { dailyTip: true },
  'available-to-call': { dailyTip: true },
  'propose-confirm-time': { dailyTip: true },
  'quiet-hours': { dailyTip: true },
};

export const dailyTips = Object.keys(faqEditorial).filter(id => faqEditorial[id].dailyTip);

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
