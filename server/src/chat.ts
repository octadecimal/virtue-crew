import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Injectable,
  NotFoundException, type OnApplicationBootstrap, type OnModuleDestroy, Param, Patch, Post, Put, Query, Req, StreamableFile,
} from '@nestjs/common';
import type { Request } from 'express';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import { Server, type Socket } from 'socket.io';
import type { EntityManager } from 'typeorm';
import { recordActivity, removalReason } from './admin-activity';
import { Accounts, sessionHash, type Member } from './auth';
import { bodyHash, readMentions, serializeMentions } from './chat-mentions';
import { chatPhoto, chatPhotoContentType } from './chat-photo';
import { chatPolls, pollOptions, type ChatPoll } from './chat-polls';
import { dailyRoundups, recordDailyRoundup, type RoundupEdition } from './chat-roundup';
import { chatPosts, crewMorningHour } from './daily-content';
import { Database } from './database';
import { flag, id, object, trimmed } from './input';
import { activePeer, blockedPair, requireBoundaryOwner, requireOpenPair } from './member-boundaries';
import type { MeetupPhotoAttachment } from './meetup-limits';
import { meetupPhotosStarted, meetupPhotoUrl } from './meetup-photos';
import { submitMessageReport } from './message-reports';
import { cancelMutedNotifications, invalidateNotifications, Notifications, queueGlobalChatNotification, queueNotification } from './notifications';
import { legacyTimeZone, localClockMinute, minute, zonedDate } from './schedule';
import { recordSobrietyCelebrations } from './sobriety';

const accountChanged = { code: 'CHAT_ACCOUNT_CHANGED', message: 'Your signed-in account changed.' };

function messageBody(value: unknown, min: number) {
  if (typeof value !== 'string' || value.trim().length < min || value.length > 2000) {
    throw new BadRequestException(`Message must be ${min}–2000 characters.`);
  }
  return value;
}

export function requireCurrentMember(request: Request, memberId: number) {
  const expected = request.get('x-chat-member-id');
  if (expected !== undefined && id(expected) !== memberId) {
    throw new ConflictException({ statusCode: 409, ...accountChanged });
  }
}

type Participants = [low: number, high: number, announcement: 0] | [low: null, high: null, announcement: 0 | 1];
type ChatScope = { memberIds: [number, number] | null; announcement?: true };
type ChatNotice = ['chat:changed', ('block' | 'mute' | 'announcements')?, 'announcements'?] | ['chat:read'] | ['chat:history-revision', string]
  | ['chat:attendance-changed'] | ['chat:quick-invites-changed'] | ['chat:activity-ideas-changed']
  | ['chat:role']
  | ['chat:poll-changed', ChatScope & { messageId: number }]
  | ['chat:updated', ChatScope & { message: MessageSnapshot }];
type NewChatPost = { senderId: number; thread: Participants; soundId: string; createdAt: number; nativeSessions: Set<string> };
type Mention = import('./chat-markdown.mjs', { with: { 'resolution-mode': 'import' } }).ChatMention;
type ReplyQuote = { id: number; deleted: true } | {
  id: number; deleted: false; displayName: string; excerpt: string; editedAt: number | null; photoUrl?: string;
};
interface Message {
  id: number;
  kind?: 'sobriety-celebration' | 'system';
  photoUrl?: string;
  meetupId?: number;
  quickInviteId?: number;
  meetupPhoto?: MeetupPhotoAttachment;
  senderId: number;
  displayName: string;
  body: string;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
  deletedByName: string | null;
  mentions?: Mention[];
  replyTo?: ReplyQuote;
  // Set on a removed reply or poll, whose quote and options are gone, so clients keep its group break.
  startsGroup?: true;
}

const reactionEmojis = ['👍', '❤️', '😂', '🎉', '😮', '🙏'] as const;
type Emoji = typeof reactionEmojis[number];
type Reactor = { memberId: number; displayName: string };
type Reaction = { emoji: Emoji; members: Reactor[] };
type MessageSnapshot = Message & { reactionRevision?: number; reactions?: Reaction[]; poll?: ChatPoll };
type MessageRow = Omit<Message, 'kind' | 'mentions' | 'photoUrl' | 'meetupId' | 'quickInviteId' | 'meetupPhoto' | 'replyTo'> & {
  celebration?: number;
  mentions_json: string; photoUrl?: string | null; shared_meetup_id: number | null; reactionRevision: number;
  shared_spontaneous_id: number | null;
  shared_meetup_photo_id: number | null; shared_photo_meetup_id: number | null;
  photoMeetupStart?: number | null;
  photoMeetupId?: number | null; photoMeetupTitle?: string | null; liveMeetupPhoto?: number | null;
  replyToId: number | null;
  isPoll?: number | null;
  quoteName?: string | null; quoteExcerpt?: string; quoteEditedAt?: number | null; quotePhotoUrl?: string | null;
};

const messageFields = `c.id, c.sender_id AS senderId, c.body, c.created_at AS createdAt, c.mentions_json,
  c.sobriety_milestone_day IS NOT NULL AS celebration,
  CASE WHEN c.sobriety_milestone_day IS NOT NULL THEN 'Crew celebration' ELSE m.display_name END AS displayName,
  c.edited_at AS editedAt, c.deleted_at AS deletedAt, c.deleted_by_name AS deletedByName, c.shared_meetup_id, c.shared_spontaneous_id,
  c.shared_meetup_photo_id, c.shared_photo_meetup_id, shared_meetup.id AS photoMeetupId, shared_meetup.title AS photoMeetupTitle, shared_photo.id AS liveMeetupPhoto,
  shared_meetup.confirmed_start AS photoMeetupStart,
  c.reaction_revision AS reactionRevision, c.reply_to_id AS replyToId,
  c.original_body_hash LIKE 'poll:%' AS isPoll,
  CASE WHEN tip.id IS NOT NULL THEN 'Daily Tip'
    WHEN q.sobriety_milestone_day IS NOT NULL THEN 'Crew celebration' ELSE qm.display_name END AS quoteName,
  q.edited_at AS quoteEditedAt,
  CASE WHEN tip.id IS NOT NULL THEN 'Daily tip'
    WHEN q.sobriety_milestone_day IS NOT NULL AND q.mentions_json <> '[]'
    THEN replace(CASE WHEN length(q.body) > 160 THEN rtrim(substr(q.body, 1, 160)) || '…' ELSE q.body END, '**', '')
    WHEN length(q.body) > 160 THEN rtrim(substr(q.body, 1, 160)) || '…'
    WHEN q.body = '' AND q.shared_meetup_photo_id IS NOT NULL THEN 'Shared a meetup photo'
    WHEN q.body = '' AND q.shared_meetup_id IS NOT NULL THEN 'Shared a meetup'
    WHEN q.body = '' AND q.shared_spontaneous_id IS NOT NULL THEN 'Shared a quick invite' ELSE q.body END AS quoteExcerpt,
  CASE WHEN EXISTS (SELECT 1 FROM chat_photos p WHERE p.message_id = q.id) THEN '/api/chat/photos/' || q.id END AS quotePhotoUrl,
  CASE WHEN EXISTS (SELECT 1 FROM chat_photos p WHERE p.message_id = c.id) THEN '/api/chat/photos/' || c.id END AS photoUrl`;
const messageFrom = `FROM chat_messages c JOIN members m ON m.id = c.sender_id
  LEFT JOIN chat_messages q ON q.id = c.reply_to_id AND q.member_low IS c.member_low AND q.member_high IS c.member_high
    AND q.announcement = c.announcement
    AND q.kind = 'message' AND q.deleted_at IS NULL AND c.deleted_at IS NULL
  LEFT JOIN members qm ON qm.id = q.sender_id
  LEFT JOIN meetups shared_meetup ON shared_meetup.id = c.shared_photo_meetup_id
  LEFT JOIN meetup_photos shared_photo ON shared_photo.id = c.shared_meetup_photo_id AND shared_photo.meetup_id = shared_meetup.id
    AND shared_photo.removed_at IS NULL
  LEFT JOIN chat_daily_tips tip ON tip.id = c.reply_to_id AND c.member_low IS NULL AND c.announcement = 0 AND c.deleted_at IS NULL`;
const chatRoutes = (suffix: string) => ['crew', 'announcements', 'dm/:memberId'].map(prefix => `${prefix}/${suffix}`);
const pollRoutes = chatRoutes('messages/:messageId/poll');
const reactionRoutes = chatRoutes('messages/:messageId/reactions/:emoji');
const readRoutes = chatRoutes('read');
const muteRoutes = chatRoutes('mute');
const conversationMute = (announcement: 0 | 1) => announcement
  ? 'SELECT 1 FROM announcement_mutes WHERE member_id = pair.owner_id'
  : 'SELECT 1 FROM chat_mutes WHERE member_id = pair.owner_id AND peer_id = pair.peer_id';
const messageRoutes = chatRoutes('messages');
const messageActionRoutes = chatRoutes('messages/:messageId');
const liveMessage = (table: string) => `${table}.kind = 'message' AND ${table}.deleted_at IS NULL`;
const visibleAttendance = `FROM chat_attendance_notices n JOIN members attendee ON attendee.id = n.member_id AND attendee.active = 1
  JOIN meetups e ON e.id = n.meetup_id
  JOIN meetup_rsvps r ON r.meetup_id = e.id AND r.member_id = n.member_id AND r.answer = 'yes' AND r.proposal_version = e.proposal_version`;

function includesAttendance(request: Request, thread: Participants) {
  return thread[0] === null && thread[2] === 0 && request.get('x-chat-attendance') === '1';
}

function includesDailyTips(request: Request, thread: Participants) {
  return thread[0] === null && thread[2] === 0 && request.get('x-chat-daily-tips') === '1';
}

function dailyRoundupVisibility(request: Request, thread: Participants) {
  if (thread[0] !== null || thread[2] !== 0 || request.get('x-chat-daily-roundups') !== '1') return;
  return request.get('x-chat-afternoon-roundups') === '1' ? 'all' : 'morning';
}

export async function hasAttendanceNotice(db: EntityManager, memberId: number, meetupId?: number) {
  const [notice] = await db.query<{ id: number }[]>(`SELECT id FROM chat_attendance_notices
    WHERE member_id = ? ${meetupId === undefined ? '' : 'AND meetup_id = ?'} LIMIT 1`,
  meetupId === undefined ? [memberId] : [memberId, meetupId]);
  return Boolean(notice);
}

const directActivity = `latest_direct_messages AS (
  SELECT member_high AS peer_id, MAX(id) AS latest FROM chat_messages WHERE member_low = ? GROUP BY member_high
  UNION ALL
  SELECT member_low, MAX(id) FROM chat_messages WHERE member_high = ? GROUP BY member_low
), activity AS (
  SELECT messages.peer_id, messages.latest FROM latest_direct_messages messages
  LEFT JOIN chat_closed_conversations closed ON closed.member_id = ? AND closed.peer_id = messages.peer_id
  WHERE closed.closed_after_message_id IS NULL OR messages.latest > closed.closed_after_message_id
)`;

type ChatSummary = {
  unreadCount: number; firstUnreadId: number | null; lastMessage: string | null; lastMessageAt: number | null;
  lastMessageIsCelebration?: true;
  lastMessageHasCelebrationMarkdown?: true;
};

async function withReactions(db: EntityManager, messages: MessageRow[], thread: Participants): Promise<MessageSnapshot[]> {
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
  return messages.map(row => {
    const { reactionRevision } = row;
    const message = toMessage(row, thread);
    if (!reactionRevision) return message;
    const groups = grouped.get(message.id);
    const reactions = reactionEmojis.flatMap(emoji => {
      const members = groups?.get(emoji);
      return members ? [{ emoji, members }] : [];
    });
    return { ...message, reactionRevision, ...(reactions.length ? { reactions } : {}) };
  });
}

async function withMessageDetails(db: EntityManager, messages: MessageRow[], thread: Participants, viewerId: number) {
  const snapshots = await withReactions(db, messages, thread);
  const polls = await chatPolls(db, snapshots.filter(row => row.deletedAt === null).map(row => row.id), viewerId);
  return snapshots.map(message => {
    const poll = polls.get(message.id);
    return poll ? { ...message, poll } : message;
  });
}

async function findMessage(db: EntityManager, messageId: number, thread: Participants) {
  const [message] = await db.query<MessageRow[]>(`
    SELECT ${messageFields} ${messageFrom}
    WHERE c.id = ? AND c.member_low IS ? AND c.member_high IS ? AND c.announcement = ? AND c.kind = 'message'
  `, [messageId, ...thread]);
  if (!message) throw new NotFoundException('Message not found.');
  return message;
}

function toMessage({ mentions_json, photoUrl, shared_meetup_id, shared_spontaneous_id, reactionRevision, replyToId, quoteName, quoteExcerpt, quoteEditedAt, celebration,
  quotePhotoUrl, isPoll, shared_meetup_photo_id, shared_photo_meetup_id: _sourceMeetupId, photoMeetupId, photoMeetupTitle, liveMeetupPhoto, photoMeetupStart = null,
  ...rest }: MessageRow, thread: Participants): Message {
  const photoStarted = meetupPhotosStarted(photoMeetupStart);
  const message: Message = { ...rest, ...(photoUrl ? { photoUrl } : {}),
    ...(celebration ? rest.deletedAt === null ? { kind: 'sobriety-celebration' as const }
      : { kind: 'system' as const, senderId: 0, displayName: 'Crew message' } : {}),
    ...(shared_meetup_id !== null && rest.deletedAt === null ? { meetupId: shared_meetup_id } : {}),
    ...(shared_meetup_photo_id !== null && rest.deletedAt === null ? { meetupPhoto: {
      photoId: shared_meetup_photo_id, meetupId: photoMeetupId ?? null, title: photoMeetupTitle ?? null,
      photoUrl: photoStarted && liveMeetupPhoto != null && photoMeetupId != null ? meetupPhotoUrl(photoMeetupId, liveMeetupPhoto) : null,
      ...(!photoStarted && liveMeetupPhoto != null && photoMeetupStart !== null && { availableAt: photoMeetupStart }),
    } } : {}),
    ...(shared_spontaneous_id !== null && rest.deletedAt === null ? { quickInviteId: shared_spontaneous_id } : {}),
    ...(rest.deletedAt !== null && (replyToId || isPoll) ? { startsGroup: true as const } : {}) };
  if (replyToId && message.deletedAt === null) {
    message.replyTo = quoteName == null ? { id: replyToId, deleted: true } : {
      id: replyToId, deleted: false, displayName: quoteName, excerpt: quoteExcerpt ?? '', editedAt: quoteEditedAt ?? null,
      ...(quotePhotoUrl ? { photoUrl: quotePhotoUrl } : {}),
    };
  }
  if (thread[0] !== null) return message;
  return { ...message, mentions: message.deletedAt === null ? readMentions(message.body, mentions_json) : [] };
}

async function resolveMentions(db: EntityManager, body: string, admin: boolean): Promise<Mention[]> {
  if (!body.includes('@')) return [];
  const { markdownMentionTokens } = await import('./chat-markdown.mjs');
  const tokens = markdownMentionTokens(body);
  const handles = [...new Set(tokens.map(token => token.handle))].filter(handle => handle !== 'all');
  const matches = handles.length ? await db.query<{ id: number; mention_handle: string }[]>(`
    SELECT id, mention_handle FROM members WHERE active = 1 AND mention_handle IN (${handles.map(() => '?').join(', ')})
  `, handles) : [];
  const memberIds = new Map(matches.map(({ id, mention_handle }) => [mention_handle, id]));
  const mentions: Mention[] = [];
  for (const { handle, start, end } of tokens) {
    const memberId = admin && handle === 'all' ? null : memberIds.get(handle);
    if (memberId !== undefined) mentions.push({ start, end, memberId });
  }
  return mentions;
}

function announcementRoute(request: Request) {
  return String(request.route.path).startsWith('/api/chat/announcements/') ? 1 : 0;
}

async function participants(db: EntityManager, request: Request, senderId: number, memberId?: string): Promise<Participants> {
  if (memberId === undefined) return [null, null, announcementRoute(request)];
  const peerId = id(memberId);
  const [peer] = await db.query<{ id: number }[]>('SELECT id FROM members WHERE id = ? AND active = 1 AND id <> ?',
    [peerId, senderId]);
  if (!peer) throw new NotFoundException('Active member not found.');
  return [Math.min(senderId, peerId), Math.max(senderId, peerId), 0];
}

@Injectable()
export class ChatNotices implements OnApplicationBootstrap, OnModuleDestroy {
  // shortcut: notices reach this server process only, add shared delivery if the app runs multiple replicas.
  private io?: Server;
  private heartbeat?: NodeJS.Timeout;
  private sobrietyTimer?: NodeJS.Timeout;
  private attendanceTimer?: NodeJS.Timeout;
  private attendanceCheck?: Promise<void>;
  private dailyContentTimer?: NodeJS.Timeout;
  private historyRevision = randomUUID();

  constructor(private readonly accounts: Accounts, private readonly database: Database) {}

  onApplicationBootstrap() {
    const dailyContent = () => {
      const now = Date.now();
      // Align every check to the wall minute so delayed callbacks never backfill a missed slot.
      this.dailyContentTimer = setTimeout(dailyContent, minute - now % minute);
      this.dailyContentTimer.unref();
      return this.postDailyTip(now).then(() => this.postDailyRoundup(now))
        .catch(() => console.error('Daily Crew Chat check failed.'));
    };
    const tick = () => this.celebrateSobriety().catch(() => console.error('Sobriety milestone check failed.'));
    this.sobrietyTimer = setInterval(() => void tick(), minute);
    this.sobrietyTimer.unref();
    const attendance = () => this.attendanceCheck ??= this.publishDueAttendance()
      .catch(() => console.error('Chat attendance notice check failed.'))
      .finally(() => { this.attendanceCheck = undefined; });
    this.attendanceTimer = setInterval(() => void attendance(), 1000);
    this.attendanceTimer.unref();
    return Promise.all([tick(), attendance(), dailyContent()]);
  }

  async postDailyTip(now = Date.now()) {
    if (!chatPosts.dailyTip || localClockMinute(now, legacyTimeZone) !== crewMorningHour * 60) return;
    const tipDate = new Date(zonedDate(now, legacyTimeZone)).toISOString().slice(0, 10);
    const posted = await this.database.run(db => db.transaction(async tx => {
      await tx.query(`INSERT INTO sqlite_sequence(name, seq) SELECT 'chat_messages', 0
        WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'chat_messages')`);
      const rows = await tx.query<{ id: number }[]>(`INSERT INTO chat_daily_tips(id, tip_date, created_at)
        SELECT seq + 1, ?, ? FROM sqlite_sequence WHERE name = 'chat_messages'
        ON CONFLICT(tip_date) DO NOTHING RETURNING id`, [tipDate, now]);
      if (rows.length) await tx.query("UPDATE sqlite_sequence SET seq = seq + 1 WHERE name = 'chat_messages'");
      return rows.length > 0;
    }));
    if (posted) await this.publish([null, null, 0]);
  }

  async postDailyRoundup(now = Date.now()) {
    const clock = localClockMinute(now, legacyTimeZone);
    if (clock !== crewMorningHour * 60 && !(chatPosts.afternoonRoundup && clock === 16 * 60)) return;
    const posted = await this.database.run(db => recordDailyRoundup(db, now, clock === 16 * 60 ? 'afternoon' : 'morning'));
    if (posted) await this.publish([null, null, 0]);
  }

  async celebrateSobriety(now?: number) {
    const posted = await this.database.run(db => recordSobrietyCelebrations(db, now ?? Date.now()));
    if (posted) await this.publish([null, null, 0]);
  }

  private async publishDueAttendance() {
    const posted = await this.database.run(async db => {
      const now = Date.now();
      const [due] = await db.query('SELECT 1 FROM meetup_rsvps WHERE chat_notice_due_at <= ? LIMIT 1', [now]);
      if (!due) return false;
      return db.transaction(async tx => {
        // Reserve IDs in the same transaction as publication so old binaries keep allocating above the notices.
        await tx.query(`INSERT INTO sqlite_sequence(name, seq) SELECT 'chat_messages', 0
          WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'chat_messages')`);
        const notices = await tx.query<{ id: number }[]>(`
          INSERT INTO chat_attendance_notices(id, meetup_id, member_id, created_at)
          SELECT s.seq + ROW_NUMBER() OVER (ORDER BY r.chat_notice_due_at, r.meetup_id, r.member_id),
            r.meetup_id, r.member_id, ?
          FROM meetup_rsvps r JOIN meetups e ON e.id = r.meetup_id AND e.proposal_version = r.proposal_version
          JOIN members m ON m.id = r.member_id AND m.active = 1
          JOIN sqlite_sequence s ON s.name = 'chat_messages'
          WHERE r.chat_notice_due_at <= ? AND r.answer = 'yes'
            AND NOT EXISTS (SELECT 1 FROM chat_attendance_notices n WHERE n.member_id = r.member_id AND n.meetup_id = r.meetup_id)
          RETURNING id
        `, [now, now]);
        if (notices.length) await tx.query("UPDATE sqlite_sequence SET seq = seq + ? WHERE name = 'chat_messages'", [notices.length]);
        await tx.query('UPDATE meetup_rsvps SET chat_notice_due_at = NULL WHERE chat_notice_due_at <= ?', [now]);
        return notices.length > 0;
      });
    });
    if (posted) await this.publish([null, null, 0]);
  }

  attach(server: HttpServer, sameOrigin: (request: IncomingMessage) => boolean, nativeOrigin?: string) {
    const io = this.io = new Server(server, {
      path: '/api/chat/socket.io',
      serveClient: false,
      maxHttpBufferSize: 1024,
      cors: nativeOrigin ? { origin: (origin, accept) => accept(null, origin === nativeOrigin), credentials: true } : undefined,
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
      socket.emit('chat:history-revision', this.historyRevision, Date.now());
    });
    this.heartbeat = setInterval(() => {
      for (const socket of io.sockets.sockets.values()) void this.check(socket);
    }, 25_000);
    this.heartbeat.unref();
  }

  onModuleDestroy() {
    clearTimeout(this.dailyContentTimer);
    clearInterval(this.heartbeat);
    clearInterval(this.sobrietyTimer);
    clearInterval(this.attendanceTimer);
    this.io?.disconnectSockets(true);
    this.io?.engine.close();
  }

  private async check(socket: Socket, notice?: ChatNotice, incoming?: NewChatPost) {
    try {
      await this.accounts.asMember(socket.request, async (db, member) => {
        if (member.id !== socket.data.memberId) socket.disconnect(true);
        else if (notice && socket.connected) {
          if (incoming && incoming.senderId !== member.id) {
            const { senderId, thread } = incoming;
            const peer = thread[0] === null ? member.id : senderId;
            const [{ muted }] = await db.query<{ muted: number }[]>(`
              WITH pair(owner_id, peer_id) AS (VALUES (?, ?))
              SELECT EXISTS (${conversationMute(thread[2])}) AS muted FROM pair
            `, [member.id, peer]);
            if (!muted && socket.connected) socket.emit('chat:incoming', incoming.soundId, incoming.createdAt,
              incoming.nativeSessions.has(socket.data.sessionHash));
          }
          const [event, ...args] = notice;
          socket.emit(event, ...args);
        }
      });
    } catch {
      socket.disconnect(true);
    }
  }

  private async notify(thread: Participants, notice: ChatNotice, incoming?: NewChatPost) {
    const sockets = this.io?.sockets.sockets.values() ?? [];
    await Promise.all(Array.from(sockets, socket =>
      thread[0] === null || thread[0] === socket.data.memberId || thread[1] === socket.data.memberId
        ? this.check(socket, notice, incoming) : undefined,
    ));
  }

  publish(thread: Participants, post?: Omit<NewChatPost, 'thread'>) {
    return this.notify(thread, thread[2] ? ['chat:changed', 'announcements'] : ['chat:changed'],
      post && { ...post, thread });
  }

  publishBoundaries([low, high]: [number, number], change: 'block' | 'mute', announcement = false) {
    return this.notify([low, high, 0], announcement ? ['chat:changed', change, 'announcements'] : ['chat:changed', change]);
  }

  publishUpdate(thread: Participants, { poll: _privatePoll, ...message }: MessageSnapshot) {
    return this.notify(thread, ['chat:updated', {
      memberIds: thread[0] === null ? null : [thread[0], thread[1]],
      ...(thread[2] ? { announcement: true } : {}), message,
    }]);
  }

  publishPollChange(thread: Participants, messageId: number) {
    return this.notify(thread, ['chat:poll-changed', {
      memberIds: thread[0] === null ? null : [thread[0], thread[1]],
      ...(thread[2] ? { announcement: true } : {}), messageId,
    }]);
  }

  async publishRead(memberId: number) {
    const sockets = this.io?.sockets.sockets.values() ?? [];
    await Promise.all(Array.from(sockets, socket =>
      socket.data.memberId === memberId ? this.check(socket, ['chat:read']) : undefined,
    ));
  }

  publishRoleChange(memberId: number) {
    return this.notify([memberId, memberId, 0], ['chat:role']);
  }

  isDirectFocused(hash: string, peerId: number) {
    for (const socket of this.io?.sockets.sockets.values() ?? []) {
      if (socket.data.sessionHash === hash && socket.data.focusedPeer === peerId) return true;
    }
    return false;
  }

  publishMemberDeletion() {
    this.historyRevision = randomUUID();
    return this.notify([null, null, 0], ['chat:history-revision', this.historyRevision]);
  }

  publishAttendanceChange() {
    return this.notify([null, null, 0], ['chat:attendance-changed']);
  }

  publishQuickInvitesChange() {
    return this.notify([null, null, 0], ['chat:quick-invites-changed']);
  }

  publishActivityIdeasChange() {
    return this.notify([null, null, 0], ['chat:activity-ideas-changed']);
  }
}

@Controller('chat')
export class ChatController {
  constructor(private readonly accounts: Accounts, private readonly notices: ChatNotices,
    private readonly notifications: Notifications) {}

  private requirePostingAccess(announcement: 0 | 1, member: Member) {
    if (announcement && !this.accounts.isOperator(member)) {
      throw new ForbiddenException('Only the Operator can post announcements');
    }
  }

  @Get('threads')
  threads(@Req() request: Request) {
    return this.accounts.asMember(request, (db, member) => {
      requireCurrentMember(request, member.id);
      return db.query(`
        WITH ${directActivity}
        SELECT m.id AS memberId, m.display_name AS displayName
        FROM activity JOIN members m ON m.id = activity.peer_id
        WHERE m.active = 1 ORDER BY activity.latest DESC
      `, [member.id, member.id, member.id]);
    });
  }

  @Get('conversations')
  conversations(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const rows = await db.query<(ChatSummary & {
        memberId: number | null; displayName: string | null; announcement: number; celebrationMentions: string | null;
      })[]>(`
        WITH ${directActivity}, conversations AS (
          SELECT NULL AS memberId, NULL AS displayName, NULL AS low, NULL AS high, NULL AS activityId, 0 AS announcement
          UNION ALL
          SELECT NULL, NULL, NULL, NULL, MAX(id), 1 FROM chat_messages
            WHERE member_low IS NULL AND member_high IS NULL AND announcement = 1
          UNION ALL
          SELECT peer.id, peer.display_name, MIN(peer.id, ?), MAX(peer.id, ?), activity.latest, 0
          FROM activity JOIN members peer ON peer.id = activity.peer_id WHERE peer.active = 1
        )
        SELECT t.memberId, t.displayName, t.announcement, COUNT(unread.id) AS unreadCount, MIN(unread.id) AS firstUnreadId,
          CASE WHEN latest.body <> '' THEN latest.body
            WHEN latest.shared_meetup_photo_id IS NOT NULL THEN 'Shared a meetup photo'
            WHEN latest.shared_meetup_id IS NOT NULL THEN 'Shared a meetup'
            WHEN latest.shared_spontaneous_id IS NOT NULL THEN 'Shared a quick invite'
            WHEN latest.id IS NOT NULL THEN 'Shared a photo' END AS lastMessage,
          latest.created_at AS lastMessageAt,
          CASE WHEN latest.sobriety_milestone_day IS NOT NULL THEN latest.mentions_json END AS celebrationMentions
        FROM conversations t
        LEFT JOIN chat_read_cursors r ON t.announcement = 0 AND r.member_id = ? AND r.peer_id = COALESCE(t.memberId, ?)
        LEFT JOIN announcement_read_cursors a ON t.announcement = 1 AND a.member_id = ?
        LEFT JOIN chat_messages latest ON latest.id = (
          SELECT c.id FROM chat_messages c WHERE c.member_low IS t.low AND c.member_high IS t.high
            AND c.announcement = t.announcement AND ${liveMessage('c')} ORDER BY c.id DESC LIMIT 1
        )
        LEFT JOIN chat_messages unread ON unread.member_low IS t.low AND unread.member_high IS t.high
          AND unread.announcement = t.announcement AND unread.id > COALESCE(r.last_read_id, a.last_read_id, ?)
          AND unread.sender_id <> ? AND ${liveMessage('unread')}
        GROUP BY t.memberId, t.announcement
        ORDER BY (t.memberId IS NOT NULL OR t.announcement = 1), t.activityId DESC, t.memberId
      `, [member.id, member.id, member.id, member.id, member.id, member.id, member.id, member.id, member.chat_read_baseline, member.id]);
      const globals = rows.filter(row => row.memberId === null);
      const [crew, announcements] = globals.map(({ memberId, displayName, announcement, celebrationMentions, ...summary }): ChatSummary => {
        if (celebrationMentions === null || summary.lastMessage === null) return summary;
        return { ...summary, lastMessageIsCelebration: true,
          ...(readMentions(summary.lastMessage, celebrationMentions).length ? { lastMessageHasCelebrationMarkdown: true } : {}) };
      });
      const direct = rows.flatMap(({ memberId, displayName, announcement, celebrationMentions, ...summary }) =>
        memberId !== null && displayName !== null ? [{ memberId, displayName, ...summary }] : []);
      const order = rows.map<number | 'crew' | 'announcements'>(({ memberId, announcement }) =>
        memberId ?? (announcement ? 'announcements' : 'crew'));
      return { crew, announcements, direct, order };
    });
  }

  @Get(muteRoutes)
  conversationSettings(@Req() request: Request, @Param('memberId') memberId?: string) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const peer = memberId === undefined ? member.id : await activePeer(db, member.id, memberId);
      const [state] = await db.query<{ muted: number; blocked: number; blockedByYou: number }[]>(`
        WITH pair(owner_id, peer_id) AS (VALUES (?, ?))
        SELECT EXISTS (${conversationMute(announcementRoute(request))}) AS muted,
          ${blockedPair('pair.owner_id', 'pair.peer_id')} AS blocked,
          EXISTS (SELECT 1 FROM member_blocks WHERE owner_id = pair.owner_id AND peer_id = pair.peer_id) AS blockedByYou
        FROM pair
      `, [member.id, peer]);
      return { muted: Boolean(state.muted), blocked: Boolean(state.blocked), blockedByYou: Boolean(state.blockedByYou) };
    });
  }

  @Put(muteRoutes)
  @HttpCode(204)
  async mute(@Req() request: Request, @Body() raw: unknown, @Param('memberId') memberId?: string) {
    const announcement = announcementRoute(request);
    const memberIdChanged = await this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const body = object(raw);
      requireBoundaryOwner(body, member.id, ['muted']);
      const peer = memberId === undefined ? member.id : await activePeer(db, member.id, memberId);
      const key = announcement ? [member.id] : [member.id, peer];
      if (flag(body.muted, 'Mute notifications')) {
        await db.query(announcement
          ? 'INSERT INTO announcement_mutes(member_id) VALUES (?) ON CONFLICT DO NOTHING'
          : 'INSERT INTO chat_mutes(member_id, peer_id) VALUES (?, ?) ON CONFLICT DO NOTHING', key);
        await cancelMutedNotifications(db, member.id, peer, announcement);
      } else {
        await db.query(announcement
          ? 'DELETE FROM announcement_mutes WHERE member_id = ?'
          : 'DELETE FROM chat_mutes WHERE member_id = ? AND peer_id = ?', key);
      }
      return member.id;
    }, { transaction: true });
    await this.notices.publishBoundaries([memberIdChanged, memberIdChanged], 'mute', Boolean(announcement));
  }

  @Post(chatRoutes('messages/:messageId/report'))
  report(@Req() request: Request, @Param('messageId') messageId: string,
    @Body() raw: unknown, @Param('memberId') memberId?: string) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const thread = await participants(db, request, member.id, memberId);
      const message = await findMessage(db, id(messageId), thread);
      return submitMessageReport(db, member, message, thread[0] !== null, thread[2], raw ?? {});
    }, { transaction: true });
  }

  @Get('dm/message-links/:messageId')
  directMessageLink(@Req() request: Request, @Param('messageId') messageId: string) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const [peer] = await db.query<{ peerId: number }[]>(`
        SELECT p.id AS peerId FROM chat_messages c
        JOIN members p ON p.id = CASE WHEN c.member_low = ? THEN c.member_high ELSE c.member_low END AND p.active = 1
        WHERE c.id = ? AND ? IN (c.member_low, c.member_high) AND ${liveMessage('c')}
      `, [member.id, id(messageId), member.id]);
      if (!peer) throw new NotFoundException('Linked message is unavailable.');
      return peer;
    });
  }

  @Get(readRoutes)
  readState(@Req() request: Request, @Param('memberId') peerId?: string) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const thread = await participants(db, request, member.id, peerId);
      const cursor = thread[2] ? 'announcement_read_cursors WHERE member_id = ?'
        : 'chat_read_cursors WHERE member_id = ? AND peer_id = ?';
      const key = thread[2] ? [member.id] : [member.id, peerId ?? member.id];
      const roundups = dailyRoundupVisibility(request, thread);
      const [firstUnread] = await db.query<{ id: number; hasOlder: number }[]>(`
        SELECT c.id, (EXISTS (SELECT 1 FROM chat_messages older WHERE older.member_low IS c.member_low
          AND older.member_high IS c.member_high AND older.announcement = c.announcement AND older.id < c.id)
          ${includesAttendance(request, thread) ? `OR EXISTS (SELECT 1 ${visibleAttendance} WHERE n.id < c.id)` : ''}
          ${includesDailyTips(request, thread) ? 'OR EXISTS (SELECT 1 FROM chat_daily_tips tip WHERE tip.id < c.id)' : ''}
          ${roundups ? `OR EXISTS (SELECT 1 FROM chat_daily_roundups WHERE id < c.id
            ${roundups === 'morning' ? "AND edition = 'morning'" : ''})` : ''}
        ) AS hasOlder
        FROM chat_messages c WHERE c.member_low IS ? AND c.member_high IS ? AND c.announcement = ? AND ${liveMessage('c')}
          AND c.sender_id <> ? AND c.id > COALESCE((SELECT last_read_id FROM ${cursor}), ?)
        ORDER BY c.id LIMIT 1
      `, [...thread, member.id, ...key, member.chat_read_baseline]);
      return { firstUnreadId: firstUnread?.id ?? null, hasOlder: Boolean(firstUnread?.hasOlder) };
    });
  }

  @Put(readRoutes)
  @HttpCode(204)
  async markRead(@Req() request: Request, @Body() raw: unknown, @Param('memberId') peerId?: string) {
    const changed = await this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const thread = await participants(db, request, member.id, peerId);
      const input = object(raw);
      if (Object.keys(input).some(field => field !== 'messageId')) throw new BadRequestException('Unknown read field.');
      const messageId = id(input.messageId);
      const [message] = await db.query<{ id: number }[]>(`
        SELECT id FROM chat_messages WHERE id = ? AND member_low IS ? AND member_high IS ? AND announcement = ?
      `, [messageId, ...thread]);
      if (!message) throw new NotFoundException('Message not found.');
      if (messageId <= member.chat_read_baseline) return;
      const table = thread[2] ? 'announcement_read_cursors' : 'chat_read_cursors';
      const columns = thread[2] ? 'member_id' : 'member_id, peer_id';
      const values = thread[2] ? '?, ?' : '?, ?, ?';
      const key = thread[2] ? [member.id] : [member.id, peerId ?? member.id];
      const [row] = await db.query<{ last_read_id: number }[]>(`
        INSERT INTO ${table}(${columns}, last_read_id) VALUES (${values})
        ON CONFLICT(${columns}) DO UPDATE SET last_read_id = excluded.last_read_id
        WHERE excluded.last_read_id > ${table}.last_read_id RETURNING last_read_id
      `, [...key, messageId]);
      if (row) return member.id;
    }, { transaction: true });
    if (changed) await this.notices.publishRead(changed);
  }

  @Put('dm/:memberId/close')
  @HttpCode(204)
  async closeDirectChat(@Req() request: Request, @Param('memberId') memberId: string) {
    const owner = await this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const peer = await activePeer(db, member.id, memberId);
      const [{ latest }] = await db.query<{ latest: number }[]>(`
        SELECT COALESCE(MAX(id), 0) AS latest FROM chat_messages
        WHERE member_low = ? AND member_high = ? AND announcement = ?
      `, [Math.min(member.id, peer), Math.max(member.id, peer), 0]);
      await db.query(`
        INSERT INTO chat_closed_conversations(member_id, peer_id, closed_after_message_id) VALUES (?, ?, ?)
        ON CONFLICT(member_id, peer_id) DO UPDATE SET closed_after_message_id =
          MAX(chat_closed_conversations.closed_after_message_id, excluded.closed_after_message_id)
      `, [member.id, peer, latest]);
      if (latest > member.chat_read_baseline) {
        await db.query(`
          INSERT INTO chat_read_cursors(member_id, peer_id, last_read_id) VALUES (?, ?, ?)
          ON CONFLICT(member_id, peer_id) DO UPDATE SET last_read_id = excluded.last_read_id
          WHERE excluded.last_read_id > chat_read_cursors.last_read_id
        `, [member.id, peer, latest]);
      }
      return member.id;
    }, { transaction: true });
    await this.notices.publishRead(owner);
  }

  @Get(messageRoutes)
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
      const thread = await participants(db, request, member.id, memberId);
      const includeAttendance = includesAttendance(request, thread);
      const includeDailyTips = includesDailyTips(request, thread);
      const includeRoundups = dailyRoundupVisibility(request, thread);
      const bounds = cursor === undefined ? [] : [after === '0' ? 0 : id(cursor)];
      const timeline = await db.query<{
        id: number; kind: 'message' | 'member-joined' | 'meetup-attendance' | 'daily-tip' | 'daily-roundup'; createdAt: number;
        localDate: string; roundupEdition: RoundupEdition | null;
        displayName: string; meetupId: number; meetupTitle: string; memberId: number | null;
      }[]>(`
        SELECT c.id AS id, c.kind, c.created_at AS createdAt, m.display_name AS displayName,
          NULL AS meetupId, NULL AS meetupTitle, NULL AS memberId, NULL AS localDate, NULL AS roundupEdition
        FROM chat_messages c JOIN members m ON m.id = c.sender_id
        WHERE c.member_low IS ? AND c.member_high IS ? AND c.announcement = ?
          ${bounds.length ? `AND c.id ${comparison} ?` : ''}
        ${includeAttendance ? `
          UNION ALL
          SELECT n.id, 'meetup-attendance', n.created_at,
            CASE WHEN attendee.show_meetup_attendance = 1 THEN attendee.display_name ELSE 'Crew member' END,
            n.meetup_id, e.title, CASE WHEN attendee.show_meetup_attendance = 1 THEN n.member_id END, NULL, NULL
          ${visibleAttendance}
          ${bounds.length ? `WHERE n.id ${comparison} ?` : ''}
        ` : ''}
        ${includeDailyTips ? `UNION ALL
          SELECT id, 'daily-tip', created_at, NULL, NULL, NULL, NULL, tip_date, NULL FROM chat_daily_tips
          ${bounds.length ? `WHERE id ${comparison} ?` : ''}` : ''}
        ${includeRoundups ? `UNION ALL
          SELECT id, 'daily-roundup', created_at, NULL, NULL, NULL, NULL, roundup_date, edition FROM chat_daily_roundups
          WHERE ${includeRoundups === 'morning' ? "edition = 'morning'" : '1 = 1'}
          ${bounds.length ? `AND id ${comparison} ?` : ''}` : ''}
        ORDER BY id ${forward ? 'ASC' : 'DESC'} LIMIT 50
      `, [...thread, ...bounds, ...(includeAttendance ? bounds : []), ...(includeDailyTips ? bounds : []), ...(includeRoundups ? bounds : [])]);
      if (!forward) timeline.reverse();
      const messageIds = timeline.filter(row => row.kind === 'message').map(row => row.id);
      const messages = messageIds.length ? await db.query<MessageRow[]>(`
        SELECT ${messageFields} ${messageFrom} WHERE c.id IN (${messageIds.map(() => '?').join(', ')})
      `, messageIds) : [];
      const snapshots = new Map((await withMessageDetails(db, messages, thread, member.id)).map(row => [row.id, row]));
      const roundups = await dailyRoundups(db, timeline.flatMap(row => row.kind === 'daily-roundup'
        ? [{ id: row.id, createdAt: row.createdAt, date: row.localDate,
          ...(row.roundupEdition === 'afternoon' && { edition: row.roundupEdition }) }] : []), member.id,
        request.get('x-chat-roundup-proposals') === '1');
      return timeline.map(({ kind, id, displayName, createdAt, memberId, meetupId, meetupTitle, localDate }) => {
        if (kind === 'daily-roundup') return roundups.get(id);
        if (kind === 'daily-tip') return { kind, id, createdAt, tipDate: localDate };
        if (kind === 'member-joined') return { kind, id, displayName, createdAt };
        if (kind === 'meetup-attendance') return {
          kind, id, createdAt, meetupId, meetupTitle, displayName, ...(memberId === null ? {} : { memberId }),
        };
        return snapshots.get(id);
      }).filter(row => row !== undefined);
    });
  }

  @Post(messageRoutes)
  async send(@Req() request: Request, @Body() raw: unknown, @Param('memberId') memberId?: string): Promise<MessageSnapshot> {
    const { message, thread, post } = await this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      this.requirePostingAccess(announcementRoute(request), member);
      const input = object(raw);
      if (Object.keys(input).some(field => !['body', 'clientId', 'photo', 'meetupId', 'quickInviteId', 'meetupPhotoId', 'replyToId', 'pollOptions', 'showResultsWhileOpen'].includes(field))) {
        throw new BadRequestException('Unknown message field.');
      }
      const options = input.pollOptions === undefined ? null : pollOptions(input.pollOptions);
      const showResultsWhileOpen = input.showResultsWhileOpen === undefined ? false : flag(input.showResultsWhileOpen, 'Show results while voting is open');
      if (!options && input.showResultsWhileOpen !== undefined) throw new BadRequestException('Result visibility applies to polls.');
      const meetupId = input.meetupId === undefined ? null : id(input.meetupId);
      const quickInviteId = input.quickInviteId === undefined ? null : id(input.quickInviteId);
      const meetupPhotoId = input.meetupPhotoId === undefined ? null : id(input.meetupPhotoId);
      const attachmentCount = [Boolean(options), input.photo !== undefined, meetupId !== null, quickInviteId !== null, meetupPhotoId !== null]
        .filter(Boolean).length;
      const minBody = attachmentCount ? 0 : 1;
      const body = options ? trimmed(input.body, 'Question', 2000) : messageBody(input.body ?? (minBody ? undefined : ''), minBody);
      // Preserve the original poll identity for retries after removal.
      const pollHash = options ? `poll:${bodyHash(JSON.stringify([body, options, showResultsWhileOpen]))}` : null;
      const photo = input.photo === undefined ? null : await chatPhoto(input.photo);
      const photoHash = photo ? bodyHash(String(input.photo)) : null;
      const replyToId = input.replyToId === undefined ? null : id(input.replyToId);
      const clientId = input.clientId;
      if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientId)) {
        throw new BadRequestException('Invalid client message ID.');
      }
      const thread = await participants(db, request, member.id, memberId);
      if (thread[0] !== null) await requireOpenPair(db, thread[0], thread[1], 'Private messaging is blocked.');
      const [existing] = await db.query<(MessageRow & {
        member_low: number | null; member_high: number | null; announcement: number;
        original_body_hash: string | null; photo_hash: string | null;
      })[]>(`
        SELECT ${messageFields}, c.member_low, c.member_high, c.announcement, c.original_body_hash, c.photo_hash
        ${messageFrom} WHERE c.sender_id = ? AND c.client_id = ?
      `, [member.id, clientId]);
      if (existing) {
        const { member_low, member_high, announcement, original_body_hash, photo_hash, ...row } = existing;
        // Legacy sends omitted the flag and always displayed live results.
        const matches = options ? original_body_hash === pollHash || (input.showResultsWhileOpen !== false
          && original_body_hash === `poll:${bodyHash(JSON.stringify([body, options]))}`)
          : original_body_hash === null ? row.body === body : original_body_hash === bodyHash(body);
        if (!matches || photo_hash !== photoHash || row.shared_meetup_photo_id !== meetupPhotoId ||
          row.shared_meetup_id !== meetupId ||
          row.shared_spontaneous_id !== quickInviteId || row.replyToId !== replyToId ||
          member_low !== thread[0] || member_high !== thread[1] || announcement !== thread[2]) {
          throw new ConflictException('This client message ID is already in use.');
        }
        return { message: (await withMessageDetails(db, [row], thread, member.id))[0], thread, post: undefined };
      }
      if (attachmentCount > 1) throw new BadRequestException('Share one attachment per message.');
      const [meetupPhoto] = meetupPhotoId === null ? [] : await db.query<{ meetup_id: number; confirmed_start: number | null }[]>(`
        SELECT p.meetup_id, m.confirmed_start FROM meetup_photos p JOIN meetups m ON m.id = p.meetup_id
        WHERE p.id = ? AND p.removed_at IS NULL
      `, [meetupPhotoId]);
      if (meetupPhotoId !== null && (!meetupPhoto || !meetupPhotosStarted(meetupPhoto.confirmed_start))) {
        throw new BadRequestException('That meetup photo is unavailable.');
      }
      if (meetupId !== null) {
        const [meetup] = await db.query<{ id: number }[]>('SELECT id FROM meetups WHERE id = ?', [meetupId]);
        if (!meetup) throw new BadRequestException('That meetup is no longer available.');
      }
      if (replyToId !== null) {
        const [target] = await db.query(`SELECT id FROM chat_messages
          WHERE id = ? AND member_low IS ? AND member_high IS ? AND announcement = ?
            AND kind = 'message' AND deleted_at IS NULL
          ${thread[0] === null && thread[2] === 0 ? 'UNION ALL SELECT id FROM chat_daily_tips WHERE id = ?' : ''}`,
        [replyToId, ...thread, ...(thread[0] === null && thread[2] === 0 ? [replyToId] : [])]);
        if (!target) throw new BadRequestException('Choose an available message to reply to.');
      }
      const mentions = thread[0] === null ? await resolveMentions(db, body, Boolean(member.is_admin)) : [];
      const now = Date.now();
      if (quickInviteId !== null) {
        const recipient = thread[0] === member.id ? thread[1] : thread[0];
        const [invite] = await db.query(`
          WITH viewers(sender, recipient) AS (VALUES (?, ?))
          SELECT i.id FROM spontaneous_invitations i
          JOIN members organizer ON organizer.id = i.organizer_id AND organizer.active = 1
          CROSS JOIN viewers
          WHERE i.id = ? AND i.canceled_at IS NULL AND i.expires_at > ?
            AND NOT ${blockedPair('i.organizer_id', 'viewers.sender')}
            AND NOT ${blockedPair('i.organizer_id', 'viewers.recipient')}
        `, [member.id, recipient, quickInviteId, now]);
        if (!invite) throw new BadRequestException('That quick invite is no longer available to this conversation.');
      }
      const [row] = await db.query<MessageRow[]>(`
        INSERT INTO chat_messages(sender_id, client_id, member_low, member_high, announcement, body, created_at,
          mentions_json, photo_hash, shared_meetup_id, shared_spontaneous_id, shared_meetup_photo_id, shared_photo_meetup_id, reply_to_id, original_body_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING id, sender_id AS senderId, ? AS displayName, body, created_at AS createdAt, mentions_json, reaction_revision AS reactionRevision,
          edited_at AS editedAt, deleted_at AS deletedAt, deleted_by_name AS deletedByName, shared_meetup_id, shared_spontaneous_id,
          shared_meetup_photo_id, shared_photo_meetup_id, reply_to_id AS replyToId
      `, [member.id, clientId, ...thread, body, now, serializeMentions(body, mentions), photoHash,
        meetupId, quickInviteId, meetupPhotoId, meetupPhoto?.meetup_id ?? null, replyToId, pollHash, member.display_name]);
      if (photo) {
        await db.query('INSERT INTO chat_photos(message_id, jpeg) VALUES (?, ?)', [row.id, photo]);
        row.photoUrl = `/api/chat/photos/${row.id}`;
      }
      if (options) await db.query('INSERT INTO chat_polls(message_id, options_json, show_results_while_open) VALUES (?, ?, ?)',
        [row.id, JSON.stringify(options), Number(showResultsWhileOpen)]);
      const fullRow = replyToId === null && meetupPhotoId === null ? row : await findMessage(db, row.id, thread);
      const message = options ? (await withMessageDetails(db, [fullRow], thread, member.id))[0] : toMessage(fullRow, thread);
      const soundId = randomUUID();
      if (thread[0] === null) {
        const mentionedIds = new Set(mentions.map(mention => mention.memberId));
        const recipients = await db.query<{ id: number }[]>('SELECT id FROM members WHERE active = 1 AND id <> ?', [member.id]);
        for (const recipient of recipients) {
          await queueGlobalChatNotification(db, recipient.id, member.id, message.id,
            mentionedIds.has(null) || mentionedIds.has(recipient.id), thread[2], soundId);
        }
      } else {
        const recipient = thread[0] === member.id ? thread[1] : thread[0];
        await db.query(`DELETE FROM chat_closed_conversations
          WHERE (member_id = ? AND peer_id = ?) OR (member_id = ? AND peer_id = ?)`,
        [member.id, recipient, recipient, member.id]);
        await queueNotification(db, recipient, 'direct', {
          title: 'New direct message', body: 'Open Virtue Crew to see your message.',
          url: `/chat/dm/${member.id}`, tag: `direct-${message.id}`, soundId,
        }, undefined, null, { actorId: member.id, peerId: member.id });
      }
      const nativeSessions = await this.notifications.nativeChatDestinations(db, message.id, soundId);
      return { message, thread, post: { senderId: message.senderId, soundId, createdAt: message.createdAt, nativeSessions } };
    }, { transaction: true });
    if (post) await this.notices.publish(thread, post);
    return message;
  }

  @Get('photos/:messageId')
  @Header('Cross-Origin-Resource-Policy', 'same-origin')
  photo(@Req() request: Request, @Param('messageId') messageId: string) {
    return this.accounts.asMember(request, async (db, member) => {
      const [photo] = await db.query<{ jpeg: Buffer }[]>(`SELECT p.jpeg FROM chat_photos p JOIN chat_messages c ON c.id = p.message_id
        WHERE c.id = ? AND (c.member_low IS NULL OR ((c.member_low = ? OR c.member_high = ?)
          AND EXISTS (SELECT 1 FROM members peer WHERE peer.id = CASE WHEN c.member_low = ? THEN c.member_high ELSE c.member_low END AND peer.active = 1)))`,
      [id(messageId), member.id, member.id, member.id]);
      if (!photo) throw new NotFoundException('Photo not found.');
      return new StreamableFile(photo.jpeg, { type: chatPhotoContentType(photo.jpeg) });
    });
  }

  @Get(pollRoutes)
  poll(@Req() request: Request, @Param('messageId') messageId: string, @Param('memberId') memberId?: string) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const thread = await participants(db, request, member.id, memberId);
      const row = await findMessage(db, id(messageId), thread);
      const [message] = await withMessageDetails(db, [row], thread, member.id);
      if (!message.poll) throw new NotFoundException('Poll not found.');
      return message;
    });
  }

  @Put(pollRoutes.map(route => `${route}/vote`))
  vote(@Req() request: Request, @Param('messageId') messageId: string, @Body() raw: unknown, @Param('memberId') memberId?: string) {
    const body = object(raw);
    if (Object.keys(body).some(field => field !== 'optionId')) throw new BadRequestException('Unknown vote field.');
    return this.changePoll(request, messageId, memberId, body.optionId === null ? null : id(body.optionId));
  }

  @Put(pollRoutes.map(route => `${route}/close`))
  closePoll(@Req() request: Request, @Param('messageId') messageId: string, @Param('memberId') memberId?: string) {
    return this.changePoll(request, messageId, memberId);
  }

  private async changePoll(request: Request, messageId: string, memberId: string | undefined, optionId?: number | null) {
    const { thread, message, changed } = await this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const thread = await participants(db, request, member.id, memberId);
      const row = await findMessage(db, id(messageId), thread);
      const [message] = await withMessageDetails(db, [row], thread, member.id);
      const { poll } = message;
      if (!poll) throw new NotFoundException('Poll not found.');
      if (optionId === undefined) {
        if (message.senderId !== member.id) throw new ForbiddenException('Only the creator can close this poll.');
        this.requirePostingAccess(thread[2], member);
      }
      if (thread[0] !== null) await requireOpenPair(db, thread[0], thread[1], 'Private messaging is blocked.');
      if (poll.closedAt !== null) {
        if (optionId !== undefined) throw new ConflictException('This poll is closed.');
        return { thread, message, changed: false };
      }
      if (optionId === undefined) {
        await db.query('UPDATE chat_polls SET closed_at = ?, revision = revision + 1 WHERE message_id = ?', [Date.now(), row.id]);
      } else if (optionId === poll.selectedOptionId) {
        return { thread, message, changed: false };
      } else if (optionId === null) {
        await db.query('DELETE FROM chat_poll_votes WHERE message_id = ? AND member_id = ?', [row.id, member.id]);
      } else {
        if (optionId > poll.options.length) throw new BadRequestException('Choose an available poll option.');
        await db.query(`INSERT INTO chat_poll_votes(message_id, member_id, option_id) VALUES (?, ?, ?)
          ON CONFLICT(message_id, member_id) DO UPDATE SET option_id = excluded.option_id`, [row.id, member.id, optionId]);
      }
      message.poll = (await chatPolls(db, [row.id], member.id)).get(row.id);
      return { thread, message, changed: true };
    }, { transaction: true });
    if (changed) await this.notices.publishPollChange(thread, message.id);
    return message;
  }

  @Patch(messageActionRoutes)
  edit(@Req() request: Request, @Param('messageId') messageId: string,
    @Body() raw: unknown, @Param('memberId') memberId?: string) {
    return this.changeMessage(request, messageId, memberId, 'edit', raw);
  }

  @Delete(messageActionRoutes)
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
      const thread = await participants(db, request, member.id, memberId);
      const message = await findMessage(db, id(messageId), thread);
      if (message.deletedAt !== null) throw new NotFoundException('Message not found.');
      if (add && thread[0] !== null) await requireOpenPair(db, thread[0], thread[1], 'Private messaging is blocked.');
      const changed = await db.query<{ message_id: number }[]>(add
        ? `INSERT INTO chat_reactions (message_id, member_id, emoji) VALUES (?, ?, ?)
           ON CONFLICT (message_id, member_id, emoji) DO NOTHING RETURNING message_id`
        : 'DELETE FROM chat_reactions WHERE message_id = ? AND member_id = ? AND emoji = ? RETURNING message_id',
      [message.id, member.id, emoji]);
      if (changed.length) {
        message.reactionRevision++;
        const tag = `reaction-${message.id}-${member.id}-${emoji}`;
        if (add && !message.celebration && message.senderId !== member.id) {
          await queueNotification(db, message.senderId, 'reaction', {
            title: 'New chat reaction', body: `${member.display_name} reacted ${emoji} to your message.`,
            url: thread[0] === null ? (thread[2] ? '/chat/announcements' : '/chat') : `/chat/dm/${member.id}`,
            tag,
          }, Date.now() + 20_000, null, { actorId: member.id, peerId: thread[0] === null ? null : member.id, announcement: thread[2] });
        } else if (!add) {
          await invalidateNotifications(db, tag, ['reaction']);
        }
      }
      return { thread, message: (await withMessageDetails(db, [message], thread, member.id))[0], changed: changed.length > 0 };
    }, { transaction: true });
    if (changed) await this.notices.publishUpdate(thread, message);
    return message;
  }

  private async changeMessage(request: Request, messageId: string, memberId: string | undefined,
    action: 'edit' | 'delete', raw?: unknown) {
    const { thread, message, changed } = await this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const thread = await participants(db, request, member.id, memberId);
      if (action === 'edit') this.requirePostingAccess(thread[2], member);
      const message = await findMessage(db, id(messageId), thread);
      const snapshot = async (changed: boolean) => ({ thread, changed, message: (await withReactions(db, [message], thread))[0] });
      if ((action === 'edit' && message.celebration) || (message.senderId !== member.id && (action === 'edit' || !member.is_admin))) {
        throw new ForbiddenException('You do not have permission to change this message.');
      }
      if (message.deletedAt !== null) {
        if (action === 'edit') throw new ConflictException('This message has been deleted.');
        return snapshot(false);
      }

      const time = Math.max(Date.now(), (message.editedAt ?? message.createdAt) + 1);
      const originalBodyHash = bodyHash(message.body);
      if (action === 'edit') {
        const [poll] = await db.query('SELECT message_id FROM chat_polls WHERE message_id = ?', [message.id]);
        if (poll) throw new ConflictException('This poll cannot be edited.');
        if (thread[0] !== null) await requireOpenPair(db, thread[0], thread[1], 'Private messaging is blocked.');
        const input = object(raw);
        if (Object.keys(input).some(field => field !== 'body')) throw new BadRequestException('Unknown message field.');
        const hasAttachment = message.photoUrl || message.shared_meetup_id !== null ||
          message.shared_spontaneous_id !== null || message.shared_meetup_photo_id !== null;
        const body = messageBody(input.body, hasAttachment ? 0 : 1);
        if (body === message.body) return snapshot(false);
        const mentions = thread[0] === null ? await resolveMentions(db, body, Boolean(member.is_admin)) : [];
        const mentions_json = serializeMentions(body, mentions);
        await db.query(`UPDATE chat_messages SET body = ?, edited_at = ?, mentions_json = ?,
          original_body_hash = COALESCE(original_body_hash, ?) WHERE id = ?`, [body, time, mentions_json, originalBodyHash, message.id]);
        Object.assign(message, { body, editedAt: time, mentions_json });
        return snapshot(true);
      }

      const reason = thread[0] === null && message.senderId !== member.id ? removalReason(raw) : undefined;
      await db.query('DELETE FROM chat_photos WHERE message_id = ?', [message.id]);
      await db.query(`UPDATE chat_messages SET body = '', mentions_json = '[]', deleted_at = ?, deleted_by_name = ?,
        original_body_hash = COALESCE(original_body_hash, ?) WHERE id = ?`, [time, member.display_name, originalBodyHash, message.id]);
      const removed = await db.query<{ member_id: number }[]>(
        'DELETE FROM chat_reactions WHERE message_id = ? RETURNING member_id', [message.id]);
      message.reactionRevision += removed.length;
      if (reason) {
        await recordActivity(db, {
          type: thread[2] ? 'announcement_removed' : 'message_removed',
          accountId: message.senderId, actorId: member.id, reason,
        });
      }
      Object.assign(message, { body: '', deletedAt: time, deletedByName: member.display_name, mentions_json: '[]', photoUrl: null });
      return snapshot(true);
    }, { transaction: true });
    if (changed) await this.notices.publishUpdate(thread, message);
    return message;
  }
}
