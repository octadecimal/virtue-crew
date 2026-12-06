import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

export function displayNameKey(name: string) {
  return name.trim().toLowerCase().normalize('NFC');
}

export async function requireAvailableDisplayName(db: EntityManager, display: string, memberId: number) {
  const key = displayNameKey(display);
  const members = await db.query<{ display_name: string }[]>(
    'SELECT display_name FROM members WHERE setup_name_pending = 0 AND id != ?', [memberId],
  );
  if (members.some(member => displayNameKey(member.display_name) === key)) {
    throw new ConflictException('That display name is already in use.');
  }
}
