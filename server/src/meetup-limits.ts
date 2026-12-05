export const meetupDescriptionMaxLength = 2000;
export const meetupFeedbackMaxLength = 2000;

export type MeetupType = 'inPerson' | 'virtual';

export function virtualMeetupWindow(start: number, durationMinutes: number) {
  return {
    opensAt: Math.ceil(start / 1000) * 1000 - 15 * 60_000,
    closesAt: Math.floor(start / 1000) * 1000 + (durationMinutes + 60) * 60_000,
  };
}
