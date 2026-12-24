import type { MeetupType } from './meetup-limits';

type HomeChangeDates = { startDate: string; endDate: string };
type HomeChangeTime = { start: number; status: 'confirmed' | 'proposed'; planningTimeZone?: string } | HomeChangeDates;
type HomeChangeLocation = { spot: string | null; address: string | null } | null;

export type HomeMeetupChange =
  | { field: 'time'; before: HomeChangeTime; after: HomeChangeTime }
  | { field: 'dates'; before: HomeChangeDates; after: HomeChangeDates }
  | { field: 'location'; before: HomeChangeLocation; after: HomeChangeLocation }
  | { field: 'format'; before: MeetupType; after: MeetupType }
  | { field: 'duration'; before: number; after: number };

export type HomeActivity = {
  key: string;
  kind: 'member' | 'meetup' | 'invitation' | 'attendance' | 'meetup-updated' | 'meetup-canceled' |
    'idea' | 'idea-converted' | 'announcement' | 'milestone';
  createdAt: number;
  title: string;
  detail: string | null;
  href: string;
};

export type HomeMeetup = {
  id: number;
  title: string;
  start: number | null;
  durationMinutes: number;
  confirmed: number;
  startDate: string;
  endDate: string;
  planningTimeZone: string;
  meetingSpot: string | null;
  meetingAddress: string | null;
  meetupType: MeetupType;
  hasVideoCall: number;
};

export type HomeDashboard = {
  feed: HomeActivity[];
  upcoming: HomeMeetup[];
  invitation: HomeMeetup | null;
  awaitingReply: HomeMeetup[];
  comingUp: HomeMeetup[];
  ideasGainingInterest: { id: number; title: string; interestCount: number; expiresAt: number }[];
  attention: (HomeActivity & { changes?: HomeMeetupChange[] })[];
  reminders: { id: number; peerId: number; displayName: string; dueAt: number; note: string }[];
};
