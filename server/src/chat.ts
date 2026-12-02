import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Injectable,
  NotFoundException, type OnModuleDestroy, Param, Patch, Post, Put, Query, Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import { Server, type Socket } from 'socket.io';
import type { EntityManager } from 'typeorm';
import { recordActivity, removalReason } from './admin-activity';
import { Accounts, sessionHash } from './auth';
import { id, object, trimmed } from './input';
import { queueNotification } from './notifications';

const accountChanged = { code: 'CHAT_ACCOUNT_CHANGED', message: 'Your signed-in account changed.' };

function requireCurrentMember(request: Request, memberId: number) {
  const expected = request.get('x-chat-member-id');
  if (expected !== undefined && id(expected) !== memberId) {
    throw new ConflictException({ statusCode: 409, ...accountChanged });
  }
}

type Participants = [number, number] | [null, null];
type ChatNotice = ['chat:changed'] | ['chat:history-revision', string]
  | ['chat:updated', { memberIds: [number, number] | null; message: MessageSnapshot }];
interface Message {
  id: number;
  senderId: number;
  displayName: string;
  body: string;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
  deletedByName: string | null;
}

const reactionEmojis = ['👍', '❤️', '😂', '🎉', '😮', '🙏'] as const;
type Emoji = typeof reactionEmojis[number];
type Reactor = { memberId: number; displayName: string };
type Reaction = { emoji: Emoji; members: Reactor[] };
type StoredMessage = Message & { reactionRevision: number };
type MessageSnapshot = Message & { reactionRevision?: number; reactions?: Reaction[] };

const messageFields = `c.id, c.sender_id AS senderId, c.body, c.created_at AS createdAt,
  c.edited_at AS editedAt, c.deleted_at AS deletedAt, c.deleted_by_name AS deletedByName,
  c.reaction_revision AS reactionRevision`;
const messageFrom = 'FROM chat_messages c JOIN members m ON m.id = c.sender_id';
const reactionRoutes = ['crew/messages/:messageId/reactions/:emoji', 'dm/:memberId/messages/:messageId/reactions/:emoji'];

async function withReactions(db: EntityManager, messages: StoredMessage[]): Promise<MessageSnapshot[]> {
  const ids = messages.filter(message => message.reactionRevision && message.deletedAt === null).map(message => message.id);
  const grouped = new Map<number, Map<Emoji, Reactor[]>>();
  if (ids.length) {
    const rows = await db.query<(Reactor & { messageId: number; emoji: Emoji })[]>(`
      SELECT r.message_id AS messageId, r.emoji, m.id AS memberId, m.display_name AS displayName
      FROM chat_reactions r JOIN members m ON m.id = r.member_id
      WHERE r.message_id IN (${ids.map(() => '?').join(', ')}) ORDER BY m.id
    `, ids);
    for (const { messageId, emoji, ...member } of rows) {
      let groups = grouped.get(messageId);
      if (!groups) grouped.set(messageId, groups = new Map());
      let members = groups.get(emoji);
      if (!members) groups.set(emoji, members = []);
      members.push(member);
    }
  }
  return messages.map(({ reactionRevision, ...message }) => {
    if (!reactionRevision) return message;
    const groups = grouped.get(message.id);
    const reactions = reactionEmojis.flatMap(emoji => {
      const members = groups?.get(emoji);
      return members ? [{ emoji, members }] : [];
    });
    return { ...message, reactionRevision, ...(reactions.length ? { reactions } : {}) };
  });
}

async function findMessage(db: EntityManager, messageId: string, thread: Participants) {
  const [message] = await db.query<StoredMessage[]>(`
    SELECT ${messageFields}, m.display_name AS displayName ${messageFrom}
    WHERE c.id = ? AND c.member_low IS ? AND c.member_high IS ? AND c.kind = 'message'
  `, [id(messageId), ...thread]);
  if (!message) throw new NotFoundException('Message not found.');
  return message;
}

function bodyHash(body: string) {
  return createHash('sha256').update(body).digest('hex');
}

async function participants(db: EntityManager, senderId: number, memberId?: string): Promise<Participants> {
  if (memberId === undefined) return [null, null];
  const peerId = id(memberId);
  const [peer] = await db.query<{ id: number }[]>('SELECT id FROM members WHERE id = ? AND active = 1 AND id <> ?',
    [peerId, senderId]);
  if (!peer) throw new NotFoundException('Active member not found.');
  return [Math.min(senderId, peerId), Math.max(senderId, peerId)];
}

@Injectable()
export class ChatNotices implements OnModuleDestroy {
  // shortcut: notices reach this server process only, add shared delivery if the app runs multiple replicas.
  private io?: Server;
  private heartbeat?: NodeJS.Timeout;
  private historyRevision = randomUUID();

  constructor(private readonly accounts: Accounts) {}

  attach(server: HttpServer, sameOrigin: (request: IncomingMessage) => boolean) {
    const io = this.io = new Server(server, {
      path: '/api/chat/socket.io',
      serveClient: false,
      maxHttpBufferSize: 1024,
      allowRequest: (request, allow) => {
        void this.accounts.asMember(request, async () => allow(null, true))
          .catch(() => allow('Sign in to continue.', false));
      },
    });
    io.engine.use((request: IncomingMessage, _response: ServerResponse, next: (error?: Error) => void) => {
      next(sameOrigin(request) ? undefined : new Error('Forbidden origin.'));
    });
    io.use((socket, next) => {
      void this.accounts.asMember(socket.request, async (_db, member) => {
        const expected = socket.handshake.auth?.memberId;
        if (expected !== undefined && expected !== member.id) {
          next(Object.assign(new Error(accountChanged.message), { data: { code: accountChanged.code } }));
          return;
        }
        socket.data.memberId = member.id;
        next();
      }).catch(() => next(new Error('Sign in to continue.')));
    });
    io.on('connection', socket => {
      socket.data.sessionHash = sessionHash(socket.request);
      socket.on('chat:focused-dm', (peerId: unknown, acknowledge?: unknown) => {
        if (peerId === null || (typeof peerId === 'number' && Number.isSafeInteger(peerId) && peerId > 0 && peerId !== socket.data.memberId)) {
          socket.data.focusedPeer = peerId;
        }
        if (typeof acknowledge === 'function') acknowledge();
      });
      socket.emit('chat:history-revision', this.historyRevision);
    });
    this.heartbeat = setInterval(() => {
      for (const socket of io.sockets.sockets.values()) void this.check(socket);
    }, 25_000);
    this.heartbeat.unref();
  }

  onModuleDestroy() {
    clearInterval(this.heartbeat);
    this.io?.disconnectSockets(true);
    this.io?.engine.close();
  }

  private async check(socket: Socket, notice?: ChatNotice) {
    try {
      await this.accounts.asMember(socket.request, async (_db, member) => {
        if (member.id !== socket.data.memberId) socket.disconnect(true);
        else if (notice && socket.connected) {
          const [event, ...args] = notice;
          socket.emit(event, ...args);
        }
      });
    } catch {
      socket.disconnect(true);
    }
  }

  private async notify(thread: Participants, notice: ChatNotice) {
    const sockets = this.io?.sockets.sockets.values() ?? [];
    await Promise.all(Array.from(sockets, socket =>
      thread[0] === null || thread.includes(socket.data.memberId) ? this.check(socket, notice) : undefined,
    ));
  }

  publish(thread: Participants) {
    return this.notify(thread, ['chat:changed']);
  }

  publishUpdate(thread: Participants, message: MessageSnapshot) {
    return this.notify(thread, ['chat:updated', { memberIds: thread[0] === null ? null : thread, message }]);
  }

  isDirectFocused(hash: string, peerId: number) {
    for (const socket of this.io?.sockets.sockets.values() ?? []) {
      if (socket.data.sessionHash === hash && socket.data.focusedPeer === peerId) return true;
    }
    return false;
  }

  publishMemberDeletion() {
    this.historyRevision = randomUUID();
    return this.notify([null, null], ['chat:history-revision', this.historyRevision]);
  }
}

@Controller('chat')
export class ChatController {
  constructor(private readonly accounts: Accounts, private readonly notices: ChatNotices) {}

  @Get('threads')
  threads(@Req() request: Request) {
    return this.accounts.asMember(request, (db, member) => {
      requireCurrentMember(request, member.id);
      return db.query(`
        WITH activity AS (
          SELECT member_high AS peer_id, MAX(id) AS latest
          FROM chat_messages WHERE member_low = ? GROUP BY member_high
          UNION ALL
          SELECT member_low, MAX(id)
          FROM chat_messages WHERE member_high = ? GROUP BY member_low
        )
        SELECT m.id AS memberId, m.display_name AS displayName
        FROM activity JOIN members m ON m.id = activity.peer_id
        WHERE m.active = 1 ORDER BY activity.latest DESC
      `, [member.id, member.id]);
    });
  }

  @Get(['crew/messages', 'dm/:memberId/messages'])
  history(@Req() request: Request, @Param('memberId') memberId?: string, @Query() query?: Record<string, unknown>) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const { before, after, from } = query ?? {};
      if ([before, after, from].filter(value => value !== undefined).length > 1) {
        throw new BadRequestException('Choose one message cursor.');
      }
      const cursor = before ?? after ?? from;
      const forward = after !== undefined || from !== undefined;
      const comparison = from !== undefined ? '>=' : forward ? '>' : '<';
      const thread = await participants(db, member.id, memberId);
      const messages = await db.query<(StoredMessage & { kind: 'message' | 'member-joined' })[]>(`
        SELECT c.kind, ${messageFields}, m.display_name AS displayName ${messageFrom}
        WHERE c.member_low IS ? AND c.member_high IS ?
        ${cursor === undefined ? '' : `AND c.id ${comparison} ?`}
        ORDER BY c.id ${forward ? 'ASC' : 'DESC'} LIMIT 50
      `, cursor === undefined ? thread : [...thread, after === '0' ? 0 : id(cursor)]);
      if (!forward) messages.reverse();
      const snapshots = await withReactions(db, messages.map(({ kind, ...message }) => message));
      return snapshots.map((message, index) => messages[index].kind === 'member-joined'
        ? { kind: 'member-joined' as const, id: message.id, displayName: message.displayName, createdAt: message.createdAt }
        : message);
    });
  }

  @Post(['crew/messages', 'dm/:memberId/messages'])
  async send(@Req() request: Request, @Body() raw: unknown, @Param('memberId') memberId?: string) {
    const { message, thread, inserted } = await this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const input = object(raw);
      if (Object.keys(input).some(field => !['body', 'clientId'].includes(field))) {
        throw new BadRequestException('Unknown message field.');
      }
      const body = trimmed(input.body, 'Message', 2000);
      const clientId = input.clientId;
      if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientId)) {
        throw new BadRequestException('Invalid client message ID.');
      }
      const thread = await participants(db, member.id, memberId);
      const [existing] = await db.query<(StoredMessage & {
        member_low: number | null; member_high: number | null; original_body_hash: string | null;
      })[]>(`
        SELECT ${messageFields}, ? AS displayName, c.member_low, c.member_high, c.original_body_hash
        FROM chat_messages c WHERE c.sender_id = ? AND c.client_id = ?
      `, [member.display_name, member.id, clientId]);
      if (existing) {
        const { member_low, member_high, original_body_hash, ...message } = existing;
        const matches = original_body_hash === null ? message.body === body : original_body_hash === bodyHash(body);
        if (!matches || member_low !== thread[0] || member_high !== thread[1]) {
          throw new ConflictException('This client message ID is already in use.');
        }
        return { message: (await withReactions(db, [message]))[0], thread, inserted: false };
      }
      const [message] = await db.query<MessageSnapshot[]>(`
        INSERT INTO chat_messages(sender_id, client_id, member_low, member_high, body, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        RETURNING id, sender_id AS senderId, ? AS displayName, body, created_at AS createdAt,
          edited_at AS editedAt, deleted_at AS deletedAt, deleted_by_name AS deletedByName
      `, [member.id, clientId, ...thread, body, Date.now(), member.display_name]);
      if (thread[0] === null) {
        const recipients = await db.query<{ id: number }[]>('SELECT id FROM members WHERE active = 1 AND id <> ?', [member.id]);
        for (const recipient of recipients) {
          await queueNotification(db, recipient.id, 'crew', {
            title: 'New Crew chat activity', body: 'Open Crew chat to catch up.', url: '/chat', tag: 'crew-chat',
          });
        }
      } else {
        const recipient = thread[0] === member.id ? thread[1] : thread[0];
        await queueNotification(db, recipient, 'direct', {
          title: 'New direct message', body: 'Open Virtue Crew to see your message.',
          url: `/chat/dm/${member.id}`, tag: `direct-${message.id}`,
        });
      }
      return { message, thread, inserted: true };
    }, { transaction: true });
    if (inserted) await this.notices.publish(thread);
    return message;
  }

  @Patch(['crew/messages/:messageId', 'dm/:memberId/messages/:messageId'])
  edit(@Req() request: Request, @Param('messageId') messageId: string,
    @Body() raw: unknown, @Param('memberId') memberId?: string) {
    return this.changeMessage(request, messageId, memberId, 'edit', raw);
  }

  @Delete(['crew/messages/:messageId', 'dm/:memberId/messages/:messageId'])
  remove(@Req() request: Request, @Param('messageId') messageId: string,
    @Body() raw: unknown, @Param('memberId') memberId?: string) {
    return this.changeMessage(request, messageId, memberId, 'delete', raw);
  }

  @Put(reactionRoutes)
  addReaction(@Req() request: Request, @Param('messageId') messageId: string,
    @Param('emoji') emoji: string, @Param('memberId') memberId?: string) {
    return this.changeReaction(request, messageId, memberId, emoji, true);
  }

  @Delete(reactionRoutes)
  removeReaction(@Req() request: Request, @Param('messageId') messageId: string,
    @Param('emoji') emoji: string, @Param('memberId') memberId?: string) {
    return this.changeReaction(request, messageId, memberId, emoji, false);
  }

  private async changeReaction(request: Request, messageId: string, memberId: string | undefined, emoji: string, add: boolean) {
    const { thread, message, changed } = await this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      if (!reactionEmojis.some(allowed => allowed === emoji)) throw new BadRequestException('Invalid reaction.');
      const thread = await participants(db, member.id, memberId);
      const message = await findMessage(db, messageId, thread);
      if (message.deletedAt !== null) throw new NotFoundException('Message not found.');
      const changed = await db.query<{ message_id: number }[]>(add
        ? `INSERT INTO chat_reactions (message_id, member_id, emoji) VALUES (?, ?, ?)
           ON CONFLICT (message_id, member_id, emoji) DO NOTHING RETURNING message_id`
        : 'DELETE FROM chat_reactions WHERE message_id = ? AND member_id = ? AND emoji = ? RETURNING message_id',
      [message.id, member.id, emoji]);
      if (changed.length) message.reactionRevision++;
      return { thread, message: (await withReactions(db, [message]))[0], changed: changed.length > 0 };
    }, { transaction: true });
    if (changed) await this.notices.publishUpdate(thread, message);
    return message;
  }

  private async changeMessage(request: Request, messageId: string, memberId: string | undefined,
    action: 'edit' | 'delete', raw?: unknown) {
    const { thread, message, changed } = await this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const thread = await participants(db, member.id, memberId);
      const message = await findMessage(db, messageId, thread);
      const snapshot = async (changed: boolean) => ({ thread, changed, message: (await withReactions(db, [message]))[0] });
      if (message.senderId !== member.id && (action === 'edit' || !member.is_admin)) {
        throw new ForbiddenException('You do not have permission to change this message.');
      }
      if (message.deletedAt !== null) {
        if (action === 'edit') throw new ConflictException('This message has been deleted.');
        return snapshot(false);
      }

      const time = Math.max(Date.now(), (message.editedAt ?? message.createdAt) + 1);
      const originalBodyHash = bodyHash(message.body);
      if (action === 'edit') {
        const input = object(raw);
        if (Object.keys(input).some(field => field !== 'body')) throw new BadRequestException('Unknown message field.');
        const body = trimmed(input.body, 'Message', 2000);
        if (body === message.body) return snapshot(false);
        await db.query(`UPDATE chat_messages SET body = ?, edited_at = ?,
          original_body_hash = COALESCE(original_body_hash, ?) WHERE id = ?`, [body, time, originalBodyHash, message.id]);
        Object.assign(message, { body, editedAt: time });
        return snapshot(true);
      }

      const reason = thread[0] === null && message.senderId !== member.id ? removalReason(raw) : undefined;
      await db.query(`UPDATE chat_messages SET body = '', deleted_at = ?, deleted_by_name = ?,
        original_body_hash = COALESCE(original_body_hash, ?) WHERE id = ?`, [time, member.display_name, originalBodyHash, message.id]);
      const removed = await db.query<{ member_id: number }[]>(
        'DELETE FROM chat_reactions WHERE message_id = ? RETURNING member_id', [message.id]);
      message.reactionRevision += removed.length;
      if (reason) {
        await recordActivity(db, { type: 'message_removed', accountId: message.senderId, actorId: member.id, reason });
      }
      Object.assign(message, { body: '', deletedAt: time, deletedByName: member.display_name });
      return snapshot(true);
    }, { transaction: true });
    if (changed) await this.notices.publishUpdate(thread, message);
    return message;
  }
}
