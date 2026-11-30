import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Injectable,
  NotFoundException, type OnModuleDestroy, Param, Patch, Post, Query, Req,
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
  | ['chat:updated', { memberIds: [number, number] | null; message: Message }];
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

const messageFields = `c.id, c.sender_id AS senderId, c.body, c.created_at AS createdAt,
  c.edited_at AS editedAt, c.deleted_at AS deletedAt, c.deleted_by_name AS deletedByName`;
const messageFrom = 'FROM chat_messages c JOIN members m ON m.id = c.sender_id';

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

  publishUpdate(thread: Participants, message: Message) {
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
      const messages = await db.query<(Message & { kind: 'message' | 'member-joined' })[]>(`
        SELECT c.kind, ${messageFields}, m.display_name AS displayName ${messageFrom}
        WHERE c.member_low IS ? AND c.member_high IS ?
        ${cursor === undefined ? '' : `AND c.id ${comparison} ?`}
        ORDER BY c.id ${forward ? 'ASC' : 'DESC'} LIMIT 50
      `, cursor === undefined ? thread : [...thread, after === '0' ? 0 : id(cursor)]);
      if (!forward) messages.reverse();
      return messages.map(({ kind, ...message }) => kind === 'member-joined'
        ? { kind, id: message.id, displayName: message.displayName, createdAt: message.createdAt }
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
      const [existing] = await db.query<(Message & {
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
        return { message, thread, inserted: false };
      }
      const [message] = await db.query<Message[]>(`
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

  private async changeMessage(request: Request, messageId: string, memberId: string | undefined,
    action: 'edit' | 'delete', raw?: unknown) {
    const { thread, message, changed } = await this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const thread = await participants(db, member.id, memberId);
      const [message] = await db.query<Message[]>(`
        SELECT ${messageFields}, m.display_name AS displayName ${messageFrom}
        WHERE c.id = ? AND c.member_low IS ? AND c.member_high IS ? AND c.kind = 'message'
      `, [id(messageId), ...thread]);
      if (!message) throw new NotFoundException('Message not found.');
      if (message.senderId !== member.id && (action === 'edit' || !member.is_admin)) {
        throw new ForbiddenException('You do not have permission to change this message.');
      }
      if (message.deletedAt !== null) {
        if (action === 'edit') throw new ConflictException('This message has been deleted.');
        return { thread, message, changed: false };
      }

      const time = Math.max(Date.now(), (message.editedAt ?? message.createdAt) + 1);
      const originalBodyHash = bodyHash(message.body);
      if (action === 'edit') {
        const input = object(raw);
        if (Object.keys(input).some(field => field !== 'body')) throw new BadRequestException('Unknown message field.');
        const body = trimmed(input.body, 'Message', 2000);
        if (body === message.body) return { thread, message, changed: false };
        await db.query(`UPDATE chat_messages SET body = ?, edited_at = ?,
          original_body_hash = COALESCE(original_body_hash, ?) WHERE id = ?`, [body, time, originalBodyHash, message.id]);
        return { thread, message: { ...message, body, editedAt: time }, changed: true };
      }

      const reason = thread[0] === null && message.senderId !== member.id ? removalReason(raw) : undefined;
      await db.query(`UPDATE chat_messages SET body = '', deleted_at = ?, deleted_by_name = ?,
        original_body_hash = COALESCE(original_body_hash, ?) WHERE id = ?`, [time, member.display_name, originalBodyHash, message.id]);
      if (reason) {
        await recordActivity(db, { type: 'message_removed', accountId: message.senderId, actorId: member.id, reason });
      }
      return { thread, message: { ...message, body: '', deletedAt: time, deletedByName: member.display_name }, changed: true };
    }, { transaction: true });
    if (changed) await this.notices.publishUpdate(thread, message);
    return message;
  }
}
