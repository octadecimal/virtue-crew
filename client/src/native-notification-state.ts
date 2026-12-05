export type NotificationBinding = { bindingId: string; memberId: string; expiresAt: number };
export type NotificationTap = NotificationBinding & { url: string };

const notificationRoute = /^\/(?:chat(?:\/(?:announcements|dm\/[1-9][0-9]*))?|meetups(?:\/(?:anyone-free\/)?[1-9][0-9]*)?|crew\/my-reminders)$/;

export function matchesNotificationTap(tap: NotificationTap, binding: NotificationBinding | null, memberId: number, now: number) {
  return Boolean(binding && tap.memberId === String(memberId) && tap.memberId === binding.memberId &&
    tap.bindingId === binding.bindingId && tap.expiresAt > now && binding.expiresAt > now && notificationRoute.exec(tap.url)?.[0] === tap.url);
}

export class NotificationSession {
  version = 0;
  private transitions = 0;

  isCurrent(version: number) {
    return this.version === version && this.transitions === 0;
  }

  startTransition() {
    this.transitions++;
    this.version++;
    return () => {
      this.transitions--;
      this.version++;
    };
  }
}
