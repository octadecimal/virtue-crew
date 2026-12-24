import type { EntityManager } from 'typeorm';
import type { HomeMeetupChange } from './home-types';
import { blockedPair } from './member-boundaries';
import type { MeetupType } from './meetup-limits';
import { day } from './schedule';

export const homeActivityWindow = 30 * day;

export async function pruneHomeMeetupChanges(db: EntityManager, now = Date.now()) {
  await db.query('DELETE FROM home_meetup_changes WHERE changed_at < ?', [now - homeActivityWindow]);
}

type MeetupPlan = {
  confirmed_start: number | null;
  proposed_start: number | null;
  start_date: string;
  end_date: string;
  duration_minutes: number;
  meetup_type: MeetupType;
  meeting_spot: string | null;
  meeting_address: string | null;
  planning_time_zone?: string;
};

const changeDates = (plan: MeetupPlan) => ({ startDate: plan.start_date, endDate: plan.end_date });
const changeLocation = (plan: MeetupPlan) => plan.meetup_type === 'virtual' ? null
  : { spot: plan.meeting_spot, address: plan.meeting_address };

function changeTime(plan: MeetupPlan): Extract<HomeMeetupChange, { field: 'time' }>['before'] {
  const zone = plan.planning_time_zone ? { planningTimeZone: plan.planning_time_zone } : {};
  if (plan.confirmed_start !== null) return { start: plan.confirmed_start, status: 'confirmed', ...zone };
  if (plan.proposed_start !== null) return { start: plan.proposed_start, status: 'proposed', ...zone };
  return changeDates(plan);
}

export function compareMeetupPlans(before: MeetupPlan, after: MeetupPlan): HomeMeetupChange[] {
  const changes: HomeMeetupChange[] = [];
  const previousStart = before.confirmed_start ?? before.proposed_start;
  const nextStart = after.confirmed_start ?? after.proposed_start;
  const datesChanged = before.start_date !== after.start_date || before.end_date !== after.end_date;
  if (previousStart !== nextStart || (before.confirmed_start !== null && after.confirmed_start === null)) {
    changes.push({ field: 'time', before: changeTime(before), after: changeTime(after) });
  } else if (datesChanged) {
    changes.push({ field: 'dates', before: changeDates(before), after: changeDates(after) });
  }
  if (before.meeting_spot !== after.meeting_spot || before.meeting_address !== after.meeting_address) {
    changes.push({ field: 'location', before: changeLocation(before), after: changeLocation(after) });
  }
  if (before.meetup_type !== after.meetup_type) {
    changes.push({ field: 'format', before: before.meetup_type, after: after.meetup_type });
  }
  if (before.duration_minutes !== after.duration_minutes) {
    changes.push({ field: 'duration', before: before.duration_minutes, after: after.duration_minutes });
  }
  return changes;
}

export async function recordHomeMeetupChange(db: EntityManager,
  meetup: { id: number; title: string; organizer_id: number; proposal_version: number },
  detail: string | null, changes?: HomeMeetupChange[]) {
  const now = Date.now();
  // Capture who had plans before a reschedule invalidates replies or cancellation deletes them.
  const [change] = await db.query<{ id: number }[]>(`INSERT INTO home_meetup_changes
    (meetup_id, organizer_id, canceled_title, detail, changed_at, changes_json) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
  [detail === null ? null : meetup.id, meetup.organizer_id, detail === null ? meetup.title : null,
    detail, now, changes?.length ? JSON.stringify(changes) : null]);
  await db.query(`WITH organizer(id) AS (VALUES (?))
    INSERT INTO home_meetup_change_recipients(change_id, member_id)
    SELECT ?, members.id FROM members CROSS JOIN organizer
    WHERE members.active = 1 AND (members.id = organizer.id OR members.id IN (
      SELECT member_id FROM meetup_rsvps WHERE meetup_id = ? AND proposal_version = ? AND answer = 'yes'
    )) AND NOT ${blockedPair('members.id', 'organizer.id')}`,
  [meetup.organizer_id, change.id, meetup.id, meetup.proposal_version]);
}
