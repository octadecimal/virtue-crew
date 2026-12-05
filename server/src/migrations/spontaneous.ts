import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SpontaneousInvitations1760000000034 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE spontaneous_invitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organizer_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      client_id TEXT NOT NULL,
      title TEXT NOT NULL,
      location TEXT,
      starts_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      canceled_at INTEGER,
      UNIQUE (organizer_id, client_id)
    )`);
    await db.query('CREATE INDEX spontaneous_by_start ON spontaneous_invitations(starts_at) WHERE canceled_at IS NULL');
    await db.query(`CREATE TABLE spontaneous_interests (
      invitation_id INTEGER NOT NULL REFERENCES spontaneous_invitations(id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      PRIMARY KEY (invitation_id, member_id)
    )`);
    await db.query('CREATE INDEX spontaneous_interest_by_member ON spontaneous_interests(member_id)');
    await db.query('ALTER TABLE push_jobs ADD COLUMN spontaneous_id INTEGER REFERENCES spontaneous_invitations(id) ON DELETE CASCADE');
    await db.query('CREATE INDEX spontaneous_push_jobs ON push_jobs(spontaneous_id) WHERE spontaneous_id IS NOT NULL');
  }

  async down(db: QueryRunner) {
    await db.query('DELETE FROM push_jobs WHERE spontaneous_id IS NOT NULL');
    await db.query('DROP INDEX spontaneous_push_jobs');
    await db.query('ALTER TABLE push_jobs DROP COLUMN spontaneous_id');
    await db.query('DROP TABLE spontaneous_interests');
    await db.query('DROP TABLE spontaneous_invitations');
  }
}
