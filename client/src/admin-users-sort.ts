import type { NotificationCategory } from './notifications';

export type AdminMember = {
  id: number;
  username: string;
  displayName: string;
  isAdmin: boolean;
  isOperator: boolean;
  active: boolean;
  acceptedTerms: boolean;
  lastActiveAt: string | null;
  operatorManaged: boolean;
  notificationsEnabled: boolean;
  notificationCategories: NotificationCategory[];
  pushDeviceCount: number;
  scheduleSet: boolean;
  hasSobrietyDate: boolean;
  hasPhone: boolean;
  hasEmail: boolean;
};

export const notificationColumns = Object.entries({
  direct: ['DMs', 'Direct messages'],
  crew: ['Crew chat', 'Crew chat'],
  announcements: ['Announce.', 'Announcements'],
  mention: ['Mentions', 'Chat mentions'],
  reaction: ['Reactions', 'Chat reactions'],
  invitation: ['Invites', 'Meetup invitations'],
  proposal: ['Time votes', 'Meetup times to vote on'],
  confirmed: ['Updates', 'Confirmed meetup updates'],
  rsvp: ['RSVPs', 'RSVPs for meetups I organize'],
  reminder: ['Reminders', 'Starting-soon reminders'],
  checkin: ['Check-ins', 'Daily check-in reminders'],
} satisfies Record<Exclude<NotificationCategory, 'connection-reminder'>, [label: string, title: string]>);

type SortValue = string | number | boolean | null;
export type SortDirection = 'ascending' | 'descending';
type AdminUserColumn = {
  label: string;
  value: (user: AdminMember) => SortValue;
  title?: string;
  notification?: boolean;
};

export function adminUserRole(user: AdminMember) {
  if (user.isOperator) return 'Operator';
  return user.isAdmin ? 'Admin' : 'Member';
}

export const adminUserColumns: AdminUserColumn[] = [
  { label: 'Display name', value: user => user.displayName },
  { label: 'Username', value: user => user.username },
  { label: 'Last active', value: user => user.lastActiveAt === null ? null : Date.parse(user.lastActiveAt) },
  { label: 'Role', value: adminUserRole },
  { label: 'Deactivated', value: user => !user.active },
  { label: 'TOS', title: 'Accepted current Terms of Service', value: user => user.acceptedTerms },
  { label: 'Push devices', value: user => user.pushDeviceCount, title: 'Eligible devices with notifications enabled' },
  { label: 'Schedule set', value: user => user.scheduleSet },
  { label: 'Sobriety date', value: user => user.hasSobrietyDate },
  { label: 'Phone number', value: user => user.hasPhone },
  { label: 'Email', value: user => user.hasEmail },
  ...notificationColumns.map(([category, [label, title]]) => ({
    label, title, notification: true,
    value: (user: AdminMember) => user.notificationCategories.some(enabled => enabled === category),
  })),
];

const collator = new Intl.Collator(undefined, { sensitivity: 'base' });

export function sortAdminUsers(users: AdminMember[], value: AdminUserColumn['value'], direction: SortDirection) {
  const sign = direction === 'ascending' ? 1 : -1;
  return [...users].sort((left, right) => {
    const a = value(left);
    const b = value(right);
    if (a === null) return b === null ? 0 : 1;
    if (b === null) return -1;
    const comparison = typeof a === 'string' && typeof b === 'string' ? collator.compare(a, b) : Number(a) - Number(b);
    return sign * comparison;
  });
}
