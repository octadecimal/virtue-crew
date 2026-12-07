import type { MeetupType } from './meetup-limits';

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
  attention: HomeActivity[];
  reminders: { id: number; peerId: number; displayName: string; dueAt: number; note: string }[];
};
