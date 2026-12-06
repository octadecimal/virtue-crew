export const meetupDescriptionMaxLength = 2000;
export const meetupWelcomeNoteMaxLength = 1000;
export const meetupFeedbackMaxLength = 2000;
export const quickInviteCallDurationMinutes = 60;

export type MeetupType = 'inPerson' | 'virtual';
export type MeetupPhotoAttachment = { photoId: number; meetupId: number | null; title: string | null; photoUrl: string | null; availableAt?: number };

export type WelcomePerson = { id: number; displayName: string };
export type WelcomeGreeting = { id: number; status: 'pending' | 'accepted'; person: WelcomePerson };
export type WelcomeState = {
  proposalVersion: number;
  phase: 'hidden' | 'upcoming' | 'started';
  eligible: boolean;
  volunteering: boolean;
  volunteers: WelcomePerson[];
  outgoing: WelcomeGreeting | { status: 'unavailable' } | null;
  incoming: WelcomeGreeting[];
};

export function virtualMeetupWindow(start: number, durationMinutes: number) {
  return {
    opensAt: Math.ceil(start / 1000) * 1000 - 15 * 60_000,
    closesAt: Math.floor(start / 1000) * 1000 + (durationMinutes + 60) * 60_000,
  };
}
