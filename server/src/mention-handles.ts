import type { EntityManager, QueryRunner } from 'typeorm';

export async function assignMentionHandle(db: EntityManager | QueryRunner, memberId: number, publicName?: string) {
  const slug = publicName?.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').slice(0, 48).replace(/^-|-$/g, '');
  const base = slug || `member-${memberId}`;
  let handle = base;
  for (let suffix = 2; handle === 'all' || (await db.query('SELECT 1 FROM members WHERE mention_handle = ?', [handle])).length; suffix++) {
    handle = `${base}-${suffix}`;
  }
  await db.query('UPDATE members SET mention_handle = ? WHERE id = ? AND mention_handle IS NULL', [handle, memberId]);
}

export async function backfillMentionHandles(db: EntityManager | QueryRunner) {
  // Bootstrap accounts historically copied their login into the display name.
  const members: { id: number; publicName: string | null }[] = await db.query(`
    SELECT id, CASE WHEN display_name <> username COLLATE NOCASE THEN display_name END AS publicName
    FROM members WHERE mention_handle IS NULL AND setup_name_pending = 0 ORDER BY id
  `);
  for (const member of members) await assignMentionHandle(db, member.id, member.publicName ?? undefined);
}
