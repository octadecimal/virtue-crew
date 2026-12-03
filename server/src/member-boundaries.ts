import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { id } from './input';

export function blockedPair(member: string, peer: string) {
  return `EXISTS (SELECT 1 FROM member_blocks b
    WHERE (b.owner_id = ${member} AND b.peer_id = ${peer}) OR (b.owner_id = ${peer} AND b.peer_id = ${member}))`;
}

export async function isBlocked(db: EntityManager, memberId: number, peerId: number) {
  const [{ blocked }] = await db.query<{ blocked: number }[]>(`
    WITH pair(member_id, peer_id) AS (VALUES (?, ?))
    SELECT ${blockedPair('pair.member_id', 'pair.peer_id')} AS blocked FROM pair
  `, [memberId, peerId]);
  return Boolean(blocked);
}

export async function requireOpenPair(db: EntityManager, memberId: number, peerId: number, message: string) {
  if (await isBlocked(db, memberId, peerId)) throw new ForbiddenException(message);
}

export async function activePeer(db: EntityManager, ownerId: number, value: unknown) {
  const peerId = id(value);
  if (peerId === ownerId) throw new BadRequestException('Choose another crew member.');
  const [peer] = await db.query('SELECT id FROM members WHERE id = ? AND active = 1', [peerId]);
  if (!peer) throw new NotFoundException('Active member not found.');
  return peerId;
}

export function requireBoundaryOwner(body: Record<string, unknown>, memberId: number, fields: string[]) {
  if (Object.keys(body).some(field => field !== 'ownerId' && !fields.includes(field))) {
    throw new BadRequestException('Unknown conversation setting.');
  }
  if (id(body.ownerId) !== memberId) throw new ConflictException('Your signed-in account changed. Reload to continue.');
}
