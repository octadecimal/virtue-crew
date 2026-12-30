import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ChatClosedConversations1760000000051 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE chat_closed_conversations (
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      peer_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      closed_after_message_id INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (member_id, peer_id),
      CHECK (member_id <> peer_id)
    )`);
    await db.query('CREATE INDEX chat_closed_conversations_by_peer ON chat_closed_conversations(peer_id)');
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE chat_closed_conversations');
  }
}

export class ChatRoundupUpcoming1760000000050 implements MigrationInterface {
  async up(db: QueryRunner) {
    for (const [table, kinds] of [
      ['meetups', "'meetup', 'proposed-meetup'"],
      ['spontaneous_invitations', "'quick-invite'"],
    ]) {
      const source = `json_extract(entry.value, '$.kind') IN (${kinds}) AND json_extract(entry.value, '$.id') = OLD.id`;
      await db.query(`
        CREATE TRIGGER chat_roundup_remove_upcoming_${table} AFTER DELETE ON ${table}
        BEGIN
          UPDATE chat_daily_roundups SET snapshot = json_set(snapshot, '$.upcoming', json((
            SELECT json_group_array(json(entry.value)) FROM json_each(snapshot, '$.upcoming') entry WHERE NOT (${source})
          )))
          WHERE EXISTS (SELECT 1 FROM json_each(snapshot, '$.upcoming') entry WHERE ${source});
        END
      `);
    }
  }

  async down(db: QueryRunner) {
    await db.query('DROP TRIGGER chat_roundup_remove_upcoming_spontaneous_invitations');
    await db.query('DROP TRIGGER chat_roundup_remove_upcoming_meetups');
  }
}

export class ChatRoundupSnapshots1760000000048 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE chat_daily_roundups ADD COLUMN snapshot TEXT');
    for (const [table, kinds] of [
      ['meetups', "'meetup', 'proposed-meetup'"],
      ['spontaneous_invitations', "'quick-invite'"],
    ]) {
      const source = `json_extract(entry.value, '$.kind') IN (${kinds}) AND json_extract(entry.value, '$.id') = OLD.id`;
      await db.query(`
        CREATE TRIGGER chat_roundup_remove_${table} AFTER DELETE ON ${table}
        BEGIN
          UPDATE chat_daily_roundups SET snapshot = json_set(snapshot, '$.timed', json((
            SELECT json_group_array(json(entry.value)) FROM json_each(snapshot, '$.timed') entry WHERE NOT (${source})
          )))
          WHERE EXISTS (SELECT 1 FROM json_each(snapshot, '$.timed') entry WHERE ${source});
        END
      `);
    }
    await db.query(`
      CREATE TRIGGER chat_roundup_remove_idea_author AFTER UPDATE OF author_id ON activity_ideas
      WHEN OLD.author_id IS NOT NULL AND NEW.author_id IS NULL
      BEGIN
        UPDATE chat_daily_roundups SET snapshot = json_set(snapshot, '$.idea', NULL), idea_id = NULL
        WHERE idea_id = OLD.id AND snapshot IS NOT NULL;
      END
    `);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TRIGGER chat_roundup_remove_idea_author');
    await db.query('DROP TRIGGER chat_roundup_remove_spontaneous_invitations');
    await db.query('DROP TRIGGER chat_roundup_remove_meetups');
    await db.query('ALTER TABLE chat_daily_roundups DROP COLUMN snapshot');
  }
}

export class ChatRoundupEditions1760000000047 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE chat_daily_roundups_new (
      id INTEGER PRIMARY KEY,
      roundup_date TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      timed_sources TEXT NOT NULL,
      idea_id INTEGER,
      edition TEXT NOT NULL DEFAULT 'morning' CHECK (edition IN ('morning', 'afternoon')),
      UNIQUE (roundup_date, edition)
    )`);
    await db.query(`INSERT INTO chat_daily_roundups_new(id, roundup_date, created_at, timed_sources, idea_id)
      SELECT id, roundup_date, created_at, timed_sources, idea_id FROM chat_daily_roundups`);
    await db.query('DROP TABLE chat_daily_roundups');
    await db.query('ALTER TABLE chat_daily_roundups_new RENAME TO chat_daily_roundups');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE chat_daily_roundups RENAME TO chat_daily_roundups_editions');
    await new ChatDailyRoundups1760000000045().up(db);
    await db.query(`INSERT INTO chat_daily_roundups(id, roundup_date, created_at, timed_sources, idea_id)
      SELECT id, roundup_date, created_at, timed_sources, idea_id FROM chat_daily_roundups_editions
      WHERE edition = 'morning'`);
    await db.query('DROP TABLE chat_daily_roundups_editions');
  }
}

export class ChatDailyRoundups1760000000045 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE chat_daily_roundups (
      id INTEGER PRIMARY KEY,
      roundup_date TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      timed_sources TEXT NOT NULL,
      idea_id INTEGER
    )`);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE chat_daily_roundups');
  }
}

export class ChatMeetupPhotos1760000000041 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE chat_messages ADD COLUMN shared_meetup_photo_id INTEGER');
    await db.query('ALTER TABLE chat_messages ADD COLUMN shared_photo_meetup_id INTEGER');
    await db.query('ALTER TABLE message_reports ADD COLUMN shared_meetup_photo_id INTEGER');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE message_reports DROP COLUMN shared_meetup_photo_id');
    await db.query('ALTER TABLE chat_messages DROP COLUMN shared_photo_meetup_id');
    await db.query('ALTER TABLE chat_messages DROP COLUMN shared_meetup_photo_id');
  }
}

export class ChatDailyTips1760000000041 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE chat_daily_tips (
      id INTEGER PRIMARY KEY,
      tip_date TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    )`);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE chat_daily_tips');
  }
}

export class SoberDateReminders1760000000040 implements MigrationInterface {
  async up(db: QueryRunner) {
    const [sequence]: { seq: number }[] = await db.query("SELECT seq FROM sqlite_sequence WHERE name = 'member_reminders'");
    await db.query(`CREATE TABLE member_reminders_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('schedule', 'notifications', 'sobriety')),
      UNIQUE (member_id, kind)
    )`);
    await db.query('INSERT INTO member_reminders_new SELECT * FROM member_reminders');
    await db.query('DROP TABLE member_reminders');
    await db.query('ALTER TABLE member_reminders_new RENAME TO member_reminders');
    if (sequence) {
      await db.query("DELETE FROM sqlite_sequence WHERE name = 'member_reminders'");
      await db.query("INSERT INTO sqlite_sequence(name, seq) VALUES ('member_reminders', ?)", [sequence.seq]);
    }
  }

  async down(db: QueryRunner) {
    const [sequence]: { seq: number }[] = await db.query("SELECT seq FROM sqlite_sequence WHERE name = 'member_reminders'");
    await db.query(`CREATE TABLE member_reminders_old (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('schedule', 'notifications')),
      UNIQUE (member_id, kind)
    )`);
    await db.query("INSERT INTO member_reminders_old SELECT * FROM member_reminders WHERE kind != 'sobriety'");
    await db.query('DROP TABLE member_reminders');
    await db.query('ALTER TABLE member_reminders_old RENAME TO member_reminders');
    if (sequence) {
      await db.query("DELETE FROM sqlite_sequence WHERE name = 'member_reminders'");
      await db.query("INSERT INTO sqlite_sequence(name, seq) VALUES ('member_reminders', ?)", [sequence.seq]);
    }
  }
}
export { HomeActivity1760000000038, HomeMeetupChangeDetails1760000000049 } from './migrations/home';

export class ActivityIdeas1760000000034 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE activity_ideas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        author_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        description TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        volunteer_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
        closed_at INTEGER,
        closed_reason TEXT CHECK (closed_reason IN ('closed', 'converted')),
        meetup_id INTEGER UNIQUE REFERENCES meetups(id) ON DELETE SET NULL
      )
    `);
    await db.query(`
      CREATE TABLE activity_idea_interests (
        idea_id INTEGER NOT NULL REFERENCES activity_ideas(id) ON DELETE CASCADE,
        member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        PRIMARY KEY (idea_id, member_id)
      )
    `);
    await db.query('CREATE INDEX activity_idea_interests_member ON activity_idea_interests(member_id)');
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE activity_idea_interests');
    await db.query('DROP TABLE activity_ideas');
  }
}
import { backfillMentionHandles } from './mention-handles';
import { rootUsername } from './root-admin';
import { formatMeetupTime, legacyTimeZone, minute, wallMinute } from './schedule';

export class MemberAvailabilityExceptions1760000000032 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE member_availability_exceptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      start INTEGER NOT NULL,
      end INTEGER NOT NULL,
      CHECK (start < end)
    )`);
    await db.query('CREATE INDEX availability_exceptions_by_member ON member_availability_exceptions(member_id, start, end)');
    await db.query('CREATE INDEX availability_exceptions_by_end ON member_availability_exceptions(end)');
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE member_availability_exceptions');
  }
}

export class InitialSchema1760000000000 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE members (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      share_phone INTEGER NOT NULL DEFAULT 1,
      share_chat INTEGER NOT NULL DEFAULT 1,
      areas TEXT NOT NULL DEFAULT '[]',
      is_admin INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    )`);
    await db.query(`CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      member_id INTEGER NOT NULL REFERENCES members(id),
      expires_at INTEGER NOT NULL
    )`);
    await db.query('CREATE INDEX sessions_by_member ON sessions(member_id)');

    await db.query(`CREATE TABLE access_links (
      id INTEGER PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL CHECK (kind IN ('invite', 'reset')),
      target_id INTEGER REFERENCES members(id),
      created_by INTEGER NOT NULL REFERENCES members(id),
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_by INTEGER REFERENCES members(id),
      used_at INTEGER,
      revoked_at INTEGER,
      CHECK ((kind = 'reset') = (target_id IS NOT NULL))
    )`);

    await db.query(`CREATE TABLE meetups (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL,
      organizer_id INTEGER NOT NULL REFERENCES members(id),
      confirmed_start INTEGER
    )`);
    await db.query(`CREATE TABLE availability (
      meetup_id INTEGER NOT NULL REFERENCES meetups(id),
      member_id INTEGER NOT NULL REFERENCES members(id),
      start INTEGER NOT NULL,
      end INTEGER NOT NULL,
      PRIMARY KEY (meetup_id, member_id, start, end),
      CHECK (start < end)
    )`);
    await db.query('CREATE INDEX availability_by_member ON availability(member_id, start, end)');
  }

  async down(db: QueryRunner) {
    for (const table of ['availability', 'meetups', 'access_links', 'sessions', 'members']) {
      await db.query(`DROP TABLE ${table}`);
    }
  }
}

export class MemberAvailability1760000000001 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query("ALTER TABLE members ADD COLUMN weekly_availability TEXT NOT NULL DEFAULT '[]'");
    await db.query(`CREATE TABLE member_availability (
      member_id INTEGER NOT NULL REFERENCES members(id),
      start INTEGER NOT NULL,
      end INTEGER NOT NULL,
      PRIMARY KEY (member_id, start, end),
      CHECK (start < end)
    )`);
    await db.query(`
      INSERT INTO member_availability (member_id, start, end)
      SELECT DISTINCT member_id, start, end FROM availability
    `);
    await db.query('DROP TABLE availability');
  }

  async down() {
    throw new Error('Member availability no longer records which meetup a window came from.');
  }
}

export class RootAdmin1760000000002 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`ALTER TABLE members ADD COLUMN root_credential_id TEXT CHECK (
      root_credential_id IS NULL OR (
        username = '${rootUsername}' AND password_hash = '' AND active = 1 AND is_admin = 1
      )
    )`);
  }

  async down() {
    throw new Error('Removing the root admin credential marker requires an operator to retire the root account first.');
  }
}

export class MemberLastLogin1760000000003 implements MigrationInterface {
  async up(db: QueryRunner) {
    // The earlier Developer preview added this column under a different migration ID.
    if (await db.hasColumn('members', 'last_login_at')) return;
    await db.query('ALTER TABLE members ADD COLUMN last_login_at INTEGER');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE members DROP COLUMN last_login_at');
  }
}

export class MemberProfileEdited1760000000004 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE members ADD COLUMN has_edited_profile INTEGER NOT NULL DEFAULT 0');
    // Legacy saves that kept or restored all profile defaults left no record.
    await db.query(`
      UPDATE members SET has_edited_profile = 1
      WHERE display_name COLLATE BINARY <> username OR phone <> '' OR share_phone <> 1 OR share_chat <> 1 OR areas <> '[]'
    `);
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE members DROP COLUMN has_edited_profile');
  }
}

export class MeetupSpot1760000000005 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE meetups ADD COLUMN meeting_spot TEXT');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE meetups DROP COLUMN meeting_spot');
  }
}

export class MemberEmail1760000000005 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query("ALTER TABLE members ADD COLUMN email TEXT NOT NULL DEFAULT ''");
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE members DROP COLUMN email');
  }
}

export class MemberEmailSharing1760000000006 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE members ADD COLUMN share_email INTEGER NOT NULL DEFAULT 1');
    // Previously saved addresses were private when their owners entered them.
    await db.query("UPDATE members SET share_email = 0 WHERE email <> ''");
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE members DROP COLUMN share_email');
  }
}

export class MemberPhoto1760000000006 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE member_photos (
      member_id INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
      jpeg BLOB NOT NULL,
      version TEXT NOT NULL
    )`);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE member_photos');
  }
}

export class MemberAboutMe1760000000007 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query("ALTER TABLE members ADD COLUMN about_me TEXT NOT NULL DEFAULT ''");
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE members DROP COLUMN about_me');
  }
}

export class MeetupProposals1760000000008 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE meetups ADD COLUMN proposed_start INTEGER');
    await db.query('ALTER TABLE meetups ADD COLUMN proposal_version INTEGER NOT NULL DEFAULT 0');
    await db.query(`CREATE TABLE meetup_rsvps (
      meetup_id INTEGER NOT NULL REFERENCES meetups(id) ON DELETE CASCADE,
      proposal_version INTEGER NOT NULL,
      member_id INTEGER NOT NULL REFERENCES members(id),
      answer TEXT NOT NULL CHECK (answer IN ('yes', 'maybe', 'no')),
      PRIMARY KEY (meetup_id, member_id)
    )`);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE meetup_rsvps');
    await db.query('ALTER TABLE meetups DROP COLUMN proposal_version');
    await db.query('ALTER TABLE meetups DROP COLUMN proposed_start');
  }
}

export class DemoDataProvenance1760000000008 implements MigrationInterface {
  async up(db: QueryRunner) {
    for (const table of ['members', 'meetups', 'member_availability', 'member_photos']) {
      await db.query(`ALTER TABLE ${table} ADD COLUMN is_seeded INTEGER NOT NULL DEFAULT 0`);
    }
    await db.query('ALTER TABLE members ADD COLUMN seed_profile_edited INTEGER NOT NULL DEFAULT 0');
    await db.query('ALTER TABLE members ADD COLUMN seed_weekly_edited INTEGER NOT NULL DEFAULT 0');
    await db.query('ALTER TABLE members ADD COLUMN seed_access_edited INTEGER NOT NULL DEFAULT 0');
    await db.query('ALTER TABLE members ADD COLUMN seed_password INTEGER NOT NULL DEFAULT 0');
    await db.query("ALTER TABLE members ADD COLUMN seed_fields TEXT NOT NULL DEFAULT '[]'");
    await db.query("ALTER TABLE members ADD COLUMN seed_weekly_rules TEXT NOT NULL DEFAULT '[]'");
    await db.query('ALTER TABLE meetups ADD COLUMN seed_confirmed INTEGER NOT NULL DEFAULT 0');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE meetups DROP COLUMN seed_confirmed');
    await db.query('ALTER TABLE members DROP COLUMN seed_weekly_rules');
    await db.query('ALTER TABLE members DROP COLUMN seed_fields');
    await db.query('ALTER TABLE members DROP COLUMN seed_password');
    await db.query('ALTER TABLE members DROP COLUMN seed_access_edited');
    await db.query('ALTER TABLE members DROP COLUMN seed_weekly_edited');
    await db.query('ALTER TABLE members DROP COLUMN seed_profile_edited');
    for (const table of ['members', 'meetups', 'member_availability', 'member_photos']) {
      await db.query(`ALTER TABLE ${table} DROP COLUMN is_seeded`);
    }
  }
}

export class MemberContactAudiences1760000000009 implements MigrationInterface {
  async up(db: QueryRunner) {
    for (const field of ['phone', 'email']) {
      await db.query(`ALTER TABLE members ADD COLUMN ${field}_audience TEXT NOT NULL DEFAULT 'everyone'
        CHECK (${field}_audience IN ('everyone', 'selected', 'onlyMe'))`);
      await db.query(`UPDATE members SET ${field}_audience = 'onlyMe' WHERE share_${field} <> 1`);
    }
    await db.query(`CREATE TABLE member_contact_grants (
      owner_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      field TEXT NOT NULL CHECK (field IN ('phone', 'email')),
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      PRIMARY KEY (owner_id, field, member_id),
      CHECK (owner_id <> member_id)
    )`);
    await db.query('CREATE INDEX contact_grants_by_member ON member_contact_grants(member_id)');
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE member_contact_grants');
    await db.query('ALTER TABLE members DROP COLUMN email_audience');
    await db.query('ALTER TABLE members DROP COLUMN phone_audience');
  }
}

export class MeetupDescription1760000000010 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE meetups ADD COLUMN description TEXT');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE meetups DROP COLUMN description');
  }
}

export class MeetupManagement1760000000011 implements MigrationInterface {
  async up(db: QueryRunner) {
    // Preview databases already have the management schema and its ID sequence.
    const [preview] = await db.query('DELETE FROM migrations WHERE name = ? RETURNING id', ['MeetupManagement1760000000010']);
    if (preview) return;
    await this.rebuild(db, true);
  }

  async down(db: QueryRunner) {
    // TypeORM's revert starts a transaction before pausing foreign keys, so preserve rows dropped by the cascade.
    await db.query('CREATE TEMP TABLE meetup_rsvp_backup AS SELECT * FROM meetup_rsvps');
    await this.rebuild(db, false);
    await db.query(`
      INSERT INTO meetup_rsvps(meetup_id, proposal_version, member_id, answer)
      SELECT meetup_id, proposal_version, member_id, answer FROM temp.meetup_rsvp_backup WHERE true
      ON CONFLICT(meetup_id, member_id) DO NOTHING
    `);
    await db.query('DROP TABLE temp.meetup_rsvp_backup');
  }

  private async rebuild(db: QueryRunner, management: boolean) {
    // Copy before dropping so the RSVP foreign key keeps its original table name.
    await db.query(`CREATE TABLE meetups_replacement (
      id INTEGER PRIMARY KEY ${management ? 'AUTOINCREMENT' : ''},
      title TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL,
      organizer_id INTEGER NOT NULL REFERENCES members(id),
      confirmed_start INTEGER,
      meeting_spot TEXT,
      proposed_start INTEGER,
      proposal_version INTEGER NOT NULL DEFAULT 0,
      is_seeded INTEGER NOT NULL DEFAULT 0,
      seed_confirmed INTEGER NOT NULL DEFAULT 0,
      description TEXT
      ${management ? ', seed_edited INTEGER NOT NULL DEFAULT 0' : ''}
    )`);
    const columns = 'id, title, start_date, end_date, duration_minutes, organizer_id, confirmed_start, meeting_spot, ' +
      'proposed_start, proposal_version, is_seeded, seed_confirmed, description';
    await db.query(`INSERT INTO meetups_replacement (${columns}) SELECT ${columns} FROM meetups`);
    await db.query('DROP TABLE meetups');
    await db.query('ALTER TABLE meetups_replacement RENAME TO meetups');
  }
}

export class ChatMessages1760000000010 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      client_id TEXT NOT NULL,
      member_low INTEGER REFERENCES members(id) ON DELETE CASCADE,
      member_high INTEGER REFERENCES members(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (sender_id, client_id),
      CHECK (
        (member_low IS NULL AND member_high IS NULL) OR
        (member_low IS NOT NULL AND member_high IS NOT NULL AND member_low < member_high
          AND sender_id IN (member_low, member_high))
      )
    )`);
    await db.query('CREATE INDEX messages_by_conversation ON chat_messages(member_low, member_high, id)');
    await db.query('CREATE INDEX messages_by_peer ON chat_messages(member_high, member_low, id)');
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE chat_messages');
  }
}

export class InviteRecipient1760000000012 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE access_links ADD COLUMN recipient_name TEXT');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE access_links DROP COLUMN recipient_name');
  }
}

export class AdminRecordIdSequences1760000000013 implements MigrationInterface {
  async up(db: QueryRunner) {
    for (const table of ['members', 'access_links']) {
      const [{ sql }] = await db.manager.query<{ sql: string }[]>(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?", [table],
      );
      // Reuse the migrated schema so existing constraints, defaults and column order survive the copy.
      const declaration = /^CREATE TABLE (?:"\w+"|\w+)\s*\(\s*id INTEGER PRIMARY KEY(\s+AUTOINCREMENT)?\b/i.exec(sql);
      if (!declaration) throw new Error(`Cannot migrate the ID sequence: unexpected ${table} schema.`);
      if (declaration[1]) continue;
      const schemaObjects = await db.manager.query<{ sql: string }[]>(`
        SELECT sql FROM sqlite_schema WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL
      `, [table]);
      await db.query(sql.replace(declaration[0], `CREATE TABLE ${table}_replacement (id INTEGER PRIMARY KEY AUTOINCREMENT`));
      await db.query(`INSERT INTO ${table}_replacement SELECT * FROM ${table}`);
      await db.query(`DROP TABLE ${table}`);
      await db.query(`ALTER TABLE ${table}_replacement RENAME TO ${table}`);
      for (const { sql } of schemaObjects) await db.query(sql);
    }
    if ((await db.query('PRAGMA foreign_key_check')).length) throw new Error('ID sequence migration violated a foreign key.');
  }

  async down() {
    // Earlier releases support this schema. Keep the sequence so deleted IDs stay retired on rollback.
  }
}

export class MemberSetup1760000000013 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE members ADD COLUMN setup_required INTEGER NOT NULL DEFAULT 0 CHECK (setup_required IN (0, 1))');
    await db.query('ALTER TABLE members ADD COLUMN setup_step INTEGER NOT NULL DEFAULT 0 CHECK (setup_step BETWEEN 0 AND 7)');
    await db.query('ALTER TABLE members ADD COLUMN setup_skipped_free_time INTEGER NOT NULL DEFAULT 0 CHECK (setup_skipped_free_time IN (0, 1))');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE members DROP COLUMN setup_skipped_free_time');
    await db.query('ALTER TABLE members DROP COLUMN setup_step');
    await db.query('ALTER TABLE members DROP COLUMN setup_required');
  }
}

export class MemberSetupName1760000000014 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE members ADD COLUMN setup_name_pending INTEGER NOT NULL DEFAULT 0 CHECK (setup_name_pending IN (0, 1))');
    await db.query(`
      UPDATE members SET setup_name_pending = 1
      WHERE setup_required = 1 AND setup_step IN (1, 2)
        AND has_edited_profile = 0 AND display_name = 'Crew member'
        AND EXISTS (SELECT 1 FROM access_links WHERE kind = 'invite' AND used_by = members.id)
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE members DROP COLUMN setup_name_pending');
  }
}

export class MemberSetupOnNextOpen1760000000015 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE members ADD COLUMN setup_on_next_open INTEGER NOT NULL DEFAULT 0 CHECK (setup_on_next_open IN (0, 1))');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE members DROP COLUMN setup_on_next_open');
  }
}

export class ChatMessageActions1760000000015 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE chat_messages ADD COLUMN edited_at INTEGER');
    await db.query('ALTER TABLE chat_messages ADD COLUMN deleted_at INTEGER');
    await db.query('ALTER TABLE chat_messages ADD COLUMN deleted_by_name TEXT');
    await db.query('ALTER TABLE chat_messages ADD COLUMN original_body_hash TEXT');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE chat_messages DROP COLUMN original_body_hash');
    await db.query('ALTER TABLE chat_messages DROP COLUMN deleted_by_name');
    await db.query('ALTER TABLE chat_messages DROP COLUMN deleted_at');
    await db.query('ALTER TABLE chat_messages DROP COLUMN edited_at');
  }
}

export class MemberSetupCrewCode1760000000016 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    // Keep saved step numbers valid for members resuming after a release rollback.
    await db.query('ALTER TABLE members ADD COLUMN setup_at_crew_code INTEGER NOT NULL DEFAULT 0 CHECK (setup_at_crew_code IN (0, 1))');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE members DROP COLUMN setup_at_crew_code');
  }
}

export class PushNotifications1760000000015 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE push_identity (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      public_key TEXT NOT NULL,
      private_key TEXT NOT NULL
    )`);
    await db.query(`CREATE TABLE push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      endpoint TEXT NOT NULL UNIQUE,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      session_hash TEXT NOT NULL UNIQUE REFERENCES sessions(token_hash) ON DELETE CASCADE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      categories TEXT NOT NULL,
      expires_at INTEGER
    )`);
    await db.query('CREATE INDEX push_subscriptions_by_member ON push_subscriptions(member_id)');
    await db.query(`CREATE TABLE push_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subscription_id INTEGER REFERENCES push_subscriptions(id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      tag TEXT NOT NULL,
      payload TEXT NOT NULL,
      deliver_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      available_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 0,
      CHECK (subscription_id IS NOT NULL OR category = 'reminder')
    )`);
    await db.query(`CREATE UNIQUE INDEX grouped_push_jobs ON push_jobs(subscription_id, category, tag)
      WHERE category IN ('crew', 'rsvp', 'reminder') AND subscription_id IS NOT NULL`);
    await db.query('CREATE UNIQUE INDEX scheduled_push_jobs ON push_jobs(member_id, category, tag) WHERE subscription_id IS NULL');
    await db.query('CREATE INDEX push_jobs_by_subscription ON push_jobs(subscription_id)');
    await db.query('CREATE INDEX push_jobs_due ON push_jobs(available_at)');
    await db.query('CREATE INDEX push_jobs_by_tag ON push_jobs(tag, category)');

    const reminders: { meetup_id: number; member_id: number; title: string; confirmed_start: number }[] = await db.query(`
      WITH upcoming AS (
        SELECT id, title, organizer_id, proposal_version, confirmed_start FROM meetups WHERE confirmed_start > ?
      ), attendees AS (
        SELECT id AS meetup_id, organizer_id AS member_id FROM upcoming
        UNION
        SELECT u.id, r.member_id FROM upcoming u JOIN meetup_rsvps r
          ON r.meetup_id = u.id AND r.proposal_version = u.proposal_version WHERE r.answer IN ('yes', 'maybe')
      )
      SELECT a.meetup_id, a.member_id, u.title, u.confirmed_start FROM attendees a
        JOIN upcoming u ON u.id = a.meetup_id JOIN members m ON m.id = a.member_id WHERE m.active = 1
    `, [Date.now()]);
    for (const reminder of reminders) {
      const tag = `meetup-${reminder.meetup_id}`;
      const at = reminder.confirmed_start - 60 * minute;
      const payload = JSON.stringify({
        title: 'Meetup reminder', body: `${reminder.title} starts at ${formatMeetupTime(reminder.confirmed_start, legacyTimeZone)}.`,
        url: `/meetups/${reminder.meetup_id}`, tag, memberId: reminder.member_id,
      });
      await db.query(`
        INSERT INTO push_jobs(member_id, category, tag, payload, deliver_at, expires_at, available_at)
        VALUES (?, 'reminder', ?, ?, ?, ?, ?)
      `, [reminder.member_id, tag, payload, at, reminder.confirmed_start, at]);
    }
  }

  async down(db: QueryRunner) {
    for (const table of ['push_jobs', 'push_subscriptions', 'push_identity']) await db.query(`DROP TABLE ${table}`);
  }
}

export class MemberNotificationSetup1760000000016 implements MigrationInterface {
  async up(db: QueryRunner) {
    await this.changeStepLimit(db, 8);
  }

  async down(db: QueryRunner) {
    await this.changeStepLimit(db, 7);
  }

  private async changeStepLimit(db: QueryRunner, max: number) {
    await db.query('CREATE TEMP TABLE setup_progress (id INTEGER PRIMARY KEY, step INTEGER NOT NULL)');
    await db.query('INSERT INTO setup_progress SELECT id, MIN(setup_step, ?) FROM members WHERE setup_step > 0', [max]);
    await db.query('ALTER TABLE members DROP COLUMN setup_step');
    await db.query(`ALTER TABLE members ADD COLUMN setup_step INTEGER NOT NULL DEFAULT 0 CHECK (setup_step BETWEEN 0 AND ${max})`);
    await db.query('UPDATE members SET setup_step = step FROM setup_progress WHERE members.id = setup_progress.id');
    await db.query('DROP TABLE temp.setup_progress');
  }
}

export class ChatJoinNotices1760000000017 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`ALTER TABLE chat_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'message' CHECK (
      kind = 'message' OR (kind = 'member-joined' AND member_low IS NULL AND member_high IS NULL
        AND client_id = '' AND body = '')
    )`);
  }

  async down(db: QueryRunner) {
    await db.query("DELETE FROM chat_messages WHERE kind = 'member-joined'");
    await db.query('ALTER TABLE chat_messages DROP COLUMN kind');
  }
}

export class AdminActivity1760000000018 implements MigrationInterface {
  async up(db: QueryRunner) {
    // Account IDs remain usable after deletion and member IDs are never reused.
    await db.query(`CREATE TABLE admin_activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at INTEGER NOT NULL,
      type TEXT NOT NULL,
      account_id INTEGER NOT NULL,
      actor_id INTEGER,
      previous_name TEXT,
      display_name TEXT,
      reason TEXT
    )`);
    await db.query('CREATE INDEX admin_activity_order ON admin_activity(created_at DESC, id DESC)');
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE admin_activity');
  }
}

export class VirtualMeetups1760000000019 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query("ALTER TABLE meetups ADD COLUMN meetup_type TEXT NOT NULL DEFAULT 'inPerson' CHECK (meetup_type IN ('inPerson', 'virtual'))");
    await db.query('ALTER TABLE meetups ADD COLUMN daily_room_name TEXT');
    await db.query('ALTER TABLE meetups ADD COLUMN daily_room_url TEXT');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE meetups DROP COLUMN daily_room_url');
    await db.query('ALTER TABLE meetups DROP COLUMN daily_room_name');
    await db.query('ALTER TABLE meetups DROP COLUMN meetup_type');
  }
}

export class ChatMentions1760000000019 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query("ALTER TABLE chat_messages ADD COLUMN mentions_json TEXT NOT NULL DEFAULT '[]'");
    await db.query(`ALTER TABLE members ADD COLUMN mention_handle TEXT COLLATE NOCASE CHECK (
      length(mention_handle) BETWEEN 1 AND 64 AND mention_handle NOT GLOB '*[^a-z0-9-]*' AND mention_handle <> 'all'
    )`);
    await db.query('CREATE UNIQUE INDEX members_by_mention_handle ON members(mention_handle)');
    await backfillMentionHandles(db);
  }

  async down(db: QueryRunner) {
    await db.query('DROP INDEX members_by_mention_handle');
    await db.query('ALTER TABLE members DROP COLUMN mention_handle');
    await db.query('ALTER TABLE chat_messages DROP COLUMN mentions_json');
  }
}

export class MemberLastActive1760000000019 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE members ADD COLUMN last_active_at INTEGER');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE members DROP COLUMN last_active_at');
  }
}

export class ChatPhotos1760000000020 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE chat_messages ADD COLUMN photo_hash TEXT');
    await db.query('CREATE TABLE chat_photos (message_id INTEGER PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE, jpeg BLOB NOT NULL)');
  }
  async down(db: QueryRunner) {
    await db.query('DROP TABLE chat_photos');
    await db.query('ALTER TABLE chat_messages DROP COLUMN photo_hash');
  }
}

export class ChatReactions1760000000020 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE chat_messages ADD COLUMN reaction_revision INTEGER NOT NULL DEFAULT 0');
    await db.query(`CREATE TABLE chat_reactions (
      message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      PRIMARY KEY (message_id, member_id, emoji)
    )`);
    await db.query('CREATE INDEX chat_reactions_by_member ON chat_reactions(member_id)');
    // Cascades from member deletion also advance the message snapshot revision.
    await db.query(`CREATE TRIGGER chat_reaction_added AFTER INSERT ON chat_reactions BEGIN
      UPDATE chat_messages SET reaction_revision = reaction_revision + 1 WHERE id = NEW.message_id;
    END`);
    await db.query(`CREATE TRIGGER chat_reaction_removed AFTER DELETE ON chat_reactions BEGIN
      UPDATE chat_messages SET reaction_revision = reaction_revision + 1 WHERE id = OLD.message_id;
    END`);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE chat_reactions');
    await db.query('ALTER TABLE chat_messages DROP COLUMN reaction_revision');
  }
}

export class NotificationReminders1760000000021 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE members ADD COLUMN notification_prompt_at INTEGER');
    await db.query(`CREATE TABLE push_checkin_schedule (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_slot INTEGER NOT NULL
    )`);
  }

  async down(db: QueryRunner) {
    await db.query("DELETE FROM push_jobs WHERE category = 'checkin'");
    await db.query('DROP TABLE push_checkin_schedule');
    await db.query('ALTER TABLE members DROP COLUMN notification_prompt_at');
  }
}

export class MemberReminders1760000000022 implements MigrationInterface {
  async up(db: QueryRunner) {
    // The reminder preview already used this schema under an earlier migration name.
    await db.query(`CREATE TABLE IF NOT EXISTS member_reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('schedule', 'notifications')),
      UNIQUE (member_id, kind)
    )`);
  }

  async down(db: QueryRunner) {
    const previous = await db.query('SELECT 1 FROM migrations WHERE name = ?', ['MemberReminders1760000000019']);
    if (!previous.length) await db.query('DROP TABLE member_reminders');
  }
}

export class ScheduleTimeZones1760000000023 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE members ADD COLUMN home_time_zone TEXT');
    await db.query("UPDATE members SET home_time_zone = 'America/Los_Angeles'");
    await db.query("ALTER TABLE meetups ADD COLUMN planning_time_zone TEXT NOT NULL DEFAULT 'America/Los_Angeles'");
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE meetups DROP COLUMN planning_time_zone');
    await db.query('ALTER TABLE members DROP COLUMN home_time_zone');
  }
}

export class ChatReplies1760000000024 implements MigrationInterface {
  async up(db: QueryRunner) {
    // Keep the original's non-reusable ID after removal for tombstones and safe retries.
    await db.query('ALTER TABLE chat_messages ADD COLUMN reply_to_id INTEGER');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE chat_messages DROP COLUMN reply_to_id');
  }
}

export class ChatConversationDetails1760000000024 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE chat_messages ADD COLUMN shared_meetup_id INTEGER');
    await db.query('ALTER TABLE members ADD COLUMN chat_read_baseline INTEGER NOT NULL DEFAULT 0');
    await db.query('UPDATE members SET chat_read_baseline = COALESCE((SELECT MAX(id) FROM chat_messages), 0)');
    await db.query(`CREATE TRIGGER initialize_chat_read_baseline AFTER INSERT ON members BEGIN
      UPDATE members SET chat_read_baseline = COALESCE((SELECT MAX(id) FROM chat_messages), 0) WHERE id = NEW.id;
    END`);
    await db.query(`CREATE TABLE chat_read_cursors (
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      peer_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      last_read_id INTEGER NOT NULL,
      PRIMARY KEY (member_id, peer_id)
    )`);
    await db.query('CREATE INDEX chat_read_cursors_by_peer ON chat_read_cursors(peer_id)');
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE chat_read_cursors');
    await db.query('DROP TRIGGER initialize_chat_read_baseline');
    await db.query('ALTER TABLE members DROP COLUMN chat_read_baseline');
    await db.query('ALTER TABLE chat_messages DROP COLUMN shared_meetup_id');
  }
}

const checkinZoneTrigger = `CREATE TRIGGER push_checkin_zone_changed AFTER UPDATE OF time_zone ON push_subscriptions
  WHEN OLD.time_zone <> NEW.time_zone
  BEGIN
    DELETE FROM push_jobs WHERE subscription_id = NEW.id AND category = 'checkin';
  END`;

export class DeviceCheckinTimeZones1760000000025 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query("ALTER TABLE push_subscriptions ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'America/Los_Angeles'");
    await db.query(`CREATE TABLE push_checkin_slots (
      session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
      slot INTEGER NOT NULL,
      PRIMARY KEY (session_hash, slot)
    )`);
    await db.query(checkinZoneTrigger);
    const [previous]: { last_slot: number }[] = await db.query('SELECT last_slot FROM push_checkin_schedule WHERE id = 1');
    if (previous) {
      await db.query(`
        INSERT INTO push_checkin_slots(session_hash, slot)
        SELECT p.session_hash, ? FROM push_subscriptions p
        WHERE EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = 'checkin')
      `, [wallMinute(previous.last_slot, legacyTimeZone)]);
    }
  }

  async down(db: QueryRunner) {
    await db.query('DROP TRIGGER push_checkin_zone_changed');
    await db.query('DROP TABLE push_checkin_slots');
    await db.query('ALTER TABLE push_subscriptions DROP COLUMN time_zone');
  }
}

export class MemberBoundaries1760000000026 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE member_blocks (
      owner_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      peer_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      PRIMARY KEY (owner_id, peer_id),
      CHECK (owner_id <> peer_id)
    )`);
    await db.query('CREATE INDEX member_blocks_by_peer ON member_blocks(peer_id)');
    await db.query(`CREATE TABLE chat_mutes (
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      peer_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      PRIMARY KEY (member_id, peer_id)
    )`);
    await db.query('CREATE INDEX chat_mutes_by_peer ON chat_mutes(peer_id)');
    await db.query(`CREATE TABLE message_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reporter_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
      sender_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
      source_message_id INTEGER NOT NULL,
      reporter_name TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      is_direct INTEGER NOT NULL,
      body TEXT NOT NULL,
      jpeg BLOB,
      reason TEXT NOT NULL,
      sent_at INTEGER NOT NULL,
      submitted_at INTEGER NOT NULL,
      resolved_at INTEGER,
      UNIQUE (reporter_id, source_message_id)
    )`);
    await db.query('CREATE INDEX message_reports_by_time ON message_reports(submitted_at)');
    await db.query('CREATE INDEX message_reports_by_reporter_time ON message_reports(reporter_id, submitted_at)');
    await db.query('CREATE INDEX message_reports_by_sender ON message_reports(sender_id)');
    await db.query('ALTER TABLE push_jobs ADD COLUMN actor_id INTEGER REFERENCES members(id) ON DELETE CASCADE');
    await db.query('ALTER TABLE push_jobs ADD COLUMN chat_peer_id INTEGER REFERENCES members(id) ON DELETE CASCADE');
    await db.query("CREATE INDEX chat_push_jobs_by_recipient ON push_jobs(member_id) WHERE category IN ('crew', 'direct', 'mention', 'reaction')");
    // Legacy targeted jobs lack a verified actor and cannot be checked against a block.
    await db.query("DELETE FROM push_jobs WHERE category IN ('direct', 'mention', 'reaction')");
  }

  async down(db: QueryRunner) {
    await db.query('DROP INDEX chat_push_jobs_by_recipient');
    await db.query('ALTER TABLE push_jobs DROP COLUMN chat_peer_id');
    await db.query('ALTER TABLE push_jobs DROP COLUMN actor_id');
    await db.query('DROP TABLE message_reports');
    await db.query('DROP TABLE chat_mutes');
    await db.query('DROP TABLE member_blocks');
  }
}

export class DeviceNotificationTiming1760000000027 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE push_subscriptions ADD COLUMN quiet_from TEXT');
    await db.query('ALTER TABLE push_subscriptions ADD COLUMN quiet_until TEXT');
    await db.query('ALTER TABLE push_subscriptions ADD COLUMN snooze_until INTEGER');
    await db.query("ALTER TABLE push_subscriptions ADD COLUMN checkin_first TEXT NOT NULL DEFAULT '08:30'");
    await db.query("ALTER TABLE push_subscriptions ADD COLUMN checkin_second TEXT NOT NULL DEFAULT '18:30'");
  }

  async down(db: QueryRunner) {
    for (const column of ['quiet_from', 'quiet_until', 'snooze_until', 'checkin_first', 'checkin_second']) {
      await db.query(`ALTER TABLE push_subscriptions DROP COLUMN ${column}`);
    }
  }
}

export class ChatPolls1760000000028 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE chat_polls (
      message_id INTEGER PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
      options_json TEXT NOT NULL,
      closed_at INTEGER,
      revision INTEGER NOT NULL DEFAULT 0
    )`);
    await db.query(`CREATE TABLE chat_poll_votes (
      message_id INTEGER NOT NULL REFERENCES chat_polls(message_id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      option_id INTEGER NOT NULL CHECK (option_id BETWEEN 1 AND 6),
      PRIMARY KEY (message_id, member_id)
    )`);
    await db.query('CREATE INDEX chat_poll_votes_by_member ON chat_poll_votes(member_id)');
    for (const [operation, row] of [['INSERT', 'NEW'], ['UPDATE', 'NEW'], ['DELETE', 'OLD']]) {
      await db.query(`CREATE TRIGGER chat_poll_vote_${operation.toLowerCase()} AFTER ${operation} ON chat_poll_votes BEGIN
        UPDATE chat_polls SET revision = revision + 1 WHERE message_id = ${row}.message_id;
      END`);
    }
    await db.query(`CREATE TRIGGER chat_poll_message_removed AFTER UPDATE OF deleted_at ON chat_messages
      WHEN NEW.deleted_at IS NOT NULL BEGIN
        DELETE FROM chat_polls WHERE message_id = NEW.id;
      END`);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TRIGGER chat_poll_message_removed');
    await db.query('DROP TABLE chat_poll_votes');
    await db.query('DROP TABLE chat_polls');
  }
}

export class ChatPollResultVisibility1760000000029 implements MigrationInterface {
  async up(db: QueryRunner) {
    // Existing polls already displayed live results.
    await db.query(`ALTER TABLE chat_polls ADD COLUMN show_results_while_open INTEGER NOT NULL DEFAULT 1
      CHECK (show_results_while_open IN (0, 1))`);
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE chat_polls DROP COLUMN show_results_while_open');
  }
}

export class NativePush1760000000026 implements MigrationInterface {
  async up(db: QueryRunner) {
    await this.rebuild(db, true);
  }

  async down(db: QueryRunner) {
    await this.rebuild(db, false);
  }

  private async rebuild(db: QueryRunner, native: boolean) {
    // Rollback can run with foreign keys enabled. Preserve the queued jobs its parent drop would cascade.
    const [pragma]: { foreign_keys: number }[] = await db.query('PRAGMA foreign_keys');
    const [sequence]: { seq: number }[] = await db.query("SELECT seq FROM sqlite_sequence WHERE name = 'push_subscriptions'");
    const existingColumns: { name: string }[] = await db.query('PRAGMA table_info(push_subscriptions)');
    // Production databases may already have device timing when the native migration runs.
    const timing = existingColumns.some(column => column.name === 'quiet_from');
    const webRequired = native ? '' : 'NOT NULL';
    await db.query(`CREATE TABLE push_subscriptions_next (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      endpoint TEXT ${webRequired} UNIQUE,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      session_hash TEXT NOT NULL UNIQUE REFERENCES sessions(token_hash) ON DELETE CASCADE,
      p256dh TEXT ${webRequired},
      auth TEXT ${webRequired},
      categories TEXT NOT NULL,
      expires_at INTEGER,
      time_zone TEXT NOT NULL DEFAULT 'America/Los_Angeles'${timing ? `,
      quiet_from TEXT,
      quiet_until TEXT,
      snooze_until INTEGER,
      checkin_first TEXT NOT NULL DEFAULT '08:30',
      checkin_second TEXT NOT NULL DEFAULT '18:30'` : ''}${native ? `,
      transport TEXT NOT NULL DEFAULT 'web' CHECK (transport IN ('web', 'fcm')),
      fcm_token TEXT UNIQUE,
      binding_id TEXT UNIQUE,
      CHECK ((transport = 'web' AND endpoint IS NOT NULL AND p256dh IS NOT NULL AND auth IS NOT NULL
          AND fcm_token IS NULL AND binding_id IS NULL)
        OR (transport = 'fcm' AND endpoint IS NULL AND p256dh IS NULL AND auth IS NULL
          AND fcm_token IS NOT NULL AND binding_id IS NOT NULL))` : ''}
    )`);
    const columns = 'id, endpoint, member_id, session_hash, p256dh, auth, categories, expires_at, time_zone' +
      (timing ? ', quiet_from, quiet_until, snooze_until, checkin_first, checkin_second' : '');
    if (!native) {
      await db.query(`DELETE FROM push_jobs WHERE subscription_id IN (SELECT id FROM push_subscriptions WHERE transport = 'fcm')`);
    }
    if (pragma.foreign_keys) {
      await db.query('CREATE TEMP TABLE push_jobs_rebuild AS SELECT * FROM push_jobs WHERE subscription_id IS NOT NULL');
    }
    await db.query(`INSERT INTO push_subscriptions_next(${columns}) SELECT ${columns} FROM push_subscriptions
      ${native ? '' : "WHERE transport = 'web'"}`);
    await db.query('DROP TABLE push_subscriptions');
    await db.query('ALTER TABLE push_subscriptions_next RENAME TO push_subscriptions');
    if (pragma.foreign_keys) {
      await db.query('INSERT INTO push_jobs SELECT * FROM push_jobs_rebuild');
      await db.query('DROP TABLE push_jobs_rebuild');
    }
    if (sequence) {
      await db.query("DELETE FROM sqlite_sequence WHERE name = 'push_subscriptions'");
      await db.query("INSERT INTO sqlite_sequence(name, seq) VALUES ('push_subscriptions', ?)", [sequence.seq]);
    }
    await db.query('CREATE INDEX push_subscriptions_by_member ON push_subscriptions(member_id)');
    await db.query(checkinZoneTrigger);
    if ((await db.query('PRAGMA foreign_key_check')).length) throw new Error('Native push migration violated a foreign key.');
  }
}

export class ChatAnnouncements1760000000028 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`ALTER TABLE chat_messages ADD COLUMN announcement INTEGER NOT NULL DEFAULT 0
      CHECK (announcement = 0 OR (announcement = 1 AND member_low IS NULL AND member_high IS NULL))`);
    await db.query(`CREATE INDEX messages_by_announcement ON chat_messages(announcement, id)
      WHERE member_low IS NULL AND member_high IS NULL`);
    await db.query(`ALTER TABLE message_reports ADD COLUMN announcement INTEGER NOT NULL DEFAULT 0
      CHECK (announcement = 0 OR (announcement = 1 AND is_direct = 0))`);
    await db.query(`ALTER TABLE push_jobs ADD COLUMN chat_announcement INTEGER NOT NULL DEFAULT 0
      CHECK (chat_announcement = 0 OR (chat_announcement = 1 AND chat_peer_id IS NULL))`);
    await db.query('DROP INDEX chat_push_jobs_by_recipient');
    await db.query(`CREATE INDEX chat_push_jobs_by_recipient ON push_jobs(member_id)
      WHERE category IN ('crew', 'direct', 'announcements', 'mention', 'reaction')`);
    await db.query(`CREATE TABLE announcement_read_cursors (
      member_id INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
      last_read_id INTEGER NOT NULL
    )`);
    await db.query(`CREATE TABLE announcement_mutes (
      member_id INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE
    )`);
  }

  async down(db: QueryRunner) {
    // TypeORM can disable foreign keys during a revert.
    const [pollTable] = await db.query("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'chat_polls'");
    const attachments = ['chat_photos', 'chat_reactions'];
    if (pollTable) attachments.push('chat_poll_votes', 'chat_polls');
    for (const table of attachments) {
      await db.query(`DELETE FROM ${table} WHERE message_id IN (SELECT id FROM chat_messages WHERE announcement = 1)`);
    }
    await db.query('DELETE FROM chat_messages WHERE announcement = 1');
    await db.query('DELETE FROM message_reports WHERE announcement = 1');
    await db.query('DELETE FROM push_jobs WHERE chat_announcement = 1');
    await db.query(`UPDATE push_subscriptions SET categories = (
      SELECT json_group_array(value) FROM json_each(categories) WHERE value <> 'announcements'
    ) WHERE EXISTS (SELECT 1 FROM json_each(categories) WHERE value = 'announcements')`);
    await db.query('ALTER TABLE push_jobs DROP COLUMN chat_announcement');
    await db.query('DROP INDEX chat_push_jobs_by_recipient');
    await db.query(`CREATE INDEX chat_push_jobs_by_recipient ON push_jobs(member_id)
      WHERE category IN ('crew', 'direct', 'mention', 'reaction')`);
    await db.query('ALTER TABLE message_reports DROP COLUMN announcement');
    await db.query('DROP INDEX messages_by_announcement');
    await db.query('ALTER TABLE chat_messages DROP COLUMN announcement');
    await db.query('DROP TABLE announcement_read_cursors');
    await db.query('DROP TABLE announcement_mutes');
  }
}

export class SobrietyMilestones1760000000030 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE members ADD COLUMN sobriety_date TEXT');
    await db.query('ALTER TABLE members ADD COLUMN show_sobriety_date INTEGER NOT NULL DEFAULT 1 CHECK (show_sobriety_date IN (0, 1))');
    await db.query('ALTER TABLE members ADD COLUMN celebrate_sobriety_milestones INTEGER NOT NULL DEFAULT 1 CHECK (celebrate_sobriety_milestones IN (0, 1))');
    await db.query(`ALTER TABLE chat_messages ADD COLUMN sobriety_milestone_day TEXT CHECK (
      sobriety_milestone_day IS NULL OR (member_low IS NULL AND member_high IS NULL AND announcement = 0 AND kind = 'message'
        AND client_id = 'sobriety:' || sobriety_milestone_day)
    )`);
    // Protect generated text even if an older binary handles requests after a rollback.
    await db.query(`CREATE TRIGGER sobriety_celebration_immutable BEFORE UPDATE OF body, edited_at ON chat_messages
      WHEN OLD.sobriety_milestone_day IS NOT NULL AND NEW.deleted_at IS NULL
        AND (NEW.body IS NOT OLD.body OR NEW.edited_at IS NOT OLD.edited_at)
      BEGIN SELECT RAISE(ABORT, 'Automated celebrations cannot be edited'); END`);
  }

  async down(db: QueryRunner) {
    for (const table of ['chat_reactions', 'message_reports']) {
      const column = table === 'chat_reactions' ? 'message_id' : 'source_message_id';
      await db.query(`DELETE FROM ${table} WHERE ${column} IN (
        SELECT id FROM chat_messages WHERE sobriety_milestone_day IS NOT NULL
      )`);
    }
    await db.query('DELETE FROM chat_messages WHERE sobriety_milestone_day IS NOT NULL');
    await db.query('DROP TRIGGER sobriety_celebration_immutable');
    await db.query('ALTER TABLE chat_messages DROP COLUMN sobriety_milestone_day');
    for (const column of ['celebrate_sobriety_milestones', 'show_sobriety_date', 'sobriety_date']) {
      await db.query(`ALTER TABLE members DROP COLUMN ${column}`);
    }
  }
}


export class MeetupAttendancePrivacy1760000000031 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE members ADD COLUMN show_meetup_attendance INTEGER NOT NULL DEFAULT 1 CHECK (show_meetup_attendance IN (0, 1))');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE members DROP COLUMN show_meetup_attendance');
  }
}

export class ChatAttendanceNotices1760000000033 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE meetup_rsvps ADD COLUMN chat_notice_due_at INTEGER');
    await db.query('CREATE INDEX meetup_rsvps_chat_due ON meetup_rsvps(chat_notice_due_at) WHERE chat_notice_due_at IS NOT NULL');
    await db.query(`CREATE TABLE chat_attendance_notices (
      id INTEGER PRIMARY KEY,
      meetup_id INTEGER NOT NULL,
      member_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (member_id, meetup_id),
      FOREIGN KEY (meetup_id, member_id) REFERENCES meetup_rsvps(meetup_id, member_id) ON DELETE CASCADE
    )`);
    await db.query(`CREATE TRIGGER chat_attendance_rsvp_changed
      AFTER UPDATE OF answer ON meetup_rsvps WHEN NEW.answer <> 'yes'
      BEGIN
        DELETE FROM chat_attendance_notices WHERE meetup_id = NEW.meetup_id AND member_id = NEW.member_id;
        UPDATE meetup_rsvps SET chat_notice_due_at = NULL
          WHERE meetup_id = NEW.meetup_id AND member_id = NEW.member_id AND chat_notice_due_at IS NOT NULL;
      END`);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TRIGGER chat_attendance_rsvp_changed');
    await db.query('DROP TABLE chat_attendance_notices');
    await db.query('DROP INDEX meetup_rsvps_chat_due');
    await db.query('ALTER TABLE meetup_rsvps DROP COLUMN chat_notice_due_at');
  }
}

export class MemberTerms1760000000039 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE members ADD COLUMN accepted_terms_version TEXT');
    await db.query('ALTER TABLE members ADD COLUMN terms_accepted_at INTEGER');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE members DROP COLUMN terms_accepted_at');
    await db.query('ALTER TABLE members DROP COLUMN accepted_terms_version');
  }
}

export class MeetupFeedback1760000000034 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE meetup_feedback (
      meetup_id INTEGER NOT NULL REFERENCES meetups(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      worked_well TEXT NOT NULL,
      could_improve TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (meetup_id, author_id)
    )`);
    await db.query('CREATE INDEX meetup_feedback_author ON meetup_feedback(author_id)');
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE meetup_feedback');
  }
}

export { SpontaneousInvitations1760000000034, VirtualQuickInvites1760000000037, QuickInviteLocationAddress1760000000043 } from './migrations/spontaneous';

export class MeetupPhotos1760000000034 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE meetups ADD COLUMN photos_open INTEGER NOT NULL DEFAULT 0 CHECK (photos_open IN (0, 1))');
    await db.query(`CREATE TABLE meetup_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meetup_id INTEGER NOT NULL REFERENCES meetups(id) ON DELETE CASCADE,
      uploader_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      bytes BLOB,
      created_at INTEGER NOT NULL,
      removed_at INTEGER,
      client_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      CHECK ((removed_at IS NULL AND bytes IS NOT NULL AND length(bytes) BETWEEN 1 AND 65536)
        OR (removed_at IS NOT NULL AND bytes IS NULL)),
      UNIQUE (meetup_id, uploader_id, client_id)
    )`);
    await db.query('CREATE INDEX meetup_live_photos ON meetup_photos(meetup_id, id) WHERE removed_at IS NULL');
    await db.query('CREATE INDEX meetup_photos_by_uploader ON meetup_photos(uploader_id)');
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE meetup_photos');
    await db.query('ALTER TABLE meetups DROP COLUMN photos_open');
  }
}

export class MeetupPhotoReports1760000000035 implements MigrationInterface {
  async up(db: QueryRunner) { await this.rebuild(db, true); }
  async down(db: QueryRunner) { await this.rebuild(db, false); }

  private async rebuild(db: QueryRunner, shared: boolean) {
    const [sequence]: { seq: number }[] = await db.query("SELECT seq FROM sqlite_sequence WHERE name = 'message_reports'");
    await db.query(`CREATE TABLE message_reports_rebuild (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reporter_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
      sender_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
      ${shared ? `source_type TEXT NOT NULL CHECK (source_type IN ('message', 'meetup_photo')),
      source_id INTEGER NOT NULL, meetup_id INTEGER, meetup_title TEXT,` : 'source_message_id INTEGER NOT NULL,'}
      reporter_name TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      is_direct INTEGER NOT NULL,
      announcement INTEGER NOT NULL DEFAULT 0 CHECK (announcement = 0 OR (announcement = 1 AND is_direct = 0)),
      body TEXT NOT NULL,
      jpeg BLOB,
      reason TEXT NOT NULL,
      sent_at INTEGER NOT NULL,
      submitted_at INTEGER NOT NULL,
      resolved_at INTEGER,
      UNIQUE (reporter_id, ${shared ? 'source_type, source_id' : 'source_message_id'})
      ${shared ? `, CHECK ((source_type = 'message' AND meetup_id IS NULL AND meetup_title IS NULL)
        OR (source_type = 'meetup_photo' AND meetup_id IS NOT NULL AND meetup_title IS NOT NULL AND jpeg IS NOT NULL))` : ''}
    )`);
    const sourceFields = shared ? 'source_type, source_id' : 'source_message_id';
    const oldSourceFields = shared ? "'message', source_message_id" : 'source_id';
    const fields = 'reporter_name, sender_name, is_direct, announcement, body, jpeg, reason, sent_at, submitted_at, resolved_at';
    await db.query(`INSERT INTO message_reports_rebuild(id, reporter_id, sender_id, ${sourceFields}, ${fields})
      SELECT id, reporter_id, sender_id, ${oldSourceFields}, ${fields} FROM message_reports
      ${shared ? '' : "WHERE source_type = 'message'"}`);
    await db.query('DROP TABLE message_reports');
    await db.query('ALTER TABLE message_reports_rebuild RENAME TO message_reports');
    if (sequence) {
      await db.query("DELETE FROM sqlite_sequence WHERE name = 'message_reports'");
      await db.query("INSERT INTO sqlite_sequence(name, seq) VALUES ('message_reports', ?)", [sequence.seq]);
    }
    await db.query('CREATE INDEX message_reports_by_time ON message_reports(submitted_at)');
    await db.query('CREATE INDEX message_reports_by_reporter_time ON message_reports(reporter_id, submitted_at)');
    await db.query('CREATE INDEX message_reports_by_sender ON message_reports(sender_id)');
  }
}

export class MeetupSeries1760000000034 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE meetup_series (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organizer_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      creation_key TEXT NOT NULL,
      creation_hash TEXT NOT NULL,
      creation_result TEXT,
      revision INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL,
      description TEXT,
      meetup_type TEXT NOT NULL CHECK (meetup_type IN ('inPerson', 'virtual')),
      meeting_spot TEXT,
      planning_time_zone TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL,
      first_date TEXT NOT NULL,
      anchor_wall INTEGER NOT NULL,
      anchor_ordinal INTEGER NOT NULL DEFAULT 0,
      end_date TEXT,
      next_ordinal INTEGER NOT NULL DEFAULT 0,
      stop_before_ordinal INTEGER,
      UNIQUE (organizer_id, creation_key)
    )`);
    await db.query('ALTER TABLE meetups ADD COLUMN series_id INTEGER REFERENCES meetup_series(id)');
    await db.query('ALTER TABLE meetups ADD COLUMN series_ordinal INTEGER');
    await db.query('ALTER TABLE meetups ADD COLUMN series_adjusted INTEGER NOT NULL DEFAULT 0');
    await db.query('CREATE UNIQUE INDEX meetup_series_ordinal ON meetups(series_id, series_ordinal)');
    await db.query(`CREATE TRIGGER meetup_series_identity BEFORE UPDATE OF series_id, series_ordinal ON meetups
      WHEN NEW.series_id IS NOT OLD.series_id OR NEW.series_ordinal IS NOT OLD.series_ordinal
      BEGIN SELECT RAISE(ABORT, 'Meetup series identity is immutable'); END`);
    for (const [event, row] of [['INSERT', 'NEW'], ['UPDATE', 'NEW'], ['DELETE', 'OLD']]) {
      const trigger = event.toLowerCase();
      await db.query(`CREATE TRIGGER meetup_series_${trigger} AFTER ${event} ON meetups
        WHEN ${row}.series_id IS NOT NULL
        BEGIN UPDATE meetup_series SET revision = revision + 1 WHERE id = ${row}.series_id; END`);
      await db.query(`CREATE TRIGGER meetup_series_rsvp_${trigger} AFTER ${event} ON meetup_rsvps
        BEGIN UPDATE meetup_series SET revision = revision + 1
          WHERE id = (SELECT series_id FROM meetups WHERE id = ${row}.meetup_id); END`);
    }
  }

  async down(db: QueryRunner) {
    for (const name of ['identity', 'insert', 'update', 'delete', 'rsvp_insert', 'rsvp_update', 'rsvp_delete']) {
      await db.query(`DROP TRIGGER meetup_series_${name}`);
    }
    await db.query('DROP INDEX meetup_series_ordinal');
    for (const column of ['series_adjusted', 'series_ordinal', 'series_id']) {
      await db.query(`ALTER TABLE meetups DROP COLUMN ${column}`);
    }
    await db.query('DROP TABLE meetup_series');
  }
}

export class MeetupWelcome1760000000035 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE meetups ADD COLUMN welcome_note TEXT');
    await db.query(`CREATE TABLE meetup_welcome_volunteers (
      meetup_id INTEGER NOT NULL REFERENCES meetups(id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      proposal_version INTEGER NOT NULL,
      PRIMARY KEY (meetup_id, member_id)
    )`);
    await db.query(`CREATE TABLE meetup_welcome_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meetup_id INTEGER NOT NULL REFERENCES meetups(id) ON DELETE CASCADE,
      requester_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
      buddy_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
      proposal_version INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'canceled', 'unavailable')),
      CHECK (requester_id IS NOT buddy_id),
      CHECK (status NOT IN ('pending', 'accepted') OR (requester_id IS NOT NULL AND buddy_id IS NOT NULL))
    )`);
    await db.query(`CREATE UNIQUE INDEX meetup_welcome_active_request ON meetup_welcome_requests(meetup_id, requester_id)
      WHERE status IN ('pending', 'accepted')`);
    await db.query(`CREATE UNIQUE INDEX meetup_welcome_accepted_request ON meetup_welcome_requests(meetup_id, buddy_id)
      WHERE status = 'accepted'`);
    await db.query('CREATE INDEX meetup_welcome_requests_by_meetup ON meetup_welcome_requests(meetup_id, id)');
    await db.query(`CREATE TRIGGER meetup_welcome_remove_request_push AFTER DELETE ON meetup_welcome_requests
      BEGIN DELETE FROM push_jobs WHERE category = 'confirmed' AND tag = 'meetup-welcome-request-' || OLD.id; END`);
  }

  async down(db: QueryRunner) {
    await db.query("DELETE FROM push_jobs WHERE category = 'confirmed' AND tag GLOB 'meetup-welcome-request-*'");
    await db.query('DROP TABLE meetup_welcome_requests');
    await db.query('DROP TABLE meetup_welcome_volunteers');
    await db.query('ALTER TABLE meetups DROP COLUMN welcome_note');
  }
}

export class ConnectionReminders1760000000036 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE connection_reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      peer_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      due_at INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 240),
      processed INTEGER NOT NULL DEFAULT 0,
      CHECK (owner_id <> peer_id),
      UNIQUE (owner_id, peer_id)
    )`);
    await db.query('CREATE INDEX connection_reminders_by_peer ON connection_reminders(peer_id)');
    await db.query('CREATE INDEX connection_reminders_due ON connection_reminders(due_at) WHERE processed = 0');
    await db.query('ALTER TABLE push_jobs ADD COLUMN connection_reminder_id INTEGER REFERENCES connection_reminders(id) ON DELETE CASCADE');
    await db.query('CREATE INDEX push_jobs_by_connection_reminder ON push_jobs(connection_reminder_id) WHERE connection_reminder_id IS NOT NULL');
  }

  async down(db: QueryRunner) {
    await db.query("DELETE FROM push_jobs WHERE category = 'connection-reminder'");
    await db.query(`UPDATE push_subscriptions SET categories = (
      SELECT json_group_array(value) FROM json_each(categories) WHERE value <> 'connection-reminder'
    ) WHERE EXISTS (SELECT 1 FROM json_each(categories) WHERE value = 'connection-reminder')`);
    await db.query('DROP INDEX push_jobs_by_connection_reminder');
    await db.query('ALTER TABLE push_jobs DROP COLUMN connection_reminder_id');
    await db.query('DROP TABLE connection_reminders');
  }
}

export class MeetupSeriesWelcomeNote1760000000036 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE meetup_series ADD COLUMN welcome_note TEXT');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE meetup_series DROP COLUMN welcome_note');
  }
}

export class ChatQuickInvites1760000000036 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE chat_messages ADD COLUMN shared_spontaneous_id INTEGER');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE chat_messages DROP COLUMN shared_spontaneous_id');
  }
}

export class MeetupLocationAddress1760000000042 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE meetups ADD COLUMN meeting_address TEXT');
    await db.query('ALTER TABLE meetup_series ADD COLUMN meeting_address TEXT');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE meetup_series DROP COLUMN meeting_address');
    await db.query('ALTER TABLE meetups DROP COLUMN meeting_address');
  }
}

export class MeetupSeriesFrequency1760000000044 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`ALTER TABLE meetup_series ADD COLUMN frequency TEXT NOT NULL DEFAULT 'weekly'
      CHECK (frequency IN ('daily', 'weekly'))`);
    // Previously organizers received recurring reminders automatically.
    await db.query(`DELETE FROM push_jobs WHERE category = 'reminder' AND EXISTS (
      SELECT 1 FROM meetups m WHERE m.series_id IS NOT NULL AND push_jobs.member_id = m.organizer_id
        AND push_jobs.tag = 'meetup-' || m.id
        AND NOT EXISTS (SELECT 1 FROM meetup_rsvps r WHERE r.meetup_id = m.id AND r.member_id = m.organizer_id
          AND r.proposal_version = m.proposal_version AND r.answer IN ('yes', 'maybe'))
    )`);

    const recurringOrganizerWithoutYes = `m.series_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM meetup_rsvps r WHERE r.meetup_id = m.id AND r.member_id = m.organizer_id
        AND r.proposal_version = m.proposal_version AND r.answer = 'yes'
    )`;
    await db.query(`DELETE FROM meetup_welcome_volunteers WHERE EXISTS (
      SELECT 1 FROM meetups m WHERE m.id = meetup_welcome_volunteers.meetup_id
        AND m.organizer_id = meetup_welcome_volunteers.member_id AND ${recurringOrganizerWithoutYes}
    )`);
    const staleWelcomeRequests = `SELECT request.id FROM meetup_welcome_requests request
      WHERE request.status IN ('pending', 'accepted') AND EXISTS (
        SELECT 1 FROM meetups m WHERE m.id = request.meetup_id
          AND m.organizer_id IN (request.requester_id, request.buddy_id) AND ${recurringOrganizerWithoutYes}
      )`;
    await db.query(`DELETE FROM push_jobs WHERE category = 'confirmed'
      AND tag IN (SELECT 'meetup-welcome-request-' || id FROM (${staleWelcomeRequests}))`);
    await db.query(`UPDATE meetup_welcome_requests SET status = 'unavailable' WHERE id IN (${staleWelcomeRequests})`);
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE meetup_series DROP COLUMN frequency');
  }
}

export class MemberGoogleIdentity1760000000043 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE members ADD COLUMN google_sub TEXT');
    await db.query('CREATE UNIQUE INDEX members_google_sub ON members(google_sub) WHERE google_sub IS NOT NULL');
    await db.query(`CREATE TABLE google_challenges (
      nonce_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL, session_hash TEXT,
      action TEXT NOT NULL, target TEXT, expires_at INTEGER NOT NULL
    )`);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE google_challenges');
    await db.query('DROP INDEX members_google_sub');
    await db.query('ALTER TABLE members DROP COLUMN google_sub');
  }
}

export class LazyMeetupSeries1760000000046 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE meetup_series_rules (
      series_id INTEGER NOT NULL REFERENCES meetup_series(id) ON DELETE CASCADE,
      before_ordinal INTEGER NOT NULL,
      template TEXT NOT NULL,
      PRIMARY KEY (series_id, before_ordinal)
    )`);
    await db.query(`CREATE TABLE meetup_series_cancellations (
      series_id INTEGER NOT NULL REFERENCES meetup_series(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL,
      PRIMARY KEY (series_id, ordinal)
    )`);
    await db.query(`CREATE TRIGGER meetup_series_preserve_cancellation AFTER DELETE ON meetups
      WHEN OLD.series_ordinal >= (SELECT next_ordinal FROM meetup_series WHERE id = OLD.series_id)
      BEGIN INSERT INTO meetup_series_cancellations(series_id, ordinal) VALUES (OLD.series_id, OLD.series_ordinal); END`);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TRIGGER meetup_series_preserve_cancellation');
    await db.query('DROP TABLE meetup_series_cancellations');
    await db.query('DROP TABLE meetup_series_rules');
  }
}
