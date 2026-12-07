import { readFile } from 'node:fs/promises';
import type { EntityManager } from 'typeorm';
import { passwordHashPattern, tokenHash } from './credentials';
import { assignMentionHandle } from './mention-handles';

export const rootUsername = 'dylanh';

export interface RootCredential {
  hash: string;
  id: string;
}

export function isRootUsername(username: string) {
  return username.toLowerCase() === rootUsername;
}

export async function loadRootCredential(path?: string): Promise<RootCredential | undefined> {
  if (path === undefined) return;
  const verifier = await readFile(path, 'utf8').catch(() => {
    throw new Error('Cannot read the root admin verifier file.');
  });
  const hash = verifier.trim();
  if (!passwordHashPattern.test(hash)) throw new Error('Invalid root admin verifier file.');
  return { hash, id: tokenHash(hash) };
}

export async function provisionRootAdmin(db: EntityManager, credentialId: string) {
  const [changed] = await db.query<{ id: number; mention_handle: string | null }[]>(`
    INSERT INTO members(username, password_hash, display_name, is_admin, root_credential_id)
    VALUES (?, '', ?, 1, ?)
    ON CONFLICT(username) DO UPDATE SET root_credential_id = excluded.root_credential_id
    WHERE members.root_credential_id IS NOT NULL AND members.root_credential_id <> excluded.root_credential_id
    RETURNING id, mention_handle
  `, [rootUsername, rootUsername, credentialId]);
  if (changed) {
    if (changed.mention_handle === null) await assignMentionHandle(db, changed.id);
    await db.query('DELETE FROM google_challenges WHERE session_hash IN (SELECT token_hash FROM sessions WHERE member_id = ?)', [changed.id]);
    await db.query('DELETE FROM sessions WHERE member_id = ?', [changed.id]);
    return;
  }
  const [existing] = await db.query<{ root_credential_id: string | null }[]>(
    'SELECT root_credential_id FROM members WHERE username = ?', [rootUsername],
  );
  if (existing?.root_credential_id !== credentialId) {
    throw new Error(`Cannot provision root admin: username ${rootUsername} already exists as a regular account.`);
  }
}
