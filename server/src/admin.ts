import 'reflect-metadata';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { hashPassword } from './credentials';
import { openDatabase, type Database } from './database';
import { password, username } from './input';
import { assignMentionHandle } from './mention-handles';
import { isRootUsername } from './root-admin';

export async function bootstrapAdmin(database: Database, name: string, secret: string) {
  const login = username(name);
  if (isRootUsername(login)) throw new Error('That username is reserved for the operator-provisioned root admin.');
  const hash = await hashPassword(password(secret));
  return database.run(db => db.transaction(async tx => {
    const [member] = await tx.query<{ id: number }[]>(`
      INSERT INTO members(username, password_hash, display_name, is_admin)
      SELECT ?, ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM members) RETURNING id
    `, [login, hash, login]);
    if (member) await assignMentionHandle(tx, member.id);
    return member?.id;
  }));
}

async function readPassword() {
  const interactive = Boolean(process.stdin.isTTY);
  const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const lines = createInterface({ input: process.stdin, output: silent, terminal: interactive });
  lines.on('SIGINT', () => lines.close());
  if (interactive) process.stderr.write('Password: ');
  try {
    for await (const line of lines) return line;
  } finally {
    lines.close();
    process.stdin.pause();
    if (interactive) process.stderr.write('\n');
  }
  return '';
}

async function main() {
  if (process.argv.length !== 3) throw new Error('Usage: node server/dist/admin.js <username|--root-verifier>');
  if (process.argv[2] === '--root-verifier') {
    console.log(await hashPassword(password(await readPassword())));
    return;
  }
  const login = username(process.argv[2]);
  const secret = password(await readPassword());
  const db = await openDatabase();
  try {
    const member = await bootstrapAdmin(db, login, secret);
    console.log(member ? `Created first admin ${login}.` : 'Admin bootstrap skipped because members already exist.');
  } finally {
    await db.onApplicationShutdown();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : 'Admin bootstrap failed.');
    process.exitCode = 1;
  });
}
