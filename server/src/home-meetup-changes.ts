import type { EntityManager } from 'typeorm';
import { blockedPair } from './member-boundaries';
import { day } from './schedule';

export const homeActivityWindow = 30 * day;

export async function pruneHomeMeetupChanges(db: EntityManager, now = Date.now()) {
  await db.query('DELETE FROM home_meetup_changes WHERE changed_at < ?', [now - homeActivityWindow]);
}

export async function recordHomeMeetupChange(db: EntityManager,
  meetup: { id: number; title: string; organizer_id: number; proposal_version: number }, detail: string | null) {
  const now = Date.now();
  // Capture who had plans before a reschedule invalidates replies or cancellation deletes them.
  const [change] = await db.query<{ id: number }[]>(`INSERT INTO home_meetup_changes
    (meetup_id, organizer_id, canceled_title, detail, changed_at) VALUES (?, ?, ?, ?, ?) RETURNING id`,
  [detail === null ? null : meetup.id, meetup.organizer_id, detail === null ? meetup.title : null, detail, now]);
  await db.query(`WITH organizer(id) AS (VALUES (?))
    INSERT INTO home_meetup_change_recipients(change_id, member_id)
    SELECT ?, members.id FROM members CROSS JOIN organizer
    WHERE members.active = 1 AND (members.id = organizer.id OR members.id IN (
      SELECT member_id FROM meetup_rsvps WHERE meetup_id = ? AND proposal_version = ? AND answer = 'yes'
    )) AND NOT ${blockedPair('members.id', 'organizer.id')}`,
  [meetup.organizer_id, change.id, meetup.id, meetup.proposal_version]);
}
