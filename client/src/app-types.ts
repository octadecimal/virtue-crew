import type { ApiRequest, useResource } from './api';

import type { useChatConnection } from './chat';
import type { MeetupDrafts } from './meetup-plan';

export type ContactAudience = 'everyone' | 'selected' | 'onlyMe';

export interface Member {
  id: number;
  username: string;
  hasPassword: boolean;
  googleLinked: boolean;
  operatorManaged: boolean;
  displayName: string;
  photoUrl: string | null;
  phone: string;
  email: string;
  aboutMe: string;
  sharePhone: boolean;
  shareEmail: boolean;
  phoneAudience: ContactAudience;
  emailAudience: ContactAudience;
  phoneMemberIds: readonly number[];
  emailMemberIds: readonly number[];
  shareChat: boolean;
  showMeetupAttendance?: boolean;
  sobrietyDate: string | null;
  showSobrietyDate: boolean;
  celebrateSobrietyMilestones: boolean;
  homeTimeZone: string;
  areas: readonly string[];
  isAdmin: boolean;
  isOperator: boolean;
  hasEditedProfile: boolean;
  setupStep: number;
  setupAtCrewCode: boolean;
  setupRequired: boolean;
  setupOnNextOpen: boolean;
  setupNamePending: boolean;
  setupSkippedFreeTime: boolean;
  acceptedTermsVersion: string | null;
}

export type BlockState = { blocked?: boolean; blockedByYou?: boolean };

export interface CrewMember extends BlockState {
  id: number;
  displayName: string;
  mentionHandle?: string | null;
  photoUrl: string | null;
  phone: string | null;
  email: string | null;
  availableToChat: boolean;
  aboutMe?: string;
  sobrietyDate?: string;
}

export type SetMember = (member: Member | null, options?: { signedIn?: boolean }) => void;

export interface AppContext {
  member: Member;
  setMember: SetMember;
  api: ApiRequest;
  crew: ReturnType<typeof useResource<CrewMember[]>>;
  chat: ReturnType<typeof useChatConnection>;
  focusContent: () => void;
  showSaveSuccess: (message: string) => void;
  // Unsent meetup plans, which last only as long as this signed-in session.
  meetupDrafts: MeetupDrafts;
}
