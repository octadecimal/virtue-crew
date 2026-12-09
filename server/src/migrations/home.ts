import type { MigrationInterface, QueryRunner } from 'typeorm';

export class HomeActivity1760000000038 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE meetups ADD COLUMN created_at INTEGER');
    await db.query('ALTER TABLE meetup_rsvps ADD COLUMN accepted_at INTEGER');
    await db.query(`CREATE TABLE home_meetup_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meetup_id INTEGER REFERENCES meetups(id) ON DELETE CASCADE,
      organizer_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      canceled_title TEXT,
      detail TEXT,
      changed_at INTEGER NOT NULL,
      CHECK ((meetup_id IS NULL) = (canceled_title IS NOT NULL))
    )`);
    await db.query(`CREATE TABLE home_meetup_change_recipients (
      change_id INTEGER NOT NULL REFERENCES home_meetup_changes(id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      PRIMARY KEY (change_id, member_id)
    )`);
    await db.query('CREATE INDEX home_meetup_changes_recent ON home_meetup_changes(changed_at)');
    await db.query('CREATE INDEX home_meetup_changes_meetup ON home_meetup_changes(meetup_id)');
    await db.query('CREATE INDEX home_meetup_changes_organizer ON home_meetup_changes(organizer_id)');
    await db.query('CREATE INDEX home_meetup_change_recipients_member ON home_meetup_change_recipients(member_id, change_id)');
    await db.query('CREATE INDEX home_new_meetups ON meetups(created_at) WHERE created_at IS NOT NULL');
    await db.query('CREATE INDEX home_yes_replies ON meetup_rsvps(accepted_at) WHERE accepted_at IS NOT NULL');
    await db.query('CREATE INDEX home_attendance_notices_recent ON chat_attendance_notices(created_at)');
    await db.query(`CREATE INDEX home_chat_events_recent ON chat_messages(created_at)
      WHERE member_low IS NULL AND member_high IS NULL AND deleted_at IS NULL
        AND (kind = 'member-joined' OR (kind = 'message' AND (announcement = 1 OR sobriety_milestone_day IS NOT NULL)))`);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE home_meetup_change_recipients');
    await db.query('DROP TABLE home_meetup_changes');
    await db.query('DROP INDEX home_chat_events_recent');
    await db.query('DROP INDEX home_attendance_notices_recent');
    await db.query('DROP INDEX home_yes_replies');
    await db.query('DROP INDEX home_new_meetups');
    await db.query('ALTER TABLE meetup_rsvps DROP COLUMN accepted_at');
    await db.query('ALTER TABLE meetups DROP COLUMN created_at');
  }
}

export class HomeMeetupChangeDetails1760000000049 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE home_meetup_changes ADD COLUMN changes_json TEXT CHECK (json_type(changes_json) = \'array\')');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE home_meetup_changes DROP COLUMN changes_json');
  }
}
