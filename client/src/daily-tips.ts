import { addDays, pacificDate } from './time.ts';

export const dailyTips = [
  { title: 'Put Virtue Crew on your Home Screen', body: 'Add Virtue Crew to your Home Screen for easy access, then set up notifications separately on each device.', href: '/help#install-app', link: 'See install options' },
  { title: 'Give an activity idea a little momentum', body: 'Find an idea you like and select I’m Interested. The interest count helps the crew see its momentum; RSVP separately if it becomes a meetup.', href: '/meetups/ideas', link: 'Browse activity ideas' },
  { title: 'Get alerts for the things you care about', body: 'Open Notifications on each device, choose your alerts, and allow permission when prompted. On iPhone or iPad, open Virtue Crew from its installed icon first.', href: '/profile#notifications', link: 'Open notification settings' },
  { title: 'A quick RSVP helps everyone plan', body: 'Open a meetup and choose Yes, Maybe, or No. You can change your reply while responses are open.', href: '/meetups', link: 'See meetups' },
  { title: 'Free for coffee today? Invite the crew', body: 'Choose a time in the next 24 hours for a quick get-together, then select Post invitation.', href: '/meetups/anyone-free/new', link: 'Post a quick invite' },
  { title: 'Float an idea before picking a date', body: 'Choose Suggest an Activity, add a title and optional description, then select Post Idea.', href: '/meetups/ideas/new', link: 'Suggest an activity' },
  { title: 'See a quick invite you might join?', body: 'Select I’m interested to let the organizer know and open the option to message them.', href: '/meetups', link: 'See quick invites' },
  { title: 'Help the crew find a time that works', body: 'Add your availability in Usual Week or Specific Dates, then select Save free time. Your exact hours stay private.', href: '/free-time', link: 'Open My Free Time' },
  { title: 'Block off a busy weekend', body: 'In My Free Time, open One-time Exceptions, choose Add an Exception, and Save exception.', href: '/free-time', link: 'Open My Free Time' },
  { title: 'Plan a meetup and see who can make it', body: 'Choose In Person or Virtual, pick a suggested time or choose your own, and propose it to the crew.', href: '/meetups/new', link: 'Organize a meetup' },
  { title: 'Turn a crew idea into a real plan', body: 'On an activity idea, select I Can Organize, then Create Meetup from Idea.', href: '/meetups/ideas', link: 'Browse activity ideas' },
  { title: 'Put a confirmed meetup on your calendar', body: 'Open a confirmed meetup and choose Add to calendar for Google Calendar or an Apple Calendar file. Update your calendar copy manually if plans change.', href: '/meetups', link: 'See meetups' },
  { title: 'Join a virtual meetup from wherever you are', body: 'Open the confirmed meetup and select Join video call. The call opens 15 minutes before the start.', href: '/meetups', link: 'See meetups' },
  { title: 'Say hello in Crew Chat', body: 'Start a conversation by sharing an activity you’d enjoy doing with the crew.', href: '/chat', link: 'Open Crew Chat' },
  { title: 'Start a one-to-one conversation', body: 'Open a crew member’s profile and choose Send Private Message when available.', href: '/crew', link: 'Meet the crew' },
  { title: 'Let the crew vote on what to do', body: 'In Crew Chat, select + and Create Poll to ask the crew for their input.', href: '/chat', link: 'Open Crew Chat' },
  { title: 'Bring someone into the conversation', body: 'Type @ in Crew Chat and choose a member to mention them.', href: '/chat', link: 'Open Crew Chat' },
  { title: 'Give yourself a nudge to check in with someone', body: 'Open a crew profile and choose Remind me to connect. Set a due date and time and an optional note. Your reminders are private.', href: '/crew', link: 'Meet the crew' },
  { title: 'Give the crew an easy conversation starter', body: 'In Profile, open About you, add a bio or photo, and save your changes.', href: '/profile', link: 'Open Profile' },
  { title: 'Keep your alerts quiet overnight', body: 'Set Quiet Hours From and Until in Notifications; your changes save automatically. You can also Pause Notifications.', href: '/profile#notifications', link: 'Open notification settings' },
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
