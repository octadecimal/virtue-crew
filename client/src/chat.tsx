import type { MeetupPhotoAttachment } from '../../server/src/meetup-limits';
import type { DailyRoundup } from '../../server/src/chat-roundup';
import { useDialogViewport } from './dialog-viewport';
import { useHookstate, type State } from '@hookstate/core';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, FormEvent, KeyboardEvent, MouseEvent, PointerEvent, ReactNode, Ref, RefObject, SetStateAction, UIEvent, WheelEvent } from 'react';
import { Link, Navigate, Outlet, useLocation, useMatch, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, CalendarCheck, CalendarDays, ChartNoAxesColumn, Check, Ellipsis, ImagePlus, Link2, Pencil, Plus, Reply, Flag, Lightbulb, SmilePlus, Trash2, X } from 'lucide-react';
import { io, type Socket } from 'socket.io-client';
import { newClientId, requestError, requireJson, sessionChangeKey, useAction, useResource, type ActionStatus, type ApiRequest, type RequestOptions } from './api';
import { isAndroid, nativeResume, urls } from './native';
import { chatMessageId } from './native-urls';
import type { AppContext, BlockState, CrewMember, Member, SetMember } from './app-types';
import { avatarTint } from './avatar-tint';
import { BioReminder } from './bio-reminder';
import { dailyTip } from './daily-tips';
import { TipContent } from './daily-tip-content';
import { SobrietyReminder } from './sobriety-reminder';
import { ChatConversations, ChatHeader, unreadLabel, type ChatOverview, type ChatPeer, type ChatSummary } from './chat-conversations';
import { ChatDetails, useDetailsPanel } from './chat-details';
import { ChatMessageBody, type ChatProfileTrigger } from './chat-message-body';
import { ChatRoundup } from './chat-roundup';
import { listenForChatSoundGestures } from './chat-sounds';
import { CrewProfileDialog } from './crew-profile';
import { endsGroup, joinsPreviousGroup } from './chat-grouping';
import { useCrewRefresh } from './home-meetups';
import { useMinWidth, wideWindow } from './media-query';
import { canReplyToMeetup, meetupHistoryStatus } from './meetup-status.ts';
import { RsvpControls, RsvpTotals, seriesPath, useMeetupEvents, useMeetupNow, type MeetupResource, type MeetupSummary } from './meetups';
import { ModerationReason, reportEvidence } from './moderation';
import { pushUnavailable } from './notifications';
import { useReminderDismissal } from './reminders';
import { InstallReminder, useInstallReminder } from './install-reminder';
import { PhotoViewer, prepareSharedPhoto } from './shared-photo';
import { photoTypes } from './profile-photo';
import type { ChatAttachment } from './share-to-chat';
import { InvitationTime, quickInviteEndpoint, quickInvitePath, useActiveQuickInvites, useQuickInviteCards, type Invitation } from './spontaneous';
import { clockTime, dateRange, localTimestamp, meetupDateTime, shortDate, zonedInput } from './time.ts';
import { Avatar, Button, ConfirmAction, Feedback, Loading, openDialogs, RequestError, Spinner, useSaveToast } from './ui';

const pageSize = 50;
const maxMessageLength = 2000;
const actionsHintKey = 'virtue-crew:chat-actions-hint';
const linkedMessageUnavailable = 'Linked message is unavailable.';
const reactionOptions = [
  ['👍', 'Thumbs up'], ['❤️', 'Heart'], ['😂', 'Laugh'], ['🎉', 'Celebrate'], ['😮', 'Surprised'], ['🙏', 'Folded hands'],
] as const;
type Emoji = typeof reactionOptions[number][0];
type Reaction = { emoji: Emoji; members: { memberId: number; displayName: string }[] };
type Poll = {
  options: { id: number; label: string; count?: number }[];
  selectedOptionId: number | null;
  closedAt: number | null;
  revision: number;
  showResultsWhileOpen: boolean;
  totalVotes: number;
};

type Mention = { start: number; end: number; memberId: number | null };
type ReplyQuote = { id: number; deleted: true } | {
  id: number; deleted: false; displayName: string; excerpt: string; editedAt: number | null; photoUrl?: string;
};
type Message = {
  id: number;
  senderId: number;
  photoUrl?: string;
  meetupId?: number;
  quickInviteId?: number;
  meetupPhoto?: MeetupPhotoAttachment;
  displayName: string;
  body: string;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
  deletedByName: string | null;
  mentions?: Mention[];
  reactionRevision?: number;
  reactions?: Reaction[];
  poll?: Poll;
  replyTo?: ReplyQuote;
  startsGroup?: true;
  kind?: 'sobriety-celebration' | 'system';
};
type SystemNotice = Pick<Message, 'id' | 'displayName' | 'createdAt'> & {
  editedAt?: never;
  deletedAt?: never;
  reactionRevision?: never;
};
type JoinNotice = SystemNotice & { kind: 'member-joined' };
type AttendanceNotice = SystemNotice & {
  kind: 'meetup-attendance'; memberId?: number; meetupId: number; meetupTitle: string;
};
type DailyTipNotice = { kind: 'daily-tip'; id: number; createdAt: number; tipDate: string };
type ChatRow = Message | JoinNotice | AttendanceNotice | DailyTipNotice | DailyRoundup;
const crewHistoryHeaders = {
  'X-Chat-Attendance': '1', 'X-Chat-Daily-Tips': '1', 'X-Chat-Daily-Roundups': '1',
  'X-Chat-Afternoon-Roundups': '1', 'X-Chat-Roundup-Proposals': '1',
};
function isChatMessage(row: ChatRow): row is Message {
  return row.kind !== 'member-joined' && row.kind !== 'meetup-attendance' && row.kind !== 'daily-tip' && row.kind !== 'daily-roundup';
}
type ReadState = { firstUnreadId: number | null; hasOlder: boolean };
type ChatScope = { memberIds: [number, number] | null; announcement?: true };
type ChatUpdate = ChatScope & { message: Message };
type PollUpdate = ChatScope & { messageId: number };
type ChatServerEvents = {
  'chat:changed': (change?: 'block' | 'mute' | 'announcements', channel?: 'announcements') => void;
  'chat:read': () => void;
  'chat:role': () => void;
  'chat:incoming': (soundId: string, createdAt: number, nativePush: boolean) => void;
  'chat:updated': (detail: ChatUpdate) => void;
  'chat:poll-changed': (detail: PollUpdate) => void;
  'chat:history-revision': (revision: string, serverTime?: number) => void;
  'chat:attendance-changed': () => void;
  'chat:quick-invites-changed': () => void;
  'chat:activity-ideas-changed': () => void;
};
type ChatClientEvents = { 'chat:focused-dm': (peerId: number | null) => void };
type ConversationSettings = BlockState & { muted: boolean };
type ChatDrafts = Map<string, { text: string }>;
type ChatSendAttempt = { body: string; photoKey?: symbol; replyToId?: number; clientId: string };
type ChatContext = {
  api: ApiRequest;
  photos: Map<number, string | null>;
  crewMembers: CrewMember[] | null;
  refreshCrew: () => void;
  historyRevision: string | null;
  updates: EventTarget;
  verified: boolean;
  settings: ReturnType<typeof useResource<ConversationSettings>>;
  viewerId: number;
  isAdmin: boolean;
  isOperator: boolean;
  setMember: SetMember;
  showSaveSuccess: AppContext['showSaveSuccess'];
  dismissActionsHint: () => void;
  announcement: boolean;
  summary?: Partial<ChatSummary>;
  peerName?: string;
  openProfile: (member: Author) => void;
  closeAttendanceProfile: () => void;
  draftSession: Pick<ReturnType<typeof useChatConnection>, 'drafts' | 'setDrafts' | 'sendLifetime' | 'sendAttempts' | 'pendingSends' | 'setPendingSends'>;
};
type Edit = { id: number; text: string };
type Author = ChatProfileTrigger & { fromAttendance?: true; messageId?: string };
type Mutate = (id: number, method: 'PATCH' | 'DELETE', body?: { body?: string; reason?: string }) => Promise<void>;
type ReactToMessage = (id: number, emoji: Emoji, selected: boolean) => Promise<void>;
type ChangePoll = (id: number, optionId?: number | null) => Promise<void>;
type CreatePoll = (draft: { body: string; pollOptions: string[]; showResultsWhileOpen: boolean; clientId: string }) => Promise<void>;
type ShareAttachment = (draft: ChatAttachment & { body: string; clientId: string }) => Promise<void>;

class ChatMessageEvent extends CustomEvent<ChatUpdate> {
  constructor(detail: ChatUpdate) { super('message', { detail }); }
}

class ChatPollEvent extends CustomEvent<PollUpdate> {
  constructor(detail: PollUpdate) { super('poll', { detail }); }
}

export function useChatConnection({ api, crew, member, setMember }: Pick<AppContext, 'api' | 'crew' | 'member' | 'setMember'>, enabled: boolean) {
  const { id: memberId, username } = member;
  const directMemberId = useMatch('/chat/dm/:memberId')?.params.memberId;
  const peerId = directMemberId !== String(memberId) ? directMemberId : undefined;
  const { refresh: refreshCrew } = crew;
  const [updates] = useState(() => new EventTarget());
  const [drafts, setDrafts] = useState<ChatDrafts>(() => new Map());
  const [pendingSends, setPendingSends] = useState<ReadonlySet<string>>(() => new Set());
  const [sendAttempts] = useState(() => new Map<string, ChatSendAttempt>());
  const sendLifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const lifetime = new AbortController();
    sendLifetime.current = lifetime;
    return () => {
      lifetime.abort();
      sendAttempts.clear();
    };
  }, [sendAttempts]);
  const [connected, setConnected] = useState(false);
  const [verified, setVerified] = useState(false);
  // Who is free, and their numbers, can change while the connection is down. A list from before the last session check
  // does not count. That check asks for a new one, so the list counts once nothing newer is on its way.
  const [crewCurrent, setCrewCurrent] = useState(false);
  if (verified && !crewCurrent && !crew.refreshing && !crew.error) setCrewCurrent(true);
  const [historyRevision, setHistoryRevision] = useState<string | null>(null);
  const recheck = useRef<(() => Promise<void>) | null>(null);
  const focusedPeer = useRef(peerId);
  const profile = useRef(member);
  useLayoutEffect(() => { profile.current = member; }, [member]);
  const updateFocus = useRef<(() => void) | null>(null);
  const chatApi = useCallback(async <T,>(path: string, options?: RequestOptions) => {
    try {
      return await api<T>(path, { ...options, headers: { ...options?.headers, 'X-Chat-Member-Id': String(memberId) } });
    } catch (error) {
      if (!options?.signal?.aborted && requestError(error).code === 'CHAT_ACCOUNT_CHANGED') recheck.current?.();
      throw error;
    }
  }, [api, memberId]);
  const { data: overview, error, refresh } = useResource<ChatOverview>(
    enabled && verified ? '/chat/conversations' : null, chatApi,
  );

  useLayoutEffect(() => {
    focusedPeer.current = peerId;
    updateFocus.current?.();
  }, [peerId]);

  useEffect(() => {
    if (!enabled) return;
    const sound = listenForChatSoundGestures();
    let serverClockOffset: number | undefined;
    const socket: Socket<ChatServerEvents, ChatClientEvents> = io(urls.apiOrigin, {
      path: '/api/chat/socket.io', autoConnect: false, auth: { memberId }, withCredentials: isAndroid,
    });
    let check: AbortController | undefined;
    let profileCheck: AbortController | undefined;
    let identityVerified = false;
    const reportFocus = () => {
      if (!socket.connected) return;
      const active = identityVerified && document.visibilityState === 'visible' && document.hasFocus();
      socket.emit('chat:focused-dm', (active && Number(focusedPeer.current)) || null);
    };
    updateFocus.current = reportFocus;
    const setIdentityVerified = (value: boolean) => {
      identityVerified = value;
      setVerified(value);
      if (!value) setCrewCurrent(false);
      reportFocus();
    };
    const notify: ChatServerEvents['chat:changed'] = (change, channel) => {
      if (!identityVerified) return;
      if (!change || change === 'announcements') {
        updates.dispatchEvent(new Event(change ?? 'change'));
        return;
      }
      updates.dispatchEvent(new Event(channel === 'announcements' ? 'announcement-settings' : 'boundaries'));
      if (change === 'mute') return;
      refreshCrew();
      profileCheck?.abort();
      const { signal } = profileCheck = new AbortController();
      const previous = profile.current;
      void api<Member>('/me', { signal }).then(current => {
        if (!signal.aborted && current?.id === previous.id && profile.current === previous &&
          (current.phoneMemberIds.length !== previous.phoneMemberIds.length ||
          current.emailMemberIds.length !== previous.emailMemberIds.length)) setMember(current);
      }).catch(() => {});
    };
    const updateMessage = (detail: ChatUpdate) => {
      if (identityVerified) {
        updates.dispatchEvent(new ChatMessageEvent(detail));
        refresh();
      }
    };
    const updateRead = () => { if (identityVerified) refresh(); };
    const reviseHistory: ChatServerEvents['chat:history-revision'] = (revision, serverTime) => {
      if (serverTime !== undefined) serverClockOffset = serverTime - performance.now();
      setHistoryRevision(revision);
      refresh();
      refreshCrew();
    };
    const suspend = () => {
      check?.abort();
      profileCheck?.abort();
      check = undefined;
      setIdentityVerified(false);
      setConnected(false);
    };
    async function verify(reconnect = false) {
      if (check || !navigator.onLine) return;
      setIdentityVerified(false);
      const verification = check = new AbortController();
      const { signal } = verification;
      try {
        const current = requireJson(await api<Member>('/me', { signal }));
        if (signal.aborted) return;
        if (current.id !== memberId || current.username !== username) {
          setMember(current);
          return;
        }
        if (current.isAdmin !== profile.current.isAdmin || current.isOperator !== profile.current.isOperator) setMember(current);
        // Together, so that `crewCurrent` never sees the new check with the old list.
        setIdentityVerified(true);
        refreshCrew();
        setConnected(socket.connected);
        if (reconnect && !socket.active) socket.connect();
        updates.dispatchEvent(new Event('reconnect'));
        refresh();
      } catch {
        // The authenticated API handles an expired session.
      } finally {
        if (check === verification) check = undefined;
      }
    }
    recheck.current = verify;
    const disconnect = (reason: Socket.DisconnectReason) => {
      suspend();
      if (reason === 'io server disconnect') verify(true);
    };
    const connectError = () => {
      setConnected(false);
      verify();
    };
    const connect = () => verify();
    const online = () => verify(true);
    const sessionChanged = (event: StorageEvent) => {
      if (event.key !== sessionChangeKey) return;
      suspend();
      window.location.reload();
    };
    socket.on('connect', connect);
    socket.on('disconnect', disconnect);
    socket.on('connect_error', connectError);
    socket.on('chat:changed', notify);
    socket.on('chat:read', updateRead);
    socket.on('chat:role', () => {
      check?.abort();
      check = undefined;
      void verify();
    });
    socket.on('chat:updated', updateMessage);
    socket.on('chat:incoming', (soundId, createdAt, nativePush) => {
      if (!identityVerified || serverClockOffset === undefined || (isAndroid && nativePush)) return;
      const offset = serverClockOffset;
      sound.play(memberId, soundId, () => identityVerified && socket.connected &&
        (!isAndroid || (document.visibilityState === 'visible' && document.hasFocus())) &&
        performance.now() + offset - createdAt < 2000);
    });
    socket.on('chat:poll-changed', detail => {
      if (identityVerified) updates.dispatchEvent(new ChatPollEvent(detail));
    });
    socket.on('chat:history-revision', reviseHistory);
    socket.on('chat:attendance-changed', () => updates.dispatchEvent(new Event('attendance')));
    socket.on('chat:activity-ideas-changed', () => updates.dispatchEvent(new Event('activity-ideas')));
    socket.on('chat:quick-invites-changed', () => {
      if (identityVerified) updates.dispatchEvent(new Event('quick-invites'));
    });
    window.addEventListener('offline', suspend);
    window.addEventListener('online', online);
    if (isAndroid) window.addEventListener(nativeResume, online);
    window.addEventListener('storage', sessionChanged);
    window.addEventListener('focus', reportFocus);
    window.addEventListener('blur', reportFocus);
    document.addEventListener('visibilitychange', reportFocus);
    updates.addEventListener('change', refresh);
    updates.addEventListener('announcements', refresh);
    updates.addEventListener('read', refresh);
    socket.connect();
    verify();
    return () => {
      sound.close();
      recheck.current = null;
      updateFocus.current = null;
      check?.abort();
      profileCheck?.abort();
      socket.removeAllListeners();
      socket.disconnect();
      updates.removeEventListener('change', refresh);
      updates.removeEventListener('announcements', refresh);
      updates.removeEventListener('read', refresh);
      window.removeEventListener('offline', suspend);
      window.removeEventListener('online', online);
      if (isAndroid) window.removeEventListener(nativeResume, online);
      window.removeEventListener('storage', sessionChanged);
      window.removeEventListener('focus', reportFocus);
      window.removeEventListener('blur', reportFocus);
      document.removeEventListener('visibilitychange', reportFocus);
    };
  }, [api, enabled, memberId, username, refresh, refreshCrew, setMember, updates]);

  const unreadCount = overview
    ? overview.direct.reduce((total, thread) => total + (thread.unreadCount ?? 0),
      overview.crew.unreadCount + overview.announcements.unreadCount)
    : null;
  return { chatApi, connected, verified, crewCurrent, historyRevision, updates, overview, error, refresh, unreadCount,
    drafts, setDrafts, sendLifetime, sendAttempts, pendingSends, setPendingSends };
}

export function Chat() {
  const { chat, crew, member, setMember, focusContent, showSaveSuccess } = useOutletContext<AppContext>();
  const { chatApi, connected, verified, crewCurrent, historyRevision, updates, overview, error, refresh, drafts, setDrafts, sendAttempts } = chat;
  const navigate = useNavigate();
  const { id: memberId, isAdmin, isOperator } = member;
  const peerId = useMatch('/chat/dm/:memberId')?.params.memberId;
  const { search } = useLocation();
  const messageId = chatMessageId(search);
  // A copied DM link names the peer from the copier's perspective.
  const resolveDirectLink = peerId === String(memberId) && messageId !== null;
  const directLink = useResource<{ peerId: number }>(verified && resolveDirectLink && messageId !== undefined
    ? `/chat/dm/message-links/${messageId}` : null, chatApi);
  const announcement = Boolean(useMatch('/chat/announcements'));
  const { data: crewMembers, error: crewError, refresh: refreshCrew } = crew;
  const photos = useMemo(() => new Map(crewMembers?.map(({ id, photoUrl }) => [id, photoUrl])), [crewMembers]);

  const wide = useMinWidth(wideWindow);
  useCrewRefresh(refreshCrew);

  const [searchMembers, setSearchMembers] = useState(false);
  const [closingChat, setClosingChat] = useState<ChatProfileTrigger | null>(null);
  function openCloseChat(target: ChatProfileTrigger) {
    if (verified) setClosingChat(target);
  }
  const [showActionsHint, setShowActionsHint] = useState(() => {
    try {
      return !localStorage.getItem(actionsHintKey);
    } catch {
      return true;
    }
  });
  const settingsPath = peerId ? `/chat/dm/${encodeURIComponent(peerId)}/mute` : announcement ? '/chat/announcements/mute' : '/chat/crew/mute';
  const settingsEvent = announcement ? 'announcement-settings' : 'boundaries';
  const settings = useResource<ConversationSettings>(verified && !resolveDirectLink ? settingsPath : null, chatApi);
  const { refresh: refreshSettings } = settings;

  useEffect(() => {
    updates.addEventListener(settingsEvent, refreshSettings);
    updates.addEventListener('reconnect', refreshSettings);
    return () => {
      updates.removeEventListener(settingsEvent, refreshSettings);
      updates.removeEventListener('reconnect', refreshSettings);
    };
  }, [updates, refreshSettings, settingsEvent]);

  function dismissActionsHint() {
    setShowActionsHint(false);
    try {
      localStorage.setItem(actionsHintKey, 'seen');
    } catch {
      // Keep the hint dismissed for this chat visit.
    }
  }
  const existingThread = overview?.direct.find(thread => String(thread.memberId) === peerId);
  const peer = verified && peerId !== String(memberId) ? crewMembers?.find(person => String(person.id) === peerId) : undefined;
  const current = peerId ?? (announcement ? 'announcements' : 'crew');
  const draftThreads = verified ? (crewMembers ?? []).filter(person => !overview?.direct.some(thread => thread.memberId === person.id) &&
    (person.id === peer?.id || (!person.blocked && drafts.has(`dm/${person.id}`)))) : [];
  const peerName = existingThread?.displayName ?? peer?.displayName;
  // A name can be in either list, so it is unknown until both have answered.
  const peerLoading = !verified || (!overview && !error) || (!crewMembers && !crewError);
  const name = announcement ? 'Announcements' : !peerId ? 'Crew Chat' : peerName ?? (peerLoading ? undefined : 'Direct message');
  const title = verified ? name ?? 'Direct message' : 'Chat';
  // Never show someone as free to call from a list that could be out of date.
  const currentCrew = crewCurrent && !crewError ? crewMembers : null;
  const free = useMemo(() => new Set(currentCrew?.flatMap(person =>
    person.availableToChat && !person.blocked && person.id !== memberId ? person.id : [])), [currentCrew, memberId]);
  const peerFree = Boolean(peer && free.has(peer.id) && !settings.data?.blocked);
  const shownPeer: ChatPeer | undefined = peerId === undefined ? undefined : {
    id: Number(peerId), displayName: peerName, photoUrl: photos.get(Number(peerId)), free: peerFree,
    phone: peerFree ? peer?.phone : undefined,
  };

  useEffect(() => {
    document.title = `${title} · Virtue Crew`;
  }, [title]);

  useEffect(() => {
    if (verified && peerId && !existingThread && !peer && !resolveDirectLink) refreshCrew();
  }, [verified, peerId, existingThread, peer, refreshCrew, resolveDirectLink]);

  // One profile dialog for the page. It steps aside while chat checks the session, and then loads the profile again.
  const page = useRef<HTMLDivElement>(null);
  const details = useDetailsPanel(page);
  const [author, setAuthor] = useState<Author | null>(null);
  const profileToast = useSaveToast();
  const { setNotice: setProfileNotice } = profileToast;
  const openProfile = useCallback((member: Author) => {
    setProfileNotice(null);
    setAuthor({ ...member, messageId: member.trigger.closest<HTMLElement>('[data-message-id]')?.dataset.messageId });
  }, [setProfileNotice]);
  const leaveProfile = useCallback((member: Author) => {
    const target = profileControl(page.current, member) ?? page.current?.querySelector<HTMLElement>('.chat-history');
    if (target) target.focus({ preventScroll: true });
    else focusContent();
  }, [focusContent]);
  const closeAttendanceProfile = useCallback(() => setAuthor(previous => previous?.fromAttendance ? null : previous), []);
  useLayoutEffect(() => {
    setAuthor(null);
    setClosingChat(null);
  }, [current, memberId]);
  // An attendance change can close the dialog without a press.
  const opened = useRef<{ author: Author; current: string } | null>(null);
  useLayoutEffect(() => {
    const previous = opened.current;
    opened.current = author && { author, current };
    if (!author && previous?.current === current && document.activeElement === document.body) leaveProfile(previous.author);
  }, [author, current, leaveProfile]);

  return (
    <div className={`chat-layout${details ? ' chat-layout-details' : ''}`} ref={page}>
      <div className="chat-sidebar">
        <ChatConversations wide={wide} verified={verified} overview={overview} drafts={draftThreads} current={current}
          photos={photos} free={free} onCloseChat={openCloseChat} onNewMessage={() => {
            refreshCrew();
            setSearchMembers(true);
          }} />
        {verified && searchMembers && <ChatMemberSearch members={crewMembers} viewerId={memberId} error={crewError}
          refresh={refreshCrew} onClose={() => setSearchMembers(false)} />}
        {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      </div>
      <div className="chat-main">
        {(wide || Boolean(peerId)) && <ChatHeader title={name} announcement={announcement} members={crewMembers?.length} free={free.size}
          onViewProfile={openProfile} onCloseChat={openCloseChat} peer={shownPeer} />}
        {!announcement && <ChatReminder api={chatApi} member={member} onDismiss={focusContent} showActionsHint={showActionsHint}
          dismissActionsHint={dismissActionsHint} />}
        <div className="relative chat-surface">
        {!connected && <span className="pointer-events-none absolute right-3 top-3 z-10" role="status">
          <Spinner /><span className="sr-only">Reconnecting to chat…</span>
        </span>}
        {verified && resolveDirectLink ? directLink.data ?
          <Navigate replace to={`/chat/dm/${directLink.data.peerId}?message=${messageId}`} /> :
          directLink.error || messageId === undefined ? <RequestError
            onRetry={directLink.error && directLink.errorStatus !== 404 ? directLink.refresh : undefined}
            pending={directLink.refreshing && Boolean(directLink.error)}>{linkedMessageUnavailable}</RequestError> :
            <p className="flex items-center gap-2 text-sm text-muted" role="status"><Spinner />Finding linked message…</p> :
        <Outlet context={{ api: chatApi, photos, crewMembers, refreshCrew, historyRevision, updates, verified, settings, viewerId: memberId,
          isAdmin, isOperator, setMember, showSaveSuccess, dismissActionsHint, announcement, draftSession: chat,
          summary: announcement ? overview?.announcements : peerId ? existingThread : overview?.crew,
          peerName, openProfile, closeAttendanceProfile } satisfies ChatContext} />}
        </div>
      </div>
      {details && <ChatDetails verified={verified} peer={shownPeer} crew={crewMembers} currentCrew={currentCrew} api={chatApi}
        onViewProfile={openProfile} />}
      {verified && closingChat && <CloseChatDialog name={closingChat.displayName} hasDraft={Boolean(drafts.get(`dm/${closingChat.id}`)?.text)}
        save={() => chatApi(`/chat/dm/${closingChat.id}/close`, { method: 'PUT' })}
        onCancel={() => {
          setClosingChat(null);
          if (closingChat.trigger.isConnected) closingChat.trigger.focus({ preventScroll: true });
          else focusContent();
        }}
        onSaved={() => {
          const conversation = `dm/${closingChat.id}`;
          setDrafts(current => {
            if (!current.has(conversation)) return current;
            const next = new Map(current);
            next.delete(conversation);
            return next;
          });
          sendAttempts.delete(conversation);
          refresh();
          showSaveSuccess(`Chat with ${closingChat.displayName} closed.`);
          setClosingChat(null);
          if (peerId === String(closingChat.id)) void navigate('/chat');
          focusContent();
        }} />}
      {verified && author && <CrewProfileDialog author={author} api={chatApi} viewerId={memberId} peerId={peerId} setMember={setMember} updates={updates}
        saveToast={profileToast}
        onClose={() => {
          setAuthor(null);
          leaveProfile(author);
        }} />}
    </div>
  );
}

/** What opened a profile. A session check draws the messages again, and a photo moves to the next message in its group. */
function profileControl(page: HTMLElement | null, { trigger, messageId }: Author) {
  if (trigger.isConnected) return trigger;
  if (trigger.matches('.chat-details-profile')) return page?.querySelector<HTMLElement>('.chat-details-profile');
  const label = (button: HTMLButtonElement) => button.getAttribute('aria-label') ?? button.textContent;
  let row = messageId === undefined ? null : page?.querySelector(`[data-message-id="${messageId}"]`);
  while (row) {
    const match = Array.from(row.querySelectorAll('button')).find(button => label(button) === label(trigger));
    if (match) return match;
    row = trigger.matches('.chat-message-photo') ? row.nextElementSibling : null;
  }
  return null;
}

function ChatChoiceDialog({ title, onClose, busy, className, headerClose, children }: {
  title: string; onClose: () => void; busy?: boolean; className?: string; headerClose?: boolean; children: (close: () => void) => ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const heading = useId();
  const close = () => dialog.current?.close();
  const viewportRef = useDialogViewport();
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  const titleHeading = <h2 id={heading}>{title}</h2>;
  return (
    <dialog ref={element => { dialog.current = element; viewportRef(element); }} className={className ? `dialog form-dialog ${className}` : 'dialog form-dialog'} aria-labelledby={heading} onClose={onClose}
      onCancel={event => { if (busy) event.preventDefault(); }}>
      {headerClose ? (
        <div className="flex items-center justify-between gap-2">
          {titleHeading}
          <Button variant="danger" className="size-[44px] shrink-0 p-0" aria-label="Close" onClick={close}>
            <X size={20} aria-hidden="true" />
          </Button>
        </div>
      ) : titleHeading}
      {children(close)}
    </dialog>
  );
}

function CloseChatDialog({ name, hasDraft, save, onCancel, onSaved }: {
  name: string; hasDraft: boolean; save: () => Promise<unknown>; onCancel: () => void; onSaved: () => void;
}) {
  const action = useAction();
  const saved = useRef(false);
  return <ChatChoiceDialog title={`Close chat with ${name}?`} busy={action.pending}
    onClose={() => { if (!saved.current) onCancel(); }}>{close => (
    <form onSubmit={event => {
      event.preventDefault();
      void action.run(async () => {
        await save();
        saved.current = true;
        close();
        onSaved();
      });
    }}>
      <p className="subtitle">This hides the conversation from your Direct Messages list without deleting any messages.
        You can still open it again to see the history, and a new message from either of you returns it to the list.</p>
      {hasDraft && <p className="subtitle">Your unsent draft will be cleared.</p>}
      {action.error && <Feedback action={action} />}
      <div className="dialog-actions">
        <Button autoFocus variant="quiet" disabled={action.pending} onClick={close}>Cancel</Button>
        <Button type="submit" variant="danger" disabled={action.pending} pending={action.pending}>Close Chat</Button>
      </div>
    </form>
  )}</ChatChoiceDialog>;
}

function ChatMemberSearch({ members, viewerId, error, refresh, onClose }: {
  members: CrewMember[] | null; viewerId: number; error: string; refresh: () => void; onClose: () => void;
}) {
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  useLayoutEffect(() => { search.current?.focus(); }, []);
  const needle = query.trim().toLocaleLowerCase();
  const matches = members?.filter(member => member.id !== viewerId &&
    (member.displayName.toLocaleLowerCase().includes(needle) || member.mentionHandle?.includes(needle.replace(/^@/, ''))));
  return (
    <ChatChoiceDialog title="New Message" onClose={onClose} className="chat-member-search" headerClose>{close => <>
      <label className="field">Search Members<input ref={search} className="control" type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      {error ? <RequestError onRetry={refresh}>{error}</RequestError>
        : !matches ? <Loading /> : matches.length === 0 ? <p className="empty-state" role="status">
          {needle ? 'No members found. Try a different name or handle.' : 'No other members are available to message yet.'}
        </p> : (
        <ul className="chat-choices">{matches.map(member => <li key={member.id}>
          <Link className="button quiet" to={`/chat/dm/${member.id}`} onClick={close}>
            <Avatar displayName={member.displayName} photoUrl={member.photoUrl} lazy />{member.displayName}
          </Link>
        </li>)}</ul>
      )}
    </>}</ChatChoiceDialog>
  );
}

function ChatPollForm({ createPoll, onClose }: { createPoll: CreatePoll; onClose: () => void }) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState([{ id: 1, label: 'Yes' }, { id: 2, label: 'No' }]);
  const [showResultsWhileOpen, setShowResultsWhileOpen] = useState(false);
  const nextId = useRef(3);
  const optionField = useId();
  const visibilityHint = useId();
  const attempt = useRef<{ content: string; clientId: string } | null>(null);
  const action = useAction();
  const labels = options.map(option => option.label.trim());
  const filled = labels.filter(Boolean);
  const duplicate = new Set(filled.map(label => label.toLowerCase())).size !== filled.length;
  const valid = question.trim() && filled.length === options.length && !duplicate;

  return <ChatChoiceDialog title="Create Poll" onClose={onClose} busy={action.pending}>{close => (
    <form className="chat-poll-form" onSubmit={event => {
      event.preventDefault();
      if (!valid) return;
      void action.run(async () => {
        const body = question.trim();
        const content = JSON.stringify([body, labels, showResultsWhileOpen]);
        if (attempt.current?.content !== content) attempt.current = { content, clientId: newClientId() };
        await createPoll({ body, pollOptions: labels, showResultsWhileOpen, clientId: attempt.current.clientId });
        close();
      });
    }}>
      <label className="field">Question
        <textarea className="control" rows={3} maxLength={maxMessageLength} required autoFocus
          value={question} readOnly={action.pending} onChange={event => setQuestion(event.target.value)} />
      </label>
      <fieldset disabled={action.pending}>
        {options.map(({ id, label }, index) => (
          <div className="chat-poll-form-option" key={id}>
            <label className="field">Option {index + 1}
              <input id={`${optionField}-${id}`} className="control" maxLength={120} required autoFocus={id > 2} value={label}
                onChange={event => setOptions(options.map(option => option.id === id ? { id, label: event.target.value } : option))} />
            </label>
            {options.length > 2 && <Button variant="icon" aria-label={`Remove option ${index + 1}`} onClick={() => {
              const neighbor = options[index + 1] ?? options[index - 1];
              document.getElementById(`${optionField}-${neighbor.id}`)?.focus();
              setOptions(options.filter(option => option.id !== id));
            }}><X aria-hidden="true" /></Button>}
          </div>
        ))}
        <Button variant="quiet" disabled={options.length === 6} onClick={() => setOptions([...options, { id: nextId.current++, label: '' }])}>
          <Plus aria-hidden="true" />Add Option
        </Button>
      </fieldset>
      <label className="mt-3 inline-flex min-h-10 cursor-pointer items-center gap-2 text-sm font-semibold">
        <input type="checkbox" checked={showResultsWhileOpen} disabled={action.pending} aria-describedby={visibilityHint}
          onChange={event => setShowResultsWhileOpen(event.target.checked)} />
        Show results while voting is open
      </label>
      <p className="hint" id={visibilityHint}>When unchecked, results appear when the poll closes.</p>
      <p className="hint">Individual votes aren’t shown to other members.</p>
      {duplicate && <p className="text-error" role="status">Poll options must be distinct.</p>}
      {action.error && <Feedback action={action} />}
      <div className="dialog-actions">
        <Button variant="quiet" disabled={action.pending} onClick={close}>Cancel</Button>
        <Button type="submit" disabled={!valid || action.pending} pending={action.pending}>Create Poll</Button>
      </div>
    </form>
  )}</ChatChoiceDialog>;
}

function ChatMeetupPicker({ api, share, onClose }: { api: ApiRequest; share: ShareAttachment; onClose: () => void }) {
  const chat = useOutletContext<ChatContext>();
  const { data, error, refresh, refreshing } = useResource<MeetupSummary[]>('/meetups', api);
  const invitations = useActiveQuickInvites(api, chat);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  const [note, setNote] = useState('');
  const attempts = useRef(new Map<string, string>());
  const action = useAction();
  const now = Date.now();
  const upcoming = error ? [] : data?.filter(meetup => !meetupHistoryStatus(meetup, now)) ?? [];
  const needle = query.trim().toLocaleLowerCase();
  const matches = (...fields: (string | null)[]) => fields.some(field => field?.toLocaleLowerCase().includes(needle));
  const inviteMatches = invitations.active.filter(invite => matches(invite.title, invite.location, invite.locationAddress));
  const meetupMatches = upcoming.filter(meetup => matches(meetup.title, meetup.meetingSpot, meetup.meetingAddress));
  const invite = inviteMatches.find(invite => `invite-${invite.id}` === selected);
  const meetup = meetupMatches.find(meetup => `meetup-${meetup.id}` === selected);
  const attachment = invite ? { quickInviteId: invite.id } : meetup ? { meetupId: meetup.id } : undefined;
  const selectionRefreshing = invite ? invitations.refreshing : Boolean(meetup && refreshing);
  const loading = (!data && !error) || (!invitations.data && !invitations.error) || invitations.invalidated;

  return <ChatChoiceDialog title="Share a Meetup or Invite" onClose={onClose} busy={action.pending}>{close => (
    <form className="mt-4 grid gap-4" onSubmit={event => {
      event.preventDefault();
      if (!attachment || selectionRefreshing) return;
      void action.run(async () => {
        const body = note.trim();
        const content = JSON.stringify([attachment, body]);
        const clientId = attempts.current.get(content) ?? newClientId();
        attempts.current.set(content, clientId);
        await share({ ...attachment, body, clientId });
        close();
      });
    }}>
      <label className="field">Search Meetups and Invites
        <input autoFocus className="control" type="search" value={query} readOnly={action.pending} onChange={event => setQuery(event.target.value)} />
      </label>
      {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
      {invitations.error && <RequestError onRetry={invitations.refresh} pending={invitations.refreshing}>{invitations.error}</RequestError>}
      {loading && <Loading />}
      {!loading && !error && !invitations.error && !inviteMatches.length && !meetupMatches.length &&
        <p className="empty-state" role="status">{upcoming.length || invitations.active.length
          ? 'No meetups or quick invites found.' : 'No upcoming meetups or quick invites.'}</p>}
      {(inviteMatches.length > 0 || meetupMatches.length > 0) &&
        <fieldset disabled={action.pending} className="chat-choices my-0 p-1" aria-label="Available meetups and invites">
          {inviteMatches.length > 0 && <div className="space-y-2" role="group" aria-label="Quick Invites">
            <h3>Quick Invites</h3>
            {inviteMatches.map(invite => (
              <label key={invite.id} className="chat-meetup-choice">
                <input type="radio" name="meetup" disabled={invitations.refreshing} checked={selected === `invite-${invite.id}`}
                  onChange={() => setSelected(`invite-${invite.id}`)} />
                <span className="min-w-0 break-words">
                  <strong className="block text-foreground">{invite.title}</strong>
                  <span className="block"><InvitationTime startsAt={invite.startsAt} /></span>
                  {invite.meetupType === 'virtual' ? <span className="block">Virtual</span> : <>
                    {invite.location && <span className="block">{invite.location}</span>}
                    {invite.locationAddress && <span className="block [overflow-wrap:anywhere]">{invite.locationAddress}</span>}
                  </>}
                </span>
              </label>
            ))}
          </div>}
          {meetupMatches.length > 0 && <div className="space-y-2" role="group" aria-label="Planned Meetups">
            <h3>Planned Meetups</h3>
            {meetupMatches.map(meetup => (
              <label key={meetup.id} className="chat-meetup-choice">
                <input type="radio" name="meetup" disabled={refreshing} checked={selected === `meetup-${meetup.id}`}
                  onChange={() => setSelected(`meetup-${meetup.id}`)} />
                <span className="min-w-0 break-words">
                  <strong className="block text-foreground">{meetup.title}</strong>
                  <span className="block">{chatMeetupStatus(meetup, now)} · <ChatMeetupTime meetup={meetup} /></span>
                  {meetup.meetingSpot && <span className="block">{meetup.meetingSpot}</span>}
                  {meetup.meetingAddress && <span className="block [overflow-wrap:anywhere]">{meetup.meetingAddress}</span>}
                </span>
              </label>
            ))}
          </div>}
        </fieldset>}
      <label className="field">Message (optional)
        <textarea className="control" rows={2} maxLength={maxMessageLength} value={note} readOnly={action.pending}
          onChange={event => setNote(event.target.value)} />
      </label>
      {action.error && <p className="text-error" role="alert">{action.error}</p>}
      <div className="dialog-actions mt-0">
        <Button variant="quiet" disabled={action.pending} onClick={close}>Cancel</Button>
        <Button type="submit" pending={selectionRefreshing || action.pending} disabled={!attachment || selectionRefreshing || action.pending}>
          Share to Chat
        </Button>
      </div>
    </form>
  )}</ChatChoiceDialog>;
}

function chatNotificationPermission() {
  return isAndroid || pushUnavailable() ? null : Notification.permission;
}

function ChatReminder({ api, member, onDismiss, showActionsHint, dismissActionsHint }: {
  api: ApiRequest;
  member: Member;
  onDismiss: () => void;
  showActionsHint: boolean;
  dismissActionsHint: () => void;
}) {
  const [permission, setPermission] = useState(chatNotificationPermission);
  const [notificationDismissed, dismissNotification] = useReminderDismissal('chat-notifications', member, 7);
  const [bioDismissed, dismissBio] = useReminderDismissal('bio', member, 7);
  const [sobrietyDismissed, dismissSobriety] = useReminderDismissal('sobriety', member, 7);
  const [installDismissed, dismissInstall] = useReminderDismissal('install', member, 1);
  const installEligible = useInstallReminder(api, member.id);
  const eligible: ('notification' | 'bio' | 'actions' | 'install' | 'sobriety')[] = [];
  if (!notificationDismissed && (permission === 'default' || permission === 'denied')) eligible.push('notification');
  if (!bioDismissed && !member.aboutMe.trim()) eligible.push('bio');
  if (showActionsHint && window.matchMedia('(hover: none), (pointer: coarse)').matches) eligible.push('actions');
  if (installEligible && !installDismissed) eligible.push('install');
  if (!member.sobrietyDate && !sobrietyDismissed) eligible.push('sobriety');
  const selection = useRef<{ reminder: typeof eligible[number] | undefined } | null>(null);
  if (installEligible !== null && !selection.current?.reminder && eligible.length) selection.current = { reminder: eligible[Math.floor(Math.random() * eligible.length)] };
  const reminder = selection.current?.reminder;

  useEffect(() => {
    const refresh = () => setPermission(chatNotificationPermission());
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  if (!reminder || !eligible.includes(reminder)) return null;
  if (reminder === 'install') return <InstallReminder onDismiss={() => { dismissInstall(); onDismiss(); }} />;
  if (reminder === 'sobriety') return <SobrietyReminder onDismiss={() => { dismissSobriety(); onDismiss(); }} />;
  if (reminder === 'bio') {
    return <BioReminder onDismiss={() => { dismissBio(); onDismiss(); }} />;
  }
  if (reminder === 'actions') {
    return (
      <div className="chat-action-hint">
        <span>Press and hold a message for actions.</span>
        <button type="button" className="chat-action-hint-dismiss" onClick={() => { dismissActionsHint(); onDismiss(); }}>Got it</button>
      </div>
    );
  }

  return (
    <aside className="contextual-reminder chat-notification-tip" aria-label="Chat notifications">
      <p className="text-muted">
        {permission === 'denied'
          ? 'Allow notifications in your browser settings to get a heads-up when someone messages you.'
          : <>Want a heads-up when someone messages you?{' '}
              <Link to="/profile#notifications" className="text-link">Notification settings</Link></>}
      </p>
      <Button variant="quiet icon" aria-label="Dismiss notification tip" onClick={() => {
        dismissNotification();
        onDismiss();
      }}><X size={17} aria-hidden="true" /></Button>
    </aside>
  );
}

export function ChatConversation() {
  const { memberId } = useParams();
  const { api, photos, crewMembers, refreshCrew, historyRevision, updates, verified, settings, viewerId, isAdmin,
    isOperator, dismissActionsHint, summary, peerName, announcement, draftSession, setMember, showSaveSuccess, openProfile, closeAttendanceProfile } = useOutletContext<ChatContext>();
  const conversation = memberId ? `dm/${encodeURIComponent(memberId)}` : announcement ? 'announcements' : 'crew';
  const path = `/chat/${conversation}/messages`;
  return <ChatThread key={`${viewerId}:${path}`} conversation={conversation} path={path} api={api} photos={photos} refreshCrew={refreshCrew} updates={updates}
    historyRevision={historyRevision} verified={verified} settings={settings} viewerId={viewerId} peerId={memberId} isAdmin={isAdmin} crewMembers={crewMembers}
    isOperator={isOperator} dismissActionsHint={dismissActionsHint} summary={summary} peerName={peerName} announcement={announcement}
    draftSession={draftSession} setMember={setMember} showSaveSuccess={showSaveSuccess}
    openProfile={openProfile} closeAttendanceProfile={closeAttendanceProfile} />;
}

function quoteOf(message: Message): ReplyQuote {
  const { id, displayName, body, deletedAt, editedAt, photoUrl, meetupId, quickInviteId, meetupPhoto } = message;
  if (deletedAt !== null) return { id, deleted: true };
  const characters = Array.from(body);
  const excerpt = characters.length > 160 ? `${characters.slice(0, 160).join('').trimEnd()}…`
    : body || (meetupPhoto ? 'Shared a meetup photo' : meetupId !== undefined ? 'Shared a meetup'
      : quickInviteId !== undefined ? 'Shared a quick invite' : '');
  return { id, deleted: false, displayName, excerpt: celebrationExcerpt(message, excerpt), editedAt, photoUrl };
}

function celebrationExcerpt(message: Message, excerpt: string) {
  return message.kind === 'sobriety-celebration' && message.mentions?.length ? excerpt.replaceAll('**', '') : excerpt;
}

function newerQuote(previous: ReplyQuote, incoming: ReplyQuote) {
  if (previous.deleted || (!incoming.deleted && (previous.editedAt ?? 0) > (incoming.editedAt ?? 0))) return previous;
  return incoming;
}

function updateQuote(row: ChatRow, original: ChatRow | undefined) {
  if (!isChatMessage(row) || !row.replyTo || !original || !isChatMessage(original)) return row;
  const replyTo = newerQuote(row.replyTo, quoteOf(original));
  return replyTo === row.replyTo ? row : { ...row, replyTo };
}

function newerMessage(previous: ChatRow | undefined, incoming: ChatRow): ChatRow {
  if (!previous) return incoming;
  if (!isChatMessage(previous) || !isChatMessage(incoming)) return incoming;
  if (previous.deletedAt && !incoming.deletedAt) return previous;
  if (incoming.deletedAt && !previous.deletedAt) return incoming;
  // Snapshots contain both states. A newer reaction revision also includes all prior edits.
  const reactionOrder = (previous.reactionRevision ?? 0) - (incoming.reactionRevision ?? 0);
  const editOrder = (previous.deletedAt ?? previous.editedAt ?? 0) - (incoming.deletedAt ?? incoming.editedAt ?? 0);
  const row = (reactionOrder || editOrder) > 0 ? previous : incoming;
  if (row.deletedAt) return row;
  const poll = (previous.poll?.revision ?? -1) > (incoming.poll?.revision ?? -1) ? previous.poll : incoming.poll;
  const replyTo = previous.replyTo && incoming.replyTo ? newerQuote(previous.replyTo, incoming.replyTo) : row.replyTo;
  return row.poll === poll && row.replyTo === replyTo ? row : { ...row, poll, replyTo };
}

function canReadTimeline() {
  return document.visibilityState === 'visible' && document.hasFocus() && !document.querySelector(openDialogs);
}

function firstVisibleRow(node: HTMLDivElement) {
  return Array.from(node.querySelectorAll<HTMLLIElement>('.chat-messages > li'))
    .find(row => row.offsetTop + row.offsetHeight > node.scrollTop);
}

function scrollState(node: HTMLDivElement) {
  const row = firstVisibleRow(node);
  return { node, top: node.scrollTop, height: node.scrollHeight, viewport: node.clientHeight, width: node.clientWidth,
    reading: row && { row, above: (row.offsetTop - node.scrollTop) / row.offsetHeight } };
}

function useChatScroll(messages: ChatRow[] | null, hasOlder: boolean, visible: boolean, resumeId: number | null,
  dividerId: number | null, onJump: () => void, editingId?: number) {
  const history = useRef<HTMLDivElement>(null);
  const messageList = useRef<HTMLUListElement>(null);
  const oldest = useRef<HTMLLIElement>(null);
  const anchor = useRef<{ element: HTMLLIElement; edge: number; fromBottom: boolean; top?: number } | null>(null);
  const lastScroll = useRef<ReturnType<typeof scrollState> | null>(null);
  const previousMessages = useRef<ChatRow[] | null>(null);
  const smoothTarget = useRef<number | null>(null);
  const follow = useRef(true);
  const resumed = useRef<number | null>(null);
  const [following, setFollowing] = useState(true);
  const hasMessages = Boolean(messages?.length);
  const touchEditId = editingId !== undefined && matchMedia('(hover: none), (pointer: coarse)').matches
    ? editingId : undefined;

  const followLatest = useCallback((value: boolean) => {
    follow.current = value;
    setFollowing(value);
  }, []);

  const restorePosition = useCallback((node: HTMLDivElement, { smooth = false, alignEdit = true } = {}) => {
    const previous = lastScroll.current;
    const reading = previous?.node === node && previous.width !== node.clientWidth ? previous.reading : undefined;
    smoothTarget.current = null;
    // A refresh remounts roundups, so find the same row again by its id.
    const held = anchor.current?.element;
    const anchorRow = held?.isConnected ? held
      : held && node.querySelector<HTMLLIElement>(`.chat-messages > [data-message-id="${held.dataset.messageId}"]`);
    const editingRow = alignEdit && touchEditId !== undefined
      && node.querySelector<HTMLElement>('.chat-message:has(.chat-message-edit)');
    if (editingRow && editingRow.parentElement) {
      const list = editingRow.parentElement;
      const top = editingRow.offsetTop;
      // Give even the newest bubble enough room to reach the top of the history.
      const space = Math.max(0, node.clientHeight - (list.offsetTop + list.offsetHeight - top));
      node.style.setProperty('--chat-edit-space', `${space}px`);
      node.scrollTop = top;
      anchor.current = null;
    } else if (anchor.current && (anchorRow || // A roundup that is still reloading keeps its anchor until it returns.
      !anchor.current.element.classList.contains('chat-roundup'))) {
      const { element, edge, fromBottom, top = node.scrollTop } = anchor.current;
      // Unmounting the roundups moved the scroll position too, so a returning row goes back to where it was shown.
      if (anchorRow) node.scrollTop = (anchorRow === element ? node.scrollTop : top) + anchorRow.offsetTop + (fromBottom ? anchorRow.offsetHeight : 0) - edge;
      anchor.current = null;
    } else if (follow.current) {
      anchor.current = null;
      const bottom = node.scrollHeight - node.clientHeight;
      if (smooth && bottom - node.scrollTop > 2 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        smoothTarget.current = bottom;
        node.scrollTo({ top: bottom, behavior: 'smooth' });
      } else {
        node.scrollTop = node.scrollHeight;
      }
    } else if (reading?.row.isConnected) {
      // Another width wraps the messages again. Keep the one at the top, scrolled as far through it.
      node.scrollTop = reading.row.offsetTop - reading.above * reading.row.offsetHeight;
    } else if (previous && previous.node !== node) {
      node.scrollTop = previous.top;
    }
    lastScroll.current = scrollState(node);
  }, [touchEditId]);

  // Moving the unread divider can shift rows without resizing the list.
  useLayoutEffect(() => {
    const node = history.current;
    const previous = previousMessages.current;
    const divider = resumeId !== null && resumeId !== resumed.current
      ? node?.querySelector<HTMLLIElement>('.chat-unread-divider') : null;
    if (node && divider) {
      resumed.current = resumeId;
      node.scrollTop = divider.offsetTop;
      followLatest(node.scrollHeight - node.clientHeight - node.scrollTop <= 2);
    }
    const arrived = previous && (messages?.at(-1)?.id ?? 0) > (previous.at(-1)?.id ?? 0);
    if (node && arrived && follow.current && node.scrollHeight - node.clientHeight - node.scrollTop > 2 && !canReadTimeline()) {
      // Preserve the reader's position when new messages arrive while the timeline is out of view.
      followLatest(false);
    }
    const smooth = Boolean(previous && messages?.length === previous.length + 1
      && messages.at(-1)?.id !== previous.at(-1)?.id
      && lastScroll.current?.node === node);
    previousMessages.current = messages;
    if (node) restorePosition(node, { smooth });
  }, [messages, hasOlder, visible, resumeId, dividerId, restorePosition]);

  useLayoutEffect(() => {
    const node = history.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      const previous = lastScroll.current;
      if (node.scrollHeight !== previous?.height || node.clientHeight !== previous?.viewport) restorePosition(node);
    });
    observer.observe(node);
    if (messageList.current) observer.observe(messageList.current);
    return () => observer.disconnect();
  }, [visible, hasMessages, restorePosition]);

  function onScroll({ currentTarget: node }: UIEvent<HTMLDivElement>) {
    const { scrollTop: top, scrollHeight: height, clientHeight: viewport } = node;
    const previous = lastScroll.current;
    // A reflow or a scroll we just restored is not a change in reading intent.
    if (!previous || height !== previous.height || viewport !== previous.viewport) {
      restorePosition(node);
    } else if (top !== previous.top) {
      // Scrolling elsewhere gives up the place held for a roundup that is still reloading.
      anchor.current = null;
      lastScroll.current = scrollState(node);
      if (touchEditId !== undefined) return;
      if (smoothTarget.current === null) {
        followLatest(height - viewport - top <= 2);
      } else if (top < previous.top) {
        interruptSmooth(node);
      } else if (top >= smoothTarget.current - 2) {
        smoothTarget.current = null;
      }
    }
  }

  function interruptSmooth(node: HTMLDivElement) {
    if (smoothTarget.current === null) return;
    smoothTarget.current = null;
    node.scrollTo({ top: node.scrollTop, behavior: 'instant' });
    followLatest(false);
  }

  function onWheel(event: WheelEvent<HTMLDivElement>) {
    if (event.deltaY < 0) interruptSmooth(event.currentTarget);
  }

  const rememberOldest = useCallback(() => {
    const element = oldest.current;
    if (!follow.current && element) anchor.current = { element, edge: element.offsetTop + element.offsetHeight, fromBottom: true };
  }, []);

  const rememberViewport = useCallback((force = false) => {
    const node = history.current;
    if (!node || anchor.current || (!force && follow.current)) return;
    let element: HTMLLIElement | null | undefined = firstVisibleRow(node);
    // Dividers have no id to find them by after a refresh, so hold the row after them.
    while (element && !element.dataset.messageId) element = element.nextElementSibling as HTMLLIElement | null;
    if (element) anchor.current = { element, edge: element.offsetTop, fromBottom: false, top: node.scrollTop };
  }, []);

  function jump() {
    const node = history.current;
    if (!node) return;
    followLatest(true);
    restorePosition(node, { alignEdit: false });
    onJump();
    node.focus({ preventScroll: true });
  }

  const jumpTo = useCallback((row: HTMLLIElement) => {
    const node = history.current;
    if (!node) return;
    smoothTarget.current = null;
    row.scrollIntoView({ block: 'center', behavior: 'instant' });
    followLatest(node.scrollHeight - node.clientHeight - node.scrollTop <= 2);
    row.focus({ preventScroll: true });
  }, [followLatest]);

  function onHistoryKey(event: KeyboardEvent<HTMLDivElement>) {
    const node = event.currentTarget;
    if (event.target !== node) return;
    if (event.key === 'ArrowUp' || event.key === 'PageUp') interruptSmooth(node);
    if (event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    if (event.key === 'End') {
      jump();
    } else {
      followLatest(node.scrollHeight <= node.clientHeight);
      node.scrollTop = 0;
      restorePosition(node, { alignEdit: false });
    }
  }

  const pause = useCallback(() => followLatest(false), [followLatest]);
  const resume = useCallback(() => {
    const node = history.current;
    if (node) followLatest(node.scrollHeight - node.clientHeight - node.scrollTop <= 2);
  }, [followLatest]);
  return { history, messageList, oldest, following, onScroll, onWheel, onHistoryKey, rememberOldest, rememberViewport, jump, jumpTo, pause, resume };
}

function ChatThread({ conversation, path, api, photos, crewMembers, refreshCrew, historyRevision, updates, verified, settings, viewerId, peerId, isAdmin,
  isOperator, dismissActionsHint, summary, peerName, announcement, draftSession, showSaveSuccess, openProfile, closeAttendanceProfile }: ChatContext & {
    conversation: string; path: string; peerId?: string;
  }) {
  const [messages, setMessages] = useState<ChatRow[] | null>(null);
  const [resumeId, setResumeId] = useState<number | null>(null);
  const [initialSyncDone, setInitialSyncDone] = useState(false);
  const [liveDividerId, setLiveDividerId] = useState<number | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [olderError, setOlderError] = useState('');
  const [sendError, setSendError] = useState('');
  const { drafts, setDrafts, sendLifetime, sendAttempts, setPendingSends } = draftSession;
  const draftEntry = drafts.get(conversation);
  const draft = draftEntry?.text ?? '';
  function setDraft(text: string) {
    setDrafts(current => {
      const next = new Map(current);
      if (text) next.set(conversation, { text });
      else next.delete(conversation);
      return next;
    });
  }
  const [photo, setPhoto] = useState<{ url: string; key: symbol } | null>(null);
  const [photoError, setPhotoError] = useState('');
  const [preparingPhoto, setPreparingPhoto] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);
  const [replyToId, setReplyToId] = useState<number | null>(null);
  const [jumpTarget, setJumpTarget] = useState<number | null>(null);
  const { key: locationKey, search } = useLocation();
  const linkedId = chatMessageId(search);
  const [linkResult, setLinkResult] = useState<{ key: string; outcome: 'highlighted' | 'found' | 'unavailable' | 'retryable' } | null>(null);
  const linkOutcome = linkResult?.key === locationKey ? linkResult.outcome : undefined;
  const linkPending = linkedId != null && !linkOutcome;
  const linkSyncError = linkPending && !initialSyncDone && Boolean(syncError);
  const linkedPage = useRef<AbortController | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const sending = draftSession.pendingSends.has(conversation);
  const [unavailable, setUnavailable] = useState(false);
  const [attendanceRevision, setAttendanceRevision] = useState(0);
  const [loadedAttendanceRevision, setLoadedAttendanceRevision] = useState(0);
  const attendanceGeneration = useRef(0);
  const [roundupRevision, setRoundupRevision] = useState(0);
  const [loadedRoundupRevision, setLoadedRoundupRevision] = useState(0);
  const roundupGeneration = useRef(0);
  // Refreshing roundups unmounts their rows, so opened tips are remembered here.
  const [openTips, setOpenTips] = useState<ReadonlySet<number>>(new Set());
  const visibleMessages = useMemo(() => messages?.filter(row => {
    if (row.kind === 'meetup-attendance') return attendanceRevision === loadedAttendanceRevision;
    if (row.kind === 'daily-roundup') return roundupRevision === loadedRoundupRevision
      && (row.snapshot || row.today || row.timed.length > 0 || row.idea !== null);
    return true;
  }) ?? null, [attendanceRevision, loadedAttendanceRevision, loadedRoundupRevision, messages, roundupRevision]);
  const controller = useRef<AbortController | null>(null);
  const composer = useRef<HTMLDivElement>(null);
  const consideredComposerFocus = useRef(false);
  const touchKeyboard = matchMedia('(hover: none), (pointer: coarse)').matches;
  const newestId = useRef<number | null>(null);
  // Zero includes earlier notices that may have been invisible when all history was loaded.
  const historyStart = useRef<number | null>(null);
  const inFlightReads = useRef(new Set<Map<number, ChatRow>>());
  const loadedRevision = useRef(historyRevision);
  const lastRead = useRef(0);
  const previousUnread = useRef<number | null>(null);
  const rearmDivider = useRef(false);
  const editingId = edit?.id;
  const readPath = path.replace(/\/messages$/, '/read');
  const historyHeaders = !peerId && !announcement ? crewHistoryHeaders : undefined;
  const { data: conversationSettings, error: settingsError, errorStatus: settingsErrorStatus, refresh: refreshSettings } = settings;
  const blocked = Boolean(conversationSettings?.blocked);
  const canPost = !announcement || isOperator;
  const composerReady = verified && messages !== null && canPost && !blocked && (!peerId || Boolean(conversationSettings));
  const changeEvent = announcement ? 'announcements' : 'change';
  const firstUnreadId = summary?.firstUnreadId;
  const unread = summary?.unreadCount ?? 0;
  const dividerId = liveDividerId ?? resumeId;
  const original = replyToId !== null && messages?.find(message => message.id === replyToId);
  const replyDraft: ReplyQuote | null = replyToId === null ? null
    : original && isChatMessage(original) ? quoteOf(original) : { id: replyToId, deleted: true };
  const { history, messageList, oldest, following, onScroll, onWheel, onHistoryKey, rememberOldest, rememberViewport, jump, jumpTo, pause, resume } =
    useChatScroll(visibleMessages, hasOlder, verified, resumeId, dividerId, () => {
      setResumeId(null);
      setLiveDividerId(null);
    }, editingId);
  const notify = useCallback(() => updates.dispatchEvent(new Event(changeEvent)), [changeEvent, updates]);
  const showMeetups = verified && Boolean(messages?.some(row => !row.kind && row.meetupId !== undefined));
  const meetups = useResource<MeetupSummary[]>(showMeetups ? '/meetups' : null, api);
  const meetupNow = useMeetupNow(meetups.data);
  const meetupReplyPending = useHookstate<Record<number, boolean | undefined>>({});
  const refreshMeetups = meetups.refresh;
  const sharedPhotoMeetups = useRef(new Set<string>());
  sharedPhotoMeetups.current = new Set(messages?.flatMap(row =>
    !row.kind && row.meetupPhoto?.meetupId != null ? [String(row.meetupPhoto.meetupId)] : []));
  const showMeetupPhotos = verified && sharedPhotoMeetups.current.size > 0;
  const showRoundupAgenda = verified && Boolean(messages?.some(row => row.kind === 'daily-roundup' &&
    (row.today || (row.snapshot && row.timed.some(entry => entry.kind !== 'quick-invite')))));
  const nextPhotoStart = messages?.reduce((next, row) =>
    Math.min(next, !row.kind ? row.meetupPhoto?.availableAt ?? Infinity : Infinity), Infinity) ?? Infinity;
  useEffect(() => {
    if (!showMeetupPhotos || !Number.isFinite(nextPhotoStart)) return;
    let timer: number;
    function refreshAtStart() {
      const delay = nextPhotoStart - Date.now();
      if (delay <= 0) updates.dispatchEvent(new Event('meetup-photo-change'));
      else timer = window.setTimeout(refreshAtStart, Math.min(delay, 2_147_483_647));
    }
    refreshAtStart();
    return () => window.clearTimeout(timer);
  }, [nextPhotoStart, showMeetupPhotos, updates]);
  const nextRoundupRefresh = messages?.reduce((next, row) =>
    Math.min(next, row.kind === 'daily-roundup' ? row.refreshAt ?? Infinity : Infinity), Infinity) ?? Infinity;
  useEffect(() => {
    if (!verified || !Number.isFinite(nextRoundupRefresh)) return;
    const timeout = window.setTimeout(() => updates.dispatchEvent(new Event('roundup')),
      Math.max(0, Math.min(nextRoundupRefresh - Date.now(), 2_147_483_647)));
    return () => window.clearTimeout(timeout);
  }, [nextRoundupRefresh, updates, verified]);
  const refreshMeetupAttachments = useCallback((meetupId?: string) => {
    if (showMeetups) refreshMeetups();
    if (showMeetupPhotos && (meetupId === undefined || sharedPhotoMeetups.current.has(meetupId))) {
      updates.dispatchEvent(new Event('meetup-photo-change'));
    }
    if (showRoundupAgenda) updates.dispatchEvent(new Event('roundup'));
  }, [refreshMeetups, showMeetupPhotos, showMeetups, showRoundupAgenda, updates]);
  useMeetupEvents(refreshMeetupAttachments, viewerId, undefined, showMeetups || showMeetupPhotos || showRoundupAgenda);
  const meetupCards = useMemo(() => new Map(meetups.data?.map(meetup => [meetup.id, meetup])), [meetups.data]);
  const quickInviteIds = useMemo(() => verified ? [...new Set(messages?.flatMap(row =>
    !row.kind && row.quickInviteId !== undefined ? [row.quickInviteId] : []))].sort((a, b) => a - b) : [], [messages, verified]);
  const quickInvites = useQuickInviteCards(api, { updates, historyRevision }, quickInviteIds);
  const quickInviteCards = new Map(quickInvites.cards.map(invite => [invite.id, invite]));
  const quickInviteReplies = useHookstate<Record<number, ActionStatus | undefined>>({});

  useLayoutEffect(() => {
    if (consideredComposerFocus.current) return;
    if (touchKeyboard || isAndroid || linkedId !== null) {
      consideredComposerFocus.current = true;
      return;
    }
    const pageFocus = (target: EventTarget | null) => target === document.body
      || (target instanceof HTMLElement && target.matches('main.chat-page'));
    if (!composerReady || sending) {
      function leaveFocusAlone(event: Event) {
        if (event.type === 'pointerdown' || !pageFocus(event.target)) consideredComposerFocus.current = true;
      }
      document.addEventListener('focusin', leaveFocusAlone);
      document.addEventListener('pointerdown', leaveFocusAlone, true);
      return () => {
        document.removeEventListener('focusin', leaveFocusAlone);
        document.removeEventListener('pointerdown', leaveFocusAlone, true);
      };
    }
    consideredComposerFocus.current = true;
    if (pageFocus(document.activeElement) && !document.querySelector(openDialogs)) {
      composer.current?.focus({ preventScroll: true });
    }
  }, [composerReady, sending, touchKeyboard, linkedId]);

  useLayoutEffect(() => {
    if (firstUnreadId === null && previousUnread.current !== null) rearmDivider.current = true;
    if (firstUnreadId !== undefined) previousUnread.current = firstUnreadId;
    if (following || (dividerId !== null && !rearmDivider.current) || firstUnreadId == null || dividerId === firstUnreadId ||
      !messages?.some(message => message.id === firstUnreadId)) return;
    rememberViewport();
    rearmDivider.current = false;
    setLiveDividerId(firstUnreadId);
  }, [dividerId, firstUnreadId, following, messages, rememberViewport]);

  useLayoutEffect(() => {
    const node = history.current;
    if (linkPending || !verified || !node || !messages?.length || firstUnreadId == null) return;
    const viewport = window.visualViewport;
    let timer: ReturnType<typeof setTimeout>;
    const report = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const signal = controller.current?.signal;
        if (!signal || signal.aborted || !canReadTimeline()) return;
        const bounds = node.getBoundingClientRect();
        const viewportTop = viewport?.offsetTop ?? 0;
        const viewportLeft = viewport?.offsetLeft ?? 0;
        const top = Math.max(bounds.top, viewportTop);
        const bottom = Math.min(bounds.bottom, viewportTop + (viewport?.height ?? innerHeight));
        const left = Math.max(bounds.left, viewportLeft);
        const right = Math.min(bounds.right, viewportLeft + (viewport?.width ?? innerWidth));
        if (top >= bottom || left >= right) return;
        const candidates = node.querySelectorAll<HTMLElement>('[data-readable-id]');
        for (let index = candidates.length - 1; index >= 0; index--) {
          const row = candidates[index];
          const messageId = Number(row.dataset.readableId);
          if (messageId < firstUnreadId || messageId <= lastRead.current) break;
          const bounds = row.getBoundingClientRect();
          if (bounds.bottom <= top) break;
          const overlap = Math.min(bottom, bounds.bottom) - Math.max(top, bounds.top);
          const overlapWidth = Math.min(right, bounds.right) - Math.max(left, bounds.left);
          if (overlap < Math.min(bounds.height, bottom - top) / 2 || overlap <= 0 ||
            overlapWidth < Math.min(bounds.width, right - left) / 2 || overlapWidth <= 0) continue;
          lastRead.current = messageId;
          void api(readPath, { method: 'PUT', body: { messageId }, signal }).then(() => {
            if (!signal.aborted) updates.dispatchEvent(new Event('read'));
          }).catch(() => {
            if (lastRead.current === messageId) lastRead.current = 0;
          });
          break;
        }
      }, 100);
    };
    const observer = new ResizeObserver(report);
    observer.observe(node);
    if (messageList.current) observer.observe(messageList.current);
    viewport?.addEventListener('resize', report);
    viewport?.addEventListener('scroll', report);
    node.addEventListener('scroll', report, { passive: true });
    window.addEventListener('focus', report);
    document.addEventListener('visibilitychange', report);
    document.addEventListener('close', report, true);
    document.addEventListener('focusin', report);
    report();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      viewport?.removeEventListener('resize', report);
      viewport?.removeEventListener('scroll', report);
      node.removeEventListener('scroll', report);
      window.removeEventListener('focus', report);
      document.removeEventListener('visibilitychange', report);
      document.removeEventListener('close', report, true);
      document.removeEventListener('focusin', report);
    };
  }, [api, firstUnreadId, history, linkPending, messageList, messages, readPath, updates, verified]);

  useEffect(() => {
    if (editingId === undefined || !messages) return;
    const target = messages.find(message => message.id === editingId);
    if (!target || target.kind || target.deletedAt || target.senderId !== viewerId) {
      setEdit(current => current?.id === editingId ? null : current);
    }
  }, [editingId, messages, viewerId]);

  const makeUnavailable = useCallback(() => {
    controller.current?.abort();
    linkedPage.current?.abort();
    newestId.current = null;
    historyStart.current = null;
    sendAttempts.delete(conversation);
    setUnavailable(true);
    setLoadingOlder(false);
    setMessages(null);
    setPhoto(null);
    setReplyToId(null);
    setJumpTarget(null);
    setEdit(null);
    refreshCrew();
    notify();
  }, [conversation, sendAttempts, refreshCrew, notify]);

  const readPages = useCallback(async (signal: AbortSignal, query: string, olderQuery?: string) => {
    const changes = new Map<number, ChatRow>();
    inFlightReads.current.add(changes);
    try {
      const fetchPage = async (search: string) =>
        requireJson(await api<ChatRow[]>(`${path}${search}`, { signal, headers: historyHeaders }));
      const [page, olderPage] = await Promise.all([fetchPage(query), olderQuery ? fetchPage(olderQuery) : []]);
      // A socket notice may arrive before a page containing that message.
      const applyChanges = (message: ChatRow) => {
        const change = changes.get(message.id);
        const row = change ? newerMessage(message, change) : message;
        return isChatMessage(row) && row.replyTo ? updateQuote(row, changes.get(row.replyTo.id)) : row;
      };
      return [page.map(applyChanges), olderPage.map(applyChanges)] as const;
    } finally {
      inFlightReads.current.delete(changes);
    }
  }, [api, historyHeaders, path]);

  const applyMessage = useCallback((message: Message, preservePosition = false) => {
    for (const changes of inFlightReads.current) {
      changes.set(message.id, newerMessage(changes.get(message.id), message));
    }
    rememberViewport(preservePosition);
    setMessages(previous => previous?.map(row => row.id === message.id ? newerMessage(row, message)
      : isChatMessage(row) && row.replyTo?.id === message.id ? updateQuote(row, message) : row) ?? previous);
  }, [rememberViewport]);

  useEffect(() => {
    if (peerId || announcement) return;
    function refreshAttendance() {
      rememberViewport();
      setAttendanceRevision(++attendanceGeneration.current);
      closeAttendanceProfile();
    }
    updates.addEventListener('attendance', refreshAttendance);
    updates.addEventListener('reconnect', refreshAttendance);
    return () => {
      updates.removeEventListener('attendance', refreshAttendance);
      updates.removeEventListener('reconnect', refreshAttendance);
    };
  }, [announcement, closeAttendanceProfile, peerId, rememberViewport, updates]);

  useEffect(() => {
    if (!verified) return;
    if (loadedRevision.current !== historyRevision) {
      loadedRevision.current = historyRevision;
      newestId.current = null;
      historyStart.current = null;
      setMessages(null);
      setInitialSyncDone(false);
      setLinkResult(null);
      setResumeId(null);
      setLiveDividerId(null);
      lastRead.current = 0;
      previousUnread.current = null;
      rearmDivider.current = false;
      setEdit(null);
      setReplyToId(null);
      closeAttendanceProfile();
      setJumpTarget(null);
      setHasOlder(false);
      setSyncError('');
      setOlderError('');
      refreshMeetups();
    }
    const lifetime = new AbortController();
    controller.current = lifetime;
    const { signal } = lifetime;
    setLoadingOlder(false);
    let pending = false;
    let requested = false;
    let reconcileLoaded = historyStart.current !== null;

    async function sync() {
      requested = true;
      if (pending) return;
      pending = true;
      // A notice during a fetch requires another read even if that page is short.
      while (requested && !signal.aborted) {
        requested = false;
        const readingAttendance = attendanceGeneration.current;
        const readingRoundup = roundupGeneration.current;
        const startAt = reconcileLoaded ? historyStart.current : null;
        reconcileLoaded = false;
        try {
          const cursor = newestId.current;
          if (startAt !== null) {
            let from = startAt;
            let query = from === 0 ? '?after=0' : `?from=${from}`;
            do {
              const [page] = await readPages(signal, query);
              if (signal.aborted) break;
              const last = page.at(-1);
              if (last) newestId.current = Math.max(last.id, newestId.current ?? 0);
              const start = from;
              const end = last && page.length === pageSize ? last.id : Infinity;
              rememberViewport();
              setMessages(previous => {
                const loaded = new Map(previous?.filter(row => row.kind !== 'meetup-attendance' || row.id < start || row.id > end)
                  .map(row => [row.id, row]));
                for (const row of page) loaded.set(row.id, newerMessage(loaded.get(row.id), row));
                return [...loaded.values()].sort((a, b) => a.id - b.id);
              });
              query = Number.isFinite(end) ? `?after=${end}` : '';
              from = end + 1;
            } while (query);
            if (!signal.aborted) {
              setLoadedAttendanceRevision(readingAttendance);
              setLoadedRoundupRevision(readingRoundup);
              setSyncError('');
              if (!requested) setInitialSyncDone(true);
            }
            continue;
          }
          const state = cursor === null ? requireJson(await api<ReadState>(readPath, { signal, headers: historyHeaders })) : null;
          if (signal.aborted) break;
          const firstUnread = state?.firstUnreadId;
          const query = cursor === null ? (firstUnread == null ? '' : `?from=${firstUnread}`) : `?after=${cursor}`;
          const [page, olderPage] = await readPages(signal, query,
            firstUnread != null && state?.hasOlder ? `?before=${firstUnread}` : undefined);
          if (signal.aborted) break;
          if (cursor === null) {
            setResumeId(firstUnread == null ? null : page[0]?.id ?? null);
            setMessages(olderPage.length ? [...olderPage, ...page] : page);
            const oldestPage = firstUnread == null ? page : olderPage;
            const boundary = oldestPage.length === pageSize ? oldestPage[0].id : undefined;
            historyStart.current = boundary ?? 0;
            setHasOlder(boundary !== undefined);
            setUnavailable(false);
            if (firstUnread != null && page.length === pageSize) requested = true;
          } else if (page.length) {
            setMessages(previous => previous ? [...previous, ...page] : page);
            if (page.length === pageSize) requested = true;
          }
          newestId.current = page.at(-1)?.id ?? olderPage.at(-1)?.id ?? cursor ?? 0;
          setLoadedAttendanceRevision(readingAttendance);
          setLoadedRoundupRevision(readingRoundup);
          setSyncError('');
          if (!requested) setInitialSyncDone(true);
        } catch (error) {
          if (signal.aborted) break;
          reconcileLoaded ||= startAt !== null;
          const { status, message } = requestError(error);
          if (status === 404) makeUnavailable();
          else setSyncError(message);
        }
      }
      pending = false;
    }

    function reconcile() {
      reconcileLoaded = true;
      sync();
    }

    function refreshRoundups() {
      rememberViewport();
      setRoundupRevision(++roundupGeneration.current);
      reconcile();
    }

    const crew = !peerId && !announcement;
    const reconnect = crew ? refreshRoundups : reconcile;
    function matchesThread({ memberIds, announcement: updateAnnouncement }: ChatScope) {
      return peerId ? memberIds?.includes(Number(peerId)) && memberIds.includes(viewerId)
        : memberIds === null && Boolean(updateAnnouncement) === announcement;
    }

    function onMessage(event: Event) {
      if (!(event instanceof ChatMessageEvent)) return;
      if (!signal.aborted && matchesThread(event.detail)) applyMessage(event.detail.message);
    }

    async function onPoll(event: Event) {
      if (signal.aborted || !(event instanceof ChatPollEvent)) return;
      const { messageId } = event.detail;
      if (!matchesThread(event.detail) || (!inFlightReads.current.size &&
        (historyStart.current === null || messageId < historyStart.current || messageId > (newestId.current ?? 0)))) return;
      try {
        const message = requireJson(await api<Message>(`${path}/${messageId}/poll`, { signal }));
        if (!signal.aborted) applyMessage(message);
      } catch (error) {
        const { status, message } = requestError(error);
        if (!signal.aborted && status !== 404) {
          reconcileLoaded = true;
          setSyncError(message);
        }
      }
    }

    updates.addEventListener(changeEvent, sync);
    updates.addEventListener('reconnect', reconnect);
    updates.addEventListener('meetup-photo-change', reconcile);
    if (crew) {
      updates.addEventListener('attendance', refreshRoundups);
      updates.addEventListener('boundaries', refreshRoundups);
      updates.addEventListener('quick-invites', refreshRoundups);
      updates.addEventListener('activity-ideas', refreshRoundups);
      updates.addEventListener('roundup', refreshRoundups);
    }
    updates.addEventListener('message', onMessage);
    updates.addEventListener('poll', onPoll);
    sync();
    return () => {
      lifetime.abort();
      linkedPage.current?.abort();
      updates.removeEventListener(changeEvent, sync);
      updates.removeEventListener('reconnect', reconnect);
      updates.removeEventListener('meetup-photo-change', reconcile);
      updates.removeEventListener('attendance', refreshRoundups);
      updates.removeEventListener('boundaries', refreshRoundups);
      updates.removeEventListener('quick-invites', refreshRoundups);
      updates.removeEventListener('activity-ideas', refreshRoundups);
      updates.removeEventListener('roundup', refreshRoundups);
      updates.removeEventListener('message', onMessage);
      updates.removeEventListener('poll', onPoll);
    };
  }, [announcement, api, applyMessage, changeEvent, closeAttendanceProfile, historyHeaders, historyRevision, makeUnavailable, peerId, readPages, readPath, refreshMeetups,
    rememberViewport, updates, verified, viewerId]);

  const loadOlder = useCallback(async (onLinkError?: () => void) => {
    const lifetime = controller.current?.signal;
    const cursor = historyStart.current;
    if (!lifetime || lifetime.aborted || !cursor) return;
    const pageRequest = onLinkError ? new AbortController() : null;
    if (pageRequest) linkedPage.current = pageRequest;
    const signal = pageRequest?.signal ?? lifetime;
    pause();
    setLoadingOlder(true);
    try {
      let page: ChatRow[];
      let readingAttendance: number;
      let readingRoundup: number;
      do {
        readingAttendance = attendanceGeneration.current;
        readingRoundup = roundupGeneration.current;
        [page] = await readPages(signal, `?before=${cursor}`);
      } while (!signal.aborted && (readingAttendance !== attendanceGeneration.current || readingRoundup !== roundupGeneration.current));
      if (signal.aborted) return;
      setOlderError('');
      rememberOldest();
      historyStart.current = page.length === pageSize ? page[0].id : 0;
      setMessages(previous => previous ? [...page, ...previous] : page);
      setHasOlder(page.length === pageSize);
    } catch (error) {
      if (!signal.aborted) {
        const { status, message } = requestError(error);
        if (status === 404) makeUnavailable();
        else {
          setOlderError(message);
          onLinkError?.();
        }
      }
    } finally {
      if (linkedPage.current === pageRequest) linkedPage.current = null;
      if (!lifetime.aborted) setLoadingOlder(false);
    }
  }, [pause, readPages, rememberOldest, makeUnavailable]);

  useLayoutEffect(() => {
    setLinkResult(null);
    return () => linkedPage.current?.abort();
  }, [locationKey]);

  useEffect(() => {
    if (linkResult?.outcome !== 'highlighted') return;
    const timer = setTimeout(() => setLinkResult({ key: linkResult.key, outcome: 'found' }), 2000);
    return () => clearTimeout(timer);
  }, [linkResult]);

  useLayoutEffect(() => {
    if (!verified || loadingOlder || loadedRevision.current !== historyRevision) return;
    const failLink = () => setLinkResult({ key: locationKey, outcome: 'unavailable' });
    if (linkPending && unavailable) {
      failLink();
      return;
    }
    if (linkSyncError) return;
    const target = linkPending ? linkedId : jumpTarget;
    if (target == null || !messages) return;
    const message = messages.find(message => message.id === target);
    const row = message && isChatMessage(message) && (!linkPending || message.deletedAt === null)
      ? messageList.current?.querySelector<HTMLLIElement>(`[data-message-id="${target}"]`) : null;
    if (row) {
      jumpTo(row);
      setJumpTarget(null);
      if (linkPending) setLinkResult({ key: locationKey, outcome: 'highlighted' });
    } else if (hasOlder && messages.length && messages[0].id > target && (linkPending || !olderError)) {
      void loadOlder(linkPending ? () => setLinkResult({ key: locationKey, outcome: 'retryable' }) : undefined);
    } else if (linkPending) {
      if (initialSyncDone || (messages.at(-1)?.id ?? 0) >= target) {
        failLink();
        setJumpTarget(null);
      }
    } else {
      if (!olderError) setOlderError('Original message is unavailable.');
      setJumpTarget(null);
    }
  }, [jumpTarget, loadingOlder, messages, verified, messageList, jumpTo, hasOlder, olderError, loadOlder,
    historyRevision, initialSyncDone, linkedId, linkPending, linkSyncError, locationKey, unavailable]);

  function retryHistory() {
    if (linkOutcome === 'retryable') {
      setOlderError('');
      setLinkResult(null);
    }
    if (syncError) notify();
  }

  function startReply(messageId: number) {
    setReplyToId(messageId);
    composer.current?.focus({ preventScroll: true });
  }

  function jumpToReply(messageId: number) {
    setOlderError('');
    setJumpTarget(messageId);
  }

  const mutate: Mutate = async (id, method, body) => {
    const signal = controller.current?.signal;
    if (!signal) return;
    const message = requireJson(await api<Message>(`${path}/${id}`, { method, body, signal }));
    if (!signal.aborted) applyMessage(message, true);
  };

  const reactToMessage: ReactToMessage = async (id, emoji, selected) => {
    const signal = controller.current?.signal;
    if (!signal) return;
    const message = requireJson(await api<Message>(`${path}/${id}/reactions/${encodeURIComponent(emoji)}`,
      { method: selected ? 'DELETE' : 'PUT', signal }));
    if (!signal.aborted) applyMessage(message);
  };

  const changePoll: ChangePoll = async (id, optionId) => {
    const signal = controller.current?.signal;
    if (!signal) return;
    const action = optionId === undefined ? 'close' : 'vote';
    const message = requireJson(await api<Message>(`${path}/${id}/poll/${action}`, {
      method: 'PUT', body: optionId === undefined ? undefined : { optionId }, signal,
    }));
    if (!signal.aborted) applyMessage(message);
  };

  const postComposerAction: CreatePoll & ShareAttachment = async body => {
    const signal = controller.current?.signal;
    if (!verified || blocked || !canPost || !signal) throw new Error('Conversation unavailable');
    await api(path, { method: 'POST', body, signal });
    if (!signal.aborted) notify();
  };

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = draft;
    const signal = controller.current?.signal;
    const sendSignal = sendLifetime.current?.signal;
    if (!verified || blocked || !canPost || (!body.trim() && !photo) || sending || !signal || !sendSignal) return;
    const active = document.activeElement;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    // Hand focus back before Send is disabled, while the submission still owns focus.
    if (!touchKeyboard && !isAndroid && (active === submitter || active === document.body) && !document.querySelector(openDialogs)) {
      composer.current?.focus({ preventScroll: true });
    }
    const target = replyToId ?? undefined;
    let attempt = sendAttempts.get(conversation);
    if (attempt?.body !== body || attempt.photoKey !== photo?.key || attempt.replyToId !== target) {
      attempt = { body, photoKey: photo?.key, replyToId: target, clientId: newClientId() };
      sendAttempts.set(conversation, attempt);
    }
    setPendingSends(current => new Set(current).add(conversation));
    try {
      // A send can finish after leaving the thread. Only clear the draft that was sent.
      await api(path, { method: 'POST', signal: sendSignal, body: {
        body, photo: photo?.url.split(',')[1], replyToId: target, clientId: attempt.clientId,
      } });
      if (sendSignal.aborted) return;
      setSendError('');
      if (draftEntry) setDrafts(current => {
        if (current.get(conversation) !== draftEntry) return current;
        const next = new Map(current);
        next.delete(conversation);
        return next;
      });
      sendAttempts.delete(conversation);
      setPhoto(null);
      setReplyToId(null);
      notify();
    } catch (error) {
      if (!signal.aborted) {
        const { status, message } = requestError(error);
        if (status === 404) makeUnavailable();
        else setSendError(message);
      }
    } finally {
      if (!sendSignal.aborted) setPendingSends(current => {
        const next = new Set(current);
        next.delete(conversation);
        return next;
      });
    }
  }

  // Android can return the selected file while session verification hides the conversation.
  const attachment = <input ref={photoInput} type="file" accept={photoTypes} hidden onChange={async event => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setPreparingPhoto(true);
    try {
      setPhoto({ url: await prepareSharedPhoto(file), key: Symbol() });
      setPhotoError('');
    } catch (error) {
      setPhotoError(requestError(error).message);
    } finally {
      setPreparingPhoto(false);
    }
  }} />;
  if (!verified) return <>{attachment}</>;

  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const todayLabel = today.toDateString();
  const yesterdayLabel = yesterday.toDateString();
  const retryLink = !unavailable && (linkSyncError || linkOutcome === 'retryable');
  return (
    <>
      {attachment}
      {settingsError && settingsErrorStatus !== 404 && <RequestError onRetry={refreshSettings}>{settingsError}</RequestError>}
      {(linkedId === undefined || linkOutcome === 'unavailable' || retryLink) &&
        <RequestError onRetry={retryLink ? retryHistory : undefined}>{linkedMessageUnavailable}</RequestError>}
      {linkPending && !linkSyncError && <p className="flex items-center gap-2 text-sm text-muted" role="status"><Spinner />Finding linked message…</p>}
      <div className="chat-timeline">
        <div ref={history} className="chat-history" role={messages ? 'log' : undefined}
          aria-label={messages ? 'Message history' : undefined} tabIndex={0}
          onScroll={onScroll} onWheel={onWheel} onKeyDown={onHistoryKey}>
          <div className="chat-column">
            {unavailable && <RequestError>This conversation is unavailable.</RequestError>}
            {!unavailable && syncError && <RequestError onRetry={retryHistory}>{syncError}</RequestError>}
            {meetups.error && <RequestError onRetry={meetups.refresh}>{meetups.error}</RequestError>}
            {quickInvites.error && <RequestError onRetry={quickInvites.refresh} pending={quickInvites.refreshing}>{quickInvites.error}</RequestError>}
            {!unavailable && !messages && !syncError && <ChatLoading />}
            {messages && hasOlder && <Button variant="quiet" disabled={loadingOlder || linkPending} pending={loadingOlder} onClick={() => void loadOlder()}>
              Load older messages
            </Button>}
            {messages && olderError && <p className="mt-2 text-error" role="alert">{olderError}</p>}
            {visibleMessages && visibleMessages.length > 0 && (
              <ul ref={messageList} className="chat-messages">
                {visibleMessages.map((message, index) => {
                  const date = new Date(message.createdAt);
                  const day = date.toDateString();
                  const previous = visibleMessages[index - 1];
                  const attendingMemberId = message.kind === 'meetup-attendance' ? message.memberId : undefined;
                  const label = previous && day === new Date(previous.createdAt).toDateString() ? ''
                    : day === todayLabel ? 'Today' : day === yesterdayLabel ? 'Yesterday'
                      : shortDate(date, { showWeekday: true });
                  const next = visibleMessages[index + 1];
                  const grouped = joinsPreviousGroup(previous, message, dividerId === message.id);
                  return <Fragment key={message.id}>
                    {label && <li className="chat-date-divider" role="separator" aria-label={label}>{label}</li>}
                    {dividerId === message.id && <li className="chat-unread-divider" role="separator" aria-label="New Messages">New Messages</li>}
                    {message.kind === 'member-joined' ? (
                      <li ref={index === 0 ? oldest : null} className="chat-join-notice">{message.displayName} joined the crew.</li>
                    ) : message.kind === 'daily-tip' ? (
                      <li ref={index === 0 ? oldest : undefined} data-message-id={message.id} tabIndex={-1}
                        className={`chat-daily-tip${linkOutcome === 'highlighted' && message.id === linkedId ? ' chat-message-highlighted' : ''}`}>
                        <strong className="chat-tip-label"><Lightbulb size={15} aria-hidden="true" /> Daily Tip</strong>
                        <TipContent tip={dailyTip(message.tipDate)} showHelpLink={false} />
                        <div className="chat-tip-footer">
                          <ChatMessageTime sent={message} />
                          <Link to="/help" className="chat-tip-more">Show all</Link>
                        </div>
                      </li>
                    ) : message.kind === 'daily-roundup' ? (
                      <ChatRoundup roundup={message} rowRef={index === 0 ? oldest : undefined} tipOpen={openTips.has(message.id)} onTipClick={pause}
                        onTipToggle={open => {
                          setOpenTips(tips => tips.has(message.id) === open ? tips
                            : new Set(open ? [...tips, message.id] : [...tips].filter(id => id !== message.id)));
                          resume();
                        }} />
                    ) : message.kind === 'meetup-attendance' ? (
                      <li ref={index === 0 ? oldest : null} className="chat-join-notice">
                        <CalendarCheck size={14} aria-hidden="true" />
                        <span>{attendingMemberId === undefined ? message.displayName : (
                          <button type="button" onClick={event => openProfile({
                            id: attendingMemberId, displayName: message.displayName, trigger: event.currentTarget, fromAttendance: true,
                          })}>{message.displayName}</button>
                        )}
                        {' is attending '}<Link to={`/meetups/${message.meetupId}`}>{message.meetupTitle}</Link>!</span>
                      </li>
                    ) : (
                      <ChatMessage rowRef={index === 0 ? oldest : undefined} highlighted={linkOutcome === 'highlighted' && message.id === linkedId}
                        message={message} photo={photos.get(message.senderId)} viewerId={viewerId} isAdmin={isAdmin}
                        attachmentCard={message.meetupPhoto ? <ChatMeetupPhotoCard photo={message.meetupPhoto} />
                          : message.quickInviteId !== undefined ? <ChatQuickInviteCard
                          invite={quickInviteCards.get(message.quickInviteId)}
                          loading={!quickInvites.error && (!quickInvites.data || quickInvites.refreshing)}
                          refreshing={quickInvites.refreshing} refresh={quickInvites.refresh}
                          reply={quickInviteReplies.nested(message.quickInviteId)} />
                          : message.meetupId === undefined ? undefined : <ChatMeetupCard viewerId={viewerId} resource={meetups} now={meetupNow}
                            meetup={meetups.error ? undefined : meetupCards.get(message.meetupId)} loading={showMeetups && !meetups.data && !meetups.error}
                            replyPending={meetupReplyPending.nested(message.meetupId)} />}
                        global={!peerId} canPost={canPost} grouped={grouped} last={endsGroup(message, next, dividerId === next?.id)}
                        onAuthor={openProfile}
                        mutate={mutate} reactToMessage={reactToMessage} changePoll={changePoll} onSheetOpen={dismissActionsHint}
                        onReply={startReply} onJumpToReply={jumpToReply} sending={sending} blocked={blocked}
                        copyLink={async () => {
                          const destination = peerId ? `/chat/dm/${message.senderId === viewerId ? encodeURIComponent(peerId) : viewerId}`
                            : announcement ? '/chat/announcements' : '/chat';
                          await navigator.clipboard.writeText(urls.share(`${destination}?message=${message.id}`));
                          showSaveSuccess('Link copied.');
                        }}
                        report={async reason => {
                          await api(`${path}/${message.id}/report`, { method: 'POST', body: { reason } });
                          showSaveSuccess('Report submitted.');
                        }}
                        edit={editingId === message.id ? edit : null} setEdit={setEdit} />
                    )}
                  </Fragment>;
                })}
              </ul>
            )}
            {messages?.length === 0 && <p className="empty-state">No messages yet.</p>}
          </div>
        </div>
        {messages && !following && <Button className="chat-jump" variant="quiet" aria-label="Jump to bottom"
          aria-description={unread ? unreadLabel(unread) : undefined} onClick={jump}>
          <ArrowDown aria-hidden="true" />{unread > 0 && <span className="chat-unread-badge" aria-hidden="true">{unread}</span>}
        </Button>}
      </div>
      {blocked && <p className="hint" role="status">Private messaging is blocked. You can still see your history and posts in Crew Chat and Announcements.</p>}
      {messages && !blocked && canPost && <ChatComposer draft={draft} setDraft={setDraft} photo={photo?.url ?? null} removePhoto={() => setPhoto(null)} send={send} sending={sending}
        attachPhoto={() => photoInput.current?.click()} preparingPhoto={preparingPhoto} error={sendError || photoError}
        editor={composer} replyDraft={replyDraft}
        placeholder={announcement ? 'Post an announcement' : !peerId ? 'Message the crew' : peerName ? `Message ${peerName}` : 'Write a message'} api={api} postComposerAction={postComposerAction} cancelReply={() => {
          setReplyToId(null);
          composer.current?.focus({ preventScroll: true });
        }}
        crewChat={!peerId} crewMembers={crewMembers} refreshCrew={refreshCrew} isAdmin={isAdmin} touchKeyboard={touchKeyboard} />}
    </>
  );
}

const monthName = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short' });

// The line beside the block gives the full date to screen readers. `day` is a calendar date, such as 2026-01-02.
function ChatCardDay({ day }: { day: string }) {
  return <span className="chat-card-day" aria-hidden="true">
    <small>{monthName.format(new Date(`${day}T00:00:00Z`))}</small>{Number(day.slice(8))}
  </span>;
}

// The block already shows the month and day, so only the weekday is drawn before the time. Another year keeps its full date.
function chatCardDate(text: string) {
  const [, weekday, date, time] = /^(\w{3})(, \w{3} \d{1,2})( · .+)?$/.exec(text) ?? [];
  return weekday ? <>{weekday}<span className="sr-only">{date}</span>{time}</> : text;
}

function ChatCardTime({ startsAt, planningTimeZone }: { startsAt: number | string; planningTimeZone?: string }) {
  return <time dateTime={new Date(startsAt).toISOString()}>{chatCardDate(meetupDateTime(startsAt, { planningTimeZone }))}</time>;
}

function chatMeetupStatus(meetup: MeetupSummary, now: number) {
  if (meetup.confirmedStart) return meetupHistoryStatus(meetup, now) === 'completed' ? 'Completed' : 'Confirmed';
  return meetup.proposedStart ? 'Proposed' : 'Finding a Time';
}

function ChatMeetupTime({ meetup }: { meetup: MeetupSummary }) {
  const start = meetup.confirmedStart ?? meetup.proposedStart;
  return start ? <InvitationTime startsAt={start} planningTimeZone={meetup.planningTimeZone} />
    : <span>{dateRange(meetup.startDate, meetup.endDate, { showWeekday: true })}</span>;
}

const chatRsvpMessages = { yes: 'You’re going.', maybe: 'You might go.', no: 'You’re not going.' };

function ChatMeetupCard({ meetup, loading, viewerId, resource, replyPending, now }: {
  meetup?: MeetupSummary; loading: boolean; viewerId: number; resource: MeetupResource; replyPending: State<boolean | undefined>; now: number;
}) {
  const { showSaveSuccess } = useOutletContext<ChatContext>();
  const details = useId();
  if (!meetup) return <div className="chat-meetup-card">{loading ? 'Loading meetup…' : 'Meetup unavailable'}</div>;
  const start = meetup.confirmedStart ?? meetup.proposedStart;
  const canReply = canReplyToMeetup(meetup, now);
  const organizerTally = !canReply && meetup.organizerId === viewerId && !meetupHistoryStatus(meetup, now)
    ? meetup.rsvpTally : undefined;
  return (
    <div className="chat-meetup-card">
      <Link to={`/meetups/${meetup.id}`} className="chat-card-row" aria-label={meetup.title}
        aria-describedby={meetup.seriesId ? `${details} ${details}-recurrence` : details}>
        <ChatCardDay day={start ? zonedInput(start).date : meetup.startDate} />
        <div className="chat-card-text">
          <strong>{meetup.title}</strong>
          <div id={details}>
            <div>
              {start ? <ChatCardTime startsAt={start} planningTimeZone={meetup.planningTimeZone} />
                : <span>{chatCardDate(dateRange(meetup.startDate, meetup.endDate, { showWeekday: true }))}</span>}
              {' '}<span className="chat-card-status">{chatMeetupStatus(meetup, now)}</span>
            </div>
            {meetup.meetingSpot && <div className="chat-card-place">{meetup.meetingSpot}</div>}
            {meetup.meetingAddress && <div className={meetup.meetingSpot ? undefined : 'chat-card-place'}>{meetup.meetingAddress}</div>}
          </div>
        </div>
      </Link>
      {meetup.seriesId && <div className="chat-card-series">
        <span id={`${details}-recurrence`}>Recurs {meetup.seriesFrequency === 'daily' ? 'daily' : 'weekly'}</span>
        <Link className="text-link ml-auto text-right" to={seriesPath(meetup.seriesId)}>Browse all dates</Link>
      </div>}
      {canReply && <div className="chat-card-footer">
        <RsvpControls meetup={meetup} resource={resource} viewerId={viewerId} compact showLabels pending={replyPending} tally={meetup.rsvpTally}
          onSaved={answer => showSaveSuccess(answer === null ? 'Reply cleared.' : chatRsvpMessages[answer])} />
      </div>}
      {organizerTally && <div className="chat-card-footer">
        <RsvpTotals title={meetup.title} tally={organizerTally} />
      </div>}
    </div>
  );
}

function ChatMeetupPhotoCard({ photo }: { photo: MeetupPhotoAttachment }) {
  const [failedPhoto, setFailedPhoto] = useState<string>();
  useEffect(() => { setFailedPhoto(undefined); }, [photo.photoUrl]);
  const photoUrl = photo.photoUrl === failedPhoto ? null : photo.photoUrl;
  const image = photoUrl && <img className="max-h-48 w-full min-w-0 rounded bg-background object-contain"
    crossOrigin={isAndroid ? 'use-credentials' : undefined} src={urls.photo(photoUrl)}
    alt="Shared meetup photo" loading="lazy" onError={() => setFailedPhoto(photoUrl)} />;
  return <div className="chat-meetup-card grid gap-2">
    {image ? (photo.meetupId !== null
      ? <Link className="block rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" aria-label={`View shared meetup photo: ${photo.title}`}
        to={`/meetups/${photo.meetupId}#meetup-photo-${photo.photoId}`}>{image}</Link>
      : image)
      : photo.photoUrl ? <div className="grid justify-items-start gap-1">
        <p>Couldn’t load photo.</p>
        <Button variant="plain" onClick={() => setFailedPhoto(undefined)}>Retry photo</Button>
      </div> : <p>Photo unavailable</p>}
    <span className="text-xs">Meetup photo</span>
    {photo.meetupId !== null && <>
      <strong>{photo.title}</strong>
      <Link className="justify-self-start rounded font-medium underline"
        to={`/meetups/${photo.meetupId}#meetup-photo-${photo.photoId}`}>View meetup photos</Link>
    </>}
  </div>;
}

function ChatQuickInviteCard({ invite, loading, refreshing, refresh, reply }: {
  invite?: Invitation; loading: boolean; refreshing: boolean; refresh: () => void; reply: State<ActionStatus | undefined>;
}) {
  const { api, showSaveSuccess } = useOutletContext<ChatContext>();
  const action = useAction(reply);
  const details = useId();
  if (!invite) return <div className="chat-meetup-card">{loading ? 'Loading quick invite…' : 'Quick invite unavailable'}</div>;
  if (invite.status === 'canceled') return <div className="chat-meetup-card">Quick invite canceled</div>;
  const active = invite.status === 'active' ? invite : null;
  return <div className="chat-meetup-card">
    <Link to={`${quickInvitePath}/${invite.id}`} className="chat-card-row" aria-label={invite.title} aria-describedby={details}>
      <ChatCardDay day={zonedInput(invite.startsAt).date} />
      <div className="chat-card-text">
        <strong>{invite.title}</strong>
        <div id={details}>
          <div><ChatCardTime startsAt={invite.startsAt} /></div>
          <div>Quick invite{invite.meetupType === 'virtual' && ' · Virtual'} · {active ? `${active.interestCount + 1} interested` : 'Completed'}</div>
          {active?.meetupType === 'inPerson' && <>
            {active.location && <div className="chat-card-place">{active.location}</div>}
            {active.locationAddress && <div className={active.location ? undefined : 'chat-card-place'}>{active.locationAddress}</div>}
          </>}
        </div>
      </div>
    </Link>
    {active && !active.isOrganizer && <div className="chat-card-footer">
      <Button variant="rsvp-option" className="rsvp-yes quick-invite-interest" aria-pressed={active.interested}
        disabled={refreshing || action.pending} pending={action.pending}
        onClick={() => void action.run(async () => {
          try {
            await api(`${quickInviteEndpoint}/${invite.id}/interest`, { method: active.interested ? 'DELETE' : 'PUT' });
            refresh();
            showSaveSuccess(active.interested ? 'Interest withdrawn.' : 'Interest saved.');
          } catch (error) {
            const { status } = requestError(error);
            if (status === 404 || status === 409) refresh();
            throw error;
          }
        })}>
        <span className="size-3.5 shrink-0" aria-hidden="true">{active.interested && <Check size={14} />}</span>
        I’m interested
      </Button>
      <Feedback action={action} className={`mt-0 ${action.error ? '' : 'sr-only'}`} />
    </div>}
  </div>;
}

function ChatQuoteText({ quote, composing = false, excerptId }: { quote: ReplyQuote; composing?: boolean; excerptId?: string }) {
  if (quote.deleted) return <span className="chat-message-tombstone">Message deleted</span>;
  return (
    <>
      {quote.photoUrl && <img crossOrigin={isAndroid ? 'use-credentials' : undefined} src={urls.photo(quote.photoUrl)} alt="" />}
      <span className="chat-quote-text">
        <strong>{composing ? `Replying to ${quote.displayName}` : quote.displayName}</strong>
        <span id={excerptId} dir="auto">{quote.excerpt || 'Photo'}</span>
      </span>
    </>
  );
}

function ChatPollCard({ poll, blocked, owned, onChange }: {
  poll: Poll; blocked: boolean; owned: boolean; onChange: (optionId?: number | null) => Promise<void>;
}) {
  const action = useAction();
  const [pendingVote, setPendingVote] = useState<number | 'withdraw' | 'close'>();
  const card = useRef<HTMLDivElement>(null);
  const closed = poll.closedAt !== null;
  const { totalVotes: total } = poll;
  const unavailable = blocked || closed || action.pending;
  const change = (optionId?: number | null) => action.run(async () => {
    setPendingVote(optionId === undefined ? 'close' : optionId === null ? 'withdraw' : optionId);
    await onChange(optionId);
    if ((optionId === undefined || optionId === null) &&
      (document.activeElement === document.body || card.current?.contains(document.activeElement))) card.current?.focus({ preventScroll: true });
  });
  return <div className="chat-poll" ref={card} tabIndex={-1} role="group" aria-label="Poll results">
    <div className="chat-poll-options">
      {poll.options.map(({ id, label, count }) => {
        const selected = id === poll.selectedOptionId;
        const pending = action.pending && pendingVote === id;
        return <button key={id} type="button" className="chat-poll-option" aria-pressed={selected} data-pending={pending || undefined}
          aria-busy={pending || undefined}
          aria-label={count === undefined ? label : `${label}, ${count} ${count === 1 ? 'vote' : 'votes'}`} aria-disabled={unavailable || undefined}
          onClick={() => { if (!unavailable && !selected) void change(id); }}>
          {count !== undefined && <span className="chat-poll-bar" aria-hidden="true" style={{ width: `${total ? (count / total) * 100 : 0}%` }} />}
          <span className="chat-poll-label">{selected && <Check aria-hidden="true" />}{label}</span>
          {count !== undefined && <span className="chat-poll-count" aria-hidden="true">{count}</span>}
          {pending && <Spinner className="pending-spinner" />}
        </button>;
      })}
    </div>
    {!closed && !poll.showResultsWhileOpen && <p className="hint mt-1">Results appear when the poll closes.</p>}
    <div className="chat-poll-footer">
      <span className="hint">{closed && 'Poll Closed · '}{total} {total === 1 ? 'vote' : 'votes'}</span>
      {!closed && !blocked && poll.selectedOptionId !== null &&
        <Button variant="quiet" disabled={action.pending} pending={action.pending && pendingVote === 'withdraw'} onClick={() => void change(null)}>Withdraw Vote</Button>}
      {!closed && !blocked && owned && <ConfirmAction title="Close Poll?" description="Voting will end and everyone in this conversation will see the results."
        action={action} pending={action.pending && pendingVote === 'close'} confirmLabel="Close Poll" onConfirm={() => void change()}>Close Poll</ConfirmAction>}
    </div>
    {action.error && <Feedback action={action} />}
  </div>;
}

type SentTimes = { createdAt: number; editedAt?: number | null; deletedAt?: number | null; deletedByName?: string | null };

function sentDetails({ createdAt, editedAt, deletedAt, deletedByName }: SentTimes) {
  const full = (instant: number) => localTimestamp(instant, { showZone: false });
  return [
    `Sent ${full(createdAt)}`,
    editedAt ? `Edited ${full(editedAt)}` : '',
    deletedAt ? `Deleted by ${deletedByName} ${full(deletedAt)}` : '',
  ].filter(Boolean).join('. ');
}

// The day chip gives the date and one message in a group gives the time. Every message keeps its full times
// for screen readers and on hover.
function ChatMessageTime({ sent, showTime = true }: { sent: SentTimes; showTime?: boolean }) {
  const { createdAt, editedAt, deletedAt, deletedByName } = sent;
  const details = sentDetails(sent);
  const shown = [
    showTime && clockTime(createdAt),
    deletedAt ? `Deleted by ${deletedByName}` : editedAt && 'Edited',
  ].filter(Boolean).join(' · ');
  return (
    <time dateTime={new Date(createdAt).toISOString()} title={details}>
      {shown && <span aria-hidden="true">{shown}</span>}
      <span className="sr-only">{details}</span>
    </time>
  );
}

function ChatMessage({ message, rowRef, highlighted, photo, attachmentCard, viewerId, isAdmin, global, canPost, grouped, last, onAuthor, mutate, reactToMessage, changePoll, onSheetOpen,
  onReply, onJumpToReply, sending, blocked, copyLink, report, edit, setEdit }: {
  message: Message;
  rowRef?: Ref<HTMLLIElement>;
  highlighted: boolean;
  photo?: string | null;
  attachmentCard?: ReactNode;
  viewerId: number;
  isAdmin: boolean;
  global: boolean;
  canPost: boolean;
  /** Continues the group of the message above, so it shows no name. */
  grouped: boolean;
  /** Ends its group, so it carries the photo, or the time of the viewer's own group. */
  last: boolean;
  onAuthor: (author: Author) => void;
  mutate: Mutate;
  reactToMessage: ReactToMessage;
  changePoll: ChangePoll;
  onSheetOpen: () => void;
  onReply: (id: number) => void;
  onJumpToReply: (id: number) => void;
  sending: boolean;
  blocked: boolean;
  copyLink: () => Promise<void>;
  report: (reason: string) => Promise<void>;
  edit: Edit | null;
  setEdit: Dispatch<SetStateAction<Edit | null>>;
}) {
  const { id, senderId, displayName, body, deletedAt, reactions, replyTo, poll } = message;
  const owned = senderId === viewerId;
  const celebration = Boolean(message.kind);
  const own = owned && !celebration;
  const systemSender = useRef<HTMLElement>(null);
  const actionable = !deletedAt;
  const canReply = canPost && !blocked;
  const canEdit = owned && !celebration && actionable && canReply && !poll;
  const canDelete = (owned || isAdmin) && actionable;
  const recordReason = global && !owned && isAdmin;
  const reason = useRef<HTMLSelectElement>(null);
  const [action, setAction] = useState<'sheet' | 'picker' | 'reactions' | 'delete' | 'report' | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [reactionError, setReactionError] = useState('');
  const [pendingReaction, setPendingReaction] = useState<Emoji>();
  const reactionPending = pendingReaction !== undefined;
  const [viewPhoto, setViewPhoto] = useState(false);
  const photoTrigger = useRef<HTMLButtonElement>(null);
  const photoTap = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const skipPhotoClick = useRef(false);
  const active = canEdit && edit ? 'edit' : actionable ? action : null;
  const sender = useRef<HTMLButtonElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const chip = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLButtonElement>(null);
  const focusedPhoto = useRef<HTMLButtonElement | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLDialogElement | null>(null);
  const viewportRef = useDialogViewport();
  const back = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const interaction = useRef(0);
  const gesture = useRef<{
    timer: ReturnType<typeof setTimeout>; history: Element; pointerId: number; clientX: number; clientY: number;
    photoTouch: 'first' | 'second' | null;
  } | null>(null);
  const backdropPressed = useRef(false);
  const fingerOn = useRef<Element | null>(null);
  const heading = useId();
  const excerpt = useId();
  const quoteExcerpt = useId();
  const headingRow = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (active === 'edit') {
      trigger.current ??= menu.current;
      editor.current?.focus({ preventScroll: true });
    } else if (active) {
      if (dialog.current && !dialog.current.open) dialog.current.showModal();
      back.current?.focus({ preventScroll: true });
    } else if (trigger.current) {
      const target = [trigger.current, menu.current, more.current, picker.current, sender.current, systemSender.current]
        .find(element => element?.getClientRects().length);
      trigger.current = null;
      (target ?? headingRow.current?.closest('li'))?.focus({ preventScroll: true });
    }
  }, [active]);

  useLayoutEffect(() => {
    if (chip.current && !chip.current.isConnected) {
      chip.current = null;
      if (document.activeElement === document.body) {
        ([more.current, picker.current, sender.current].find(element => element?.getClientRects().length)
          ?? headingRow.current?.closest('li'))?.focus({ preventScroll: true });
      }
    }
  }, [reactions]);

  // The photo moves to the next message that joins the group. Keep the place of someone who was on it.
  useLayoutEffect(() => {
    if (!focusedPhoto.current || focusedPhoto.current.isConnected) return;
    focusedPhoto.current = null;
    if (document.activeElement === document.body) headingRow.current?.closest('li')?.focus({ preventScroll: true });
  }, [last]);

  const stopHold = useCallback(() => {
    if (!gesture.current) return;
    clearTimeout(gesture.current.timer);
    gesture.current.history.removeEventListener('scroll', stopHold);
    gesture.current = null;
  }, []);
  const clearPhotoTap = useCallback(() => {
    clearTimeout(photoTap.current);
    photoTap.current = undefined;
  }, []);
  useLayoutEffect(() => () => {
    stopHold();
    clearPhotoTap();
  }, [actionable, active, message.photoUrl, viewPhoto, stopHold, clearPhotoTap]);

  function open(mode: NonNullable<typeof action> | 'edit', element?: HTMLButtonElement | null) {
    interaction.current++;
    trigger.current = element ?? trigger.current;
    backdropPressed.current = false;
    setError('');
    setReactionError('');
    if (mode === 'sheet') onSheetOpen();
    if (mode === 'edit') {
      dialog.current?.close();
      setEdit({ id, text: body });
      setAction(null);
    } else {
      setAction(mode);
    }
  }

  function startHold(event: PointerEvent<HTMLLIElement>) {
    const touch = event.pointerType === 'touch';
    // Browsers give a finger's press to a button nearby. Keep the bubble or card that is really under the finger.
    const under = touch ? document.elementFromPoint(event.clientX, event.clientY)?.closest('.chat-bubble, .chat-message-attachment') ?? null : null;
    if (event.isPrimary) fingerOn.current = under;
    const target = under && !under.contains(event.target as Element) ? under : event.target as Element;
    const control = target.closest('button, a, input, textarea');
    const photo = control === photoTrigger.current ? photoTrigger.current : null;
    if (touch && !event.isPrimary) stopHold();
    if (photo && event.isPrimary) skipPhotoClick.current = false;
    const photoTouch = photo && touch ? (photoTap.current === undefined ? 'first' : 'second') : null;
    if (event.isPrimary) clearPhotoTap();
    if (!actionable || active || !event.isPrimary || event.pointerType === 'mouse'
      || (control && !photo) || !event.currentTarget.contains(target) || !target.closest('.chat-bubble, .chat-message-attachment')) return;
    stopHold();
    const history = event.currentTarget.closest('.chat-history');
    if (!history) return;
    if (photoTouch) skipPhotoClick.current = true;
    const { pointerId, clientX, clientY } = event;
    const timer = setTimeout(() => {
      stopHold();
      if (photo) skipPhotoClick.current = true;
      open('sheet', photo ?? more.current);
    }, 500);
    history.addEventListener('scroll', stopHold, { passive: true });
    gesture.current = { timer, history, pointerId, clientX, clientY, photoTouch };
  }

  // A tap on a message's text must not open the name above it or add the reaction below it.
  function ignoreStrayTap(event: MouseEvent<HTMLLIElement>) {
    const { pointerType } = event.nativeEvent as globalThis.PointerEvent;
    if (pointerType === 'touch' && fingerOn.current && !fingerOn.current.contains(event.target as Element)) {
      event.preventDefault();
      event.stopPropagation();
    }
    fingerOn.current = null;
  }

  function moveHold(event: PointerEvent<HTMLLIElement>) {
    const start = gesture.current;
    if (start?.pointerId === event.pointerId
      && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 10) stopHold();
  }

  function finishHold(event: PointerEvent<HTMLLIElement>) {
    const start = gesture.current;
    if (start?.pointerId !== event.pointerId) return;
    stopHold();
    if (start.photoTouch === 'first') {
      photoTap.current = setTimeout(() => {
        photoTap.current = undefined;
        setViewPhoto(true);
      }, 280);
    } else if (start.photoTouch === 'second' && !reactions?.some(reaction =>
      reaction.emoji === '❤️' && reaction.members.some(member => member.memberId === viewerId))) {
      void toggleReaction('❤️', false);
    }
  }

  function isBackdrop({ currentTarget, target, clientX, clientY }: MouseEvent<HTMLDialogElement>) {
    if (target !== currentTarget) return false;
    const { left, right, top, bottom } = currentTarget.getBoundingClientRect();
    return clientX < left || clientX > right || clientY < top || clientY > bottom;
  }

  function close() {
    if (pending) return;
    interaction.current++;
    dialog.current?.close();
    if (active === 'edit') setEdit(current => current?.id === id ? null : current);
    setAction(null);
  }

  function reply() {
    trigger.current = null;
    close();
    onReply(id);
  }

  // The group's name is the button. Its photo sits beside the last message, so a press there finds the name.
  function openGroupSender({ currentTarget }: MouseEvent<HTMLElement>) {
    let row = currentTarget.closest('li')?.previousElementSibling;
    let name = sender.current;
    while (!name && row) {
      name = row.querySelector<HTMLButtonElement>('.chat-sender');
      row = row.previousElementSibling;
    }
    if (name) onAuthor({ id: senderId, displayName, trigger: name });
  }

  async function copy() {
    if (pending) return;
    const started = interaction.current;
    setPending(true);
    try {
      await copyLink();
      if (interaction.current === started) close();
    } catch {
      if (interaction.current === started) setError('Could not copy the message link.');
    } finally {
      setPending(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const editing = active === 'edit';
    const body = edit?.text ?? '';
    if (pending || (editing && ((!body.trim() && !attachmentCard && !message.photoUrl) || body.length > maxMessageLength))) return;
    setPending(true);
    try {
      if (active === 'report') {
        await report(String(new FormData(event.currentTarget).get('reportReason') ?? ''));
      } else if (editing) await mutate(id, 'PATCH', { body });
      else await mutate(id, 'DELETE', recordReason ? { reason: reason.current?.value } : undefined);
      dialog.current?.close();
      setError('');
      if (editing) setEdit(current => current?.id === id ? null : current);
      setAction(null);
    } catch (error) {
      setError(requestError(error).message);
    } finally {
      setPending(false);
    }
  }

  async function toggleReaction(emoji: Emoji, selected: boolean, element?: HTMLButtonElement) {
    if (reactionPending || (blocked && !selected)) return;
    const started = interaction.current;
    chip.current = element === document.activeElement ? element : null;
    setPendingReaction(emoji);
    try {
      await reactToMessage(id, emoji, selected);
      setReactionError('');
      if (!element && interaction.current === started) setAction(null);
    } catch (error) {
      if (element && document.activeElement === element && interaction.current === started) open('picker', element);
      setReactionError(requestError(error).message);
    } finally {
      setPendingReaction(undefined);
    }
  }

  const sheet = active === 'sheet';
  const picking = sheet || active === 'picker';
  const viewing = active === 'reactions';
  const deleting = active === 'delete';
  const reporting = active === 'report';
  const groups = reactionOptions.flatMap(([emoji, label]) => {
    const reaction = reactions?.find(group => group.emoji === emoji);
    return reaction ? [{ ...reaction, label, selected: reaction.members.some(member => member.memberId === viewerId) }] : [];
  });
  const toolbar = actionable && <div className="chat-message-toolbar">
    <div className="chat-message-desktop-actions" hidden={active === 'edit'}>
      {!blocked && <Button ref={picker} variant="quiet" aria-label="Add reaction" title="Add reaction" aria-haspopup="dialog"
        onClick={event => open('picker', event.currentTarget)}><SmilePlus aria-hidden="true" /></Button>}
      {canReply && <Button variant="quiet" aria-label="Reply to message" title="Reply to message" disabled={sending}
        onClick={reply}><Reply aria-hidden="true" /></Button>}
      <Button ref={menu} variant="quiet" aria-label="Message actions" title="Message actions"
        aria-haspopup="dialog" onClick={event => open('sheet', event.currentTarget)}><Ellipsis aria-hidden="true" /></Button>
    </div>
  </div>;
  const startsOthers = !own && !grouped;
  const named = startsOthers && (global || celebration);
  const stamped = !startsOthers && Boolean((own && last) || message.editedAt || deletedAt);
  const details = `${displayName}. ${sentDetails(message)}`;
  const card = !deletedAt && attachmentCard;
  const hasBubble = Boolean(active === 'edit' || deletedAt || replyTo || body || message.photoUrl || poll);
  const mentionsViewer = !owned && global && actionable
    && message.mentions?.some(({ memberId }) => memberId === null || memberId === viewerId);
  const avatar = <Avatar displayName={displayName} photoUrl={photo} className={avatarTint(senderId)} lazy />;
  const cancel = (
    <Button ref={back} variant="quiet" disabled={pending} onClick={close}>
      {viewing ? 'Close' : 'Cancel'}
    </Button>
  );
  return (
    <li ref={rowRef} data-message-id={id} data-readable-id={!owned && actionable ? id : undefined} tabIndex={-1}
      className={`chat-message${own ? ' own-message' : ''}${grouped ? ' chat-message-grouped' : ''}${last ? ' chat-message-last' : ''}${actionable ? ' chat-message-actionable' : ''}${sheet ? ' chat-message-selected' : ''}${highlighted ? ' chat-message-highlighted' : ''}`}
      onPointerDown={startHold} onPointerMove={moveHold} onPointerUp={finishHold} onPointerCancel={stopHold} onClickCapture={ignoreStrayTap}
      onContextMenu={event => { if (gesture.current || sheet) event.preventDefault(); }}>
      <div ref={headingRow} className={startsOthers ? 'chat-message-heading' : 'chat-message-heading sr-only'}>
        {!named ? <span className="sr-only">{displayName}</span>
          : celebration ? <strong ref={systemSender} tabIndex={-1}>{displayName}</strong>
            : <button ref={sender} type="button" className="chat-sender" aria-haspopup="dialog"
              onClick={event => onAuthor({ id: senderId, displayName, trigger: event.currentTarget })}>{displayName}</button>}
        {startsOthers && <ChatMessageTime sent={message} />}
      </div>
      {last && !own && !celebration && (global
        ? <span className="chat-message-photo" onClick={openGroupSender}>{avatar}</span>
        : <button ref={sender} type="button" className="chat-message-photo" aria-label={`View ${displayName}’s profile`} aria-haspopup="dialog"
          onFocus={event => { focusedPhoto.current = event.currentTarget; }} onBlur={() => { focusedPhoto.current = null; }}
          onClick={event => onAuthor({ id: senderId, displayName, trigger: event.currentTarget })}>{avatar}</button>)}
      <div className="chat-message-content">
        {hasBubble && <div className={`chat-bubble${mentionsViewer ? ' chat-bubble-mention' : ''}`} title={details}>
          {actionable && replyTo && (replyTo.deleted ? (
            <div className="chat-quote"><ChatQuoteText quote={replyTo} /></div>
          ) : (
            <button type="button" className="chat-quote" aria-label={`Jump to message from ${replyTo.displayName}`}
              aria-describedby={quoteExcerpt} onClick={() => onJumpToReply(replyTo.id)}>
              <ChatQuoteText quote={replyTo} excerptId={quoteExcerpt} />
            </button>
          ))}
          {active === 'edit' && edit ? (
            <form className="chat-message-edit" data-release-editing onSubmit={submit} onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) close();
            }}>
              <textarea ref={editor} className="control" aria-label="Edit message" rows={3} maxLength={maxMessageLength}
                value={edit.text} readOnly={pending} onChange={event => setEdit({ id, text: event.target.value })} />
              {error && <div className="text-error" role="alert">{error}</div>}
              <div className="chat-message-form-actions">
                <Button variant="quiet" disabled={pending} onClick={close}>Cancel</Button>
                <Button type="submit" pending={pending} disabled={pending || (!edit.text.trim() && !message.photoUrl && !attachmentCard)}>Save</Button>
              </div>
            </form>
          ) : deletedAt ? <p className="chat-message-tombstone">Message Deleted</p>
            : celebration && !message.mentions?.length ? <p className="whitespace-pre-wrap">{body}</p>
              : <ChatMessageBody body={body} mentions={global ? message.mentions : undefined} onMention={onAuthor} />}
          {!deletedAt && message.photoUrl && <>
            <button ref={photoTrigger} type="button" className="chat-photo-button" aria-label="View photo" onClick={event => {
              // Pointer handlers own touch taps and can still receive a click after a hold.
              if (skipPhotoClick.current && event.detail > 0) return;
              setViewPhoto(true);
            }}>
              <img crossOrigin={isAndroid ? 'use-credentials' : undefined} src={urls.photo(message.photoUrl)} alt="Chat attachment" />
            </button>
            {viewPhoto && <PhotoViewer src={message.photoUrl} onClose={() => { setViewPhoto(false); requestAnimationFrame(() => photoTrigger.current?.focus({ preventScroll: true })); }} />}
          </>}
          {actionable && poll && <ChatPollCard poll={poll} blocked={blocked} owned={owned && canPost} onChange={optionId => changePoll(id, optionId)} />}
          {toolbar}
        </div>}
        {card && <div className="chat-message-attachment" title={details}>{card}{!hasBubble && toolbar}</div>}
      </div>
      {actionable && groups.length > 0 && (
        <div className="chat-reaction-chips" role="group" aria-label="Reactions">
          {groups.map(({ emoji, label, members, selected }) => (
            <button key={emoji} type="button" aria-label={`${label}, ${members.length} ${members.length === 1 ? 'reaction' : 'reactions'}`}
              title={members.map(member => member.displayName).join(', ')}
              data-pending={pendingReaction === emoji || undefined} aria-busy={pendingReaction === emoji || undefined}
              aria-pressed={selected} aria-disabled={reactionPending || (blocked && !selected) || undefined}
              onFocus={event => { chip.current = event.currentTarget; }}
              onClick={event => void toggleReaction(emoji, selected, event.currentTarget)}>
              <span aria-hidden="true">{emoji}</span> {members.length}
              {pendingReaction === emoji && <Spinner className="pending-spinner" />}
            </button>
          ))}
        </div>
      )}
      {reactionError && actionable && !picking && <div className="text-error" role="alert">{reactionError}</div>}
      <div className={stamped ? 'chat-message-footer chat-message-stamped' : 'chat-message-footer'}>
        {!startsOthers && <ChatMessageTime sent={message} showTime={own && last} />}
        {actionable && <Button ref={more} className="chat-message-more" variant="quiet" aria-label="Message actions" hidden={active === 'edit'}
          aria-haspopup="dialog" onClick={event => open('sheet', event.currentTarget)}><Ellipsis aria-hidden="true" /></Button>}
      </div>
      {(picking || viewing || deleting || reporting) && (
        <dialog ref={element => { dialog.current = element; viewportRef(reporting || (deleting && recordReason) ? element : null); }} className={`dialog chat-action-dialog${reporting || (deleting && recordReason) ? ' form-dialog' : ''}${sheet ? ' chat-action-sheet' : active === 'picker' ? ' chat-reaction-picker' : ''}`}
          role={deleting ? 'alertdialog' : 'dialog'} aria-labelledby={heading} aria-describedby={deleting || reporting ? excerpt : undefined}
          onCancel={event => { event.preventDefault(); close(); }}
          onPointerDown={event => { backdropPressed.current = isBackdrop(event); }}
          onPointerCancel={() => { backdropPressed.current = false; }}
          onClick={event => {
            // Releasing the long press can send a click to the newly opened backdrop.
            const clickedBackdrop = backdropPressed.current && isBackdrop(event);
            backdropPressed.current = false;
            if (clickedBackdrop) close();
          }}>
          {sheet ? <div className="chat-action-sheet-header">
            <h2 id={heading}>Message Actions</h2>
            <Button ref={back} variant="quiet" className="chat-action-sheet-close" aria-label="Close" title="Close" onClick={close}>
              <X aria-hidden="true" />
            </Button>
          </div> : <h2 id={heading}>{reporting ? 'Report Message' : deleting ? 'Delete message?' : viewing ? 'Reactions' : 'Add reaction'}</h2>}
          {picking && (
            <div className="chat-reaction-options" role="group" aria-label="Choose a reaction">
              {reactionOptions.map(([emoji, label]) => {
                const selected = groups.some(group => group.emoji === emoji && group.selected);
                return (
                  <button key={emoji} type="button" aria-label={label} aria-pressed={selected}
                    data-pending={pendingReaction === emoji || undefined} aria-busy={pendingReaction === emoji || undefined}
                    aria-disabled={reactionPending || (blocked && !selected) || undefined} onClick={() => void toggleReaction(emoji, selected)}>
                    <span aria-hidden="true">{emoji}</span>
                    {pendingReaction === emoji && <Spinner className="pending-spinner" />}
                  </button>
                );
              })}
            </div>
          )}
          {picking && reactionError && <div className="text-error" role="alert">{reactionError}</div>}
          {viewing && (groups.length ? (
            <ul className="chat-reaction-names">
              {groups.map(({ emoji, label, members }) => (
                <li key={emoji}>
                  <h3><span aria-hidden="true">{emoji}</span> {label}</h3>
                  <ul>{members.map(member => <li key={member.memberId}>{member.displayName}</li>)}</ul>
                </li>
              ))}
            </ul>
          ) : <p>No reactions yet.</p>)}
          {deleting && (
            <blockquote id={excerpt} className="chat-message-excerpt" dir="auto">
              {celebrationExcerpt(message, body.length > 160 ? `${limitText(body, 160).trimEnd()}…` : body)}
            </blockquote>
          )}
          {deleting && recordReason && <div className="mt-4"><ModerationReason inputRef={reason} /></div>}
          {error && <div className="text-error" role="alert">{error}</div>}
          {reporting ? (
            <form onSubmit={submit}>
              <p className="subtitle" id={excerpt}>{reportEvidence}</p>
              <label className="field mt-4">
                <span>Reason (optional)</span>
                <textarea className="control" name="reportReason" rows={3} maxLength={1000} disabled={pending} />
              </label>
              <div className="dialog-actions">
                {cancel}
                <Button type="submit" disabled={pending} pending={pending}>Submit Report</Button>
              </div>
            </form>
          ) : deleting ? (
            <form className="dialog-actions" onSubmit={submit}>
              {cancel}
              <Button variant="danger" type="submit" disabled={pending} pending={pending}>Delete message</Button>
            </form>
          ) : (
            <>
              {picking && groups.length > 0 && (
                <Button variant="quiet" className="chat-view-reactions" onClick={() => open('reactions')}>View reactions</Button>
              )}
              <div className="dialog-actions">
                {sheet && canReply && <Button variant="quiet" disabled={sending} onClick={reply}><Reply aria-hidden="true" />Reply</Button>}
                {sheet && canEdit && <Button variant="quiet" onClick={() => open('edit')}>
                  <Pencil aria-hidden="true" />Edit
                </Button>}
                {sheet && <Button variant="quiet" disabled={pending} pending={pending} onClick={copy}><Link2 aria-hidden="true" />Copy link</Button>}
                {sheet && !owned && <Button variant="quiet" onClick={() => open('report')}><Flag aria-hidden="true" />Report</Button>}
                {sheet && canDelete && <Button variant="danger-quiet" onClick={event => {
                  // The confirmation can replace this button during the click.
                  event.preventDefault();
                  open('delete');
                }}><Trash2 aria-hidden="true" />Delete</Button>}
                {!sheet && cancel}
              </div>
            </>
          )}
        </dialog>
      )}
    </li>
  );
}

function ChatLoading() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 1000);
    return () => clearTimeout(timer);
  }, []);

  return visible ? <Loading /> : null;
}


function editorText(editor: HTMLElement) {
  // A lone line break, which browsers leave after deleting, draws as an empty box.
  if (editor.innerText === '\n') return '';
  // Browsers leave an extra final line break to display the caret on an empty last line.
  return editor.innerText.replace(/\n\n$/, '\n');
}

function writeEditor(editor: HTMLElement, text: string) {
  editor.innerText = text.endsWith('\n') ? `${text}\n` : text;
}

function remainingCharacters(editor: HTMLElement) {
  return maxMessageLength - editorText(editor).length + (document.getSelection()?.toString().length ?? 0);
}

function limitText(text: string, length: number) {
  return text.slice(0, Math.max(0, length)).replace(/[\uD800-\uDBFF]$/, '');
}

function mentionAtCaret(editor: HTMLElement | null, selection = document.getSelection()) {
  if (!editor || document.activeElement !== editor || !selection?.isCollapsed
    || !selection.anchorNode || !editor.contains(selection.anchorNode)) return null;

  const { anchorNode, anchorOffset } = selection;
  const preceding = anchorNode instanceof Text ? anchorNode : anchorNode.childNodes[anchorOffset - 1];
  if (!(preceding instanceof Text)) return null;
  let first = preceding;
  let last = first;
  let caret = first === anchorNode ? anchorOffset : first.length;
  // Keep the range in the current text run. A line break separates tokens in the editor DOM.
  while (first.previousSibling instanceof Text) {
    first = first.previousSibling;
    caret += first.length;
  }
  const text = first.wholeText;
  const match = text.slice(0, caret).match(/(^|[\s([{'"‘“])@([\p{L}\p{M}\p{N}_-]*)$/u);
  if (!match) return null;
  const start = caret - match[2].length - 1;
  let end = caret + (text.slice(caret).match(/^[\p{L}\p{M}\p{N}_-]+/u)?.[0].length ?? 0);
  if (/^(@|\.[\p{L}\p{M}\p{N}])/u.test(text.slice(end))) return null;
  const next = text[end] ?? '';
  let separator = '';
  if (/^[\t\p{Zs}]$/u.test(next)) {
    separator = next;
    end++;
  } else if (!next) {
    while (last.nextSibling instanceof Text) last = last.nextSibling;
    if (!last.nextSibling && (last.parentNode === editor || !last.parentNode?.nextSibling)) separator = ' ';
  }
  return { first, start, end, caret, separator, query: match[2].normalize().toLowerCase() };
}

type MentionPicker = {
  mention: NonNullable<ReturnType<typeof mentionAtCaret>>;
  dismissed?: boolean;
  selectedHandle?: string;
};

function ChatComposer({ draft, setDraft, photo, removePhoto, send, sending, attachPhoto, preparingPhoto, error, crewChat, crewMembers, refreshCrew, isAdmin,
  editor, replyDraft, cancelReply, api, postComposerAction, touchKeyboard, placeholder }: {
  draft: string;
  setDraft: (draft: string) => void;
  photo: string | null;
  removePhoto: () => void;
  send: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  sending: boolean;
  attachPhoto: () => void;
  preparingPhoto: boolean;
  error: string;
  crewChat: boolean;
  crewMembers: CrewMember[] | null;
  refreshCrew: () => void;
  isAdmin: boolean;
  touchKeyboard: boolean;
  placeholder: string;
  editor: RefObject<HTMLDivElement>;
  replyDraft: ReplyQuote | null;
  cancelReply: () => void;
  api: ApiRequest;
  postComposerAction: CreatePoll & ShareAttachment;
}) {
  const label = useId();
  const composing = useRef(false);
  const popup = useRef<HTMLUListElement>(null);
  const [picker, setPicker] = useState<MentionPicker | null>(null);
  const options = useMemo(() => {
    if (!picker || picker.dismissed || sending) return [];
    const { query, start, end, separator } = picker.mention;
    const available = maxMessageLength - draft.length + end - start;
    const candidates = isAdmin
      ? [{ displayName: 'Everyone', mentionHandle: 'all' }, ...(crewMembers ?? [])]
      : crewMembers ?? [];
    return candidates.flatMap(({ displayName, mentionHandle }) => mentionHandle
      && mentionHandle.length + 1 + separator.length <= available
      && (displayName.normalize().toLowerCase().includes(query) || mentionHandle.toLowerCase().includes(query))
      ? [{ displayName, mentionHandle }] : []);
  }, [picker, sending, draft.length, crewMembers, isAdmin]);
  const active = options.length
    ? Math.max(0, options.findIndex(option => option.mentionHandle === picker?.selectedHandle))
    : -1;
  const highlightedHandle = options[active]?.mentionHandle;
  const listId = `${label}-mentions`;
  const { first: mentionNode, start: mentionStart } = picker?.mention ?? {};

  useEffect(() => {
    if (mentionNode) refreshCrew();
  }, [mentionNode, mentionStart, refreshCrew]);

  const refreshPicker = useCallback(() => {
    if (!crewChat || sending || composing.current) return;
    const mention = mentionAtCaret(editor.current);
    setPicker(previous => {
      if (!mention) return null;
      const last = previous?.mention;
      if (last && last.first === mention.first && last.start === mention.start && last.end === mention.end
        && last.caret === mention.caret && last.query === mention.query && last.separator === mention.separator) return previous;
      return { mention };
    });
  }, [crewChat, sending]);

  useEffect(() => {
    if (!crewChat) return;
    document.addEventListener('selectionchange', refreshPicker);
    return () => document.removeEventListener('selectionchange', refreshPicker);
  }, [crewChat, refreshPicker]);

  useLayoutEffect(() => {
    const list = popup.current;
    const field = list?.parentElement;
    const panel = field?.offsetParent;
    const form = field?.parentElement;
    if (!list || !field || !panel || !form) return;
    const fitList = () => {
      const option = list.children[active];
      if (!(option instanceof HTMLElement)) return;
      list.style.setProperty('--chat-mention-space', `${Math.max(0, field.offsetTop - 8)}px`);
      const bottom = option.offsetTop + option.offsetHeight;
      list.scrollTop = Math.max(Math.min(list.scrollTop, option.offsetTop), bottom - list.clientHeight);
    };
    fitList();
    const observer = new ResizeObserver(fitList);
    observer.observe(panel);
    observer.observe(form);
    return () => observer.disconnect();
  }, [active, options.length]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [choice, setChoice] = useState<'poll' | 'meetup' | null>(null);
  const actions = useRef<HTMLDivElement>(null);
  const actionsButton = useRef<HTMLButtonElement>(null);
  const actionsId = `${label}-actions`;

  useEffect(() => {
    if (!menuOpen) return;
    const closeOutside = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !actions.current?.contains(event.target)) setMenuOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [menuOpen]);

  function closeActions() {
    setMenuOpen(false);
    actionsButton.current?.focus({ preventScroll: true });
  }

  function closeChoice() {
    setChoice(null);
    actionsButton.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (editor.current && editorText(editor.current) !== draft) writeEditor(editor.current, draft);
  }, [draft]);

  function readDraft(node: HTMLElement) {
    const text = editorText(node);
    const limited = limitText(text, maxMessageLength);
    if (limited !== text) {
      writeEditor(node, limited);
      document.getSelection()?.collapse(node, node.childNodes.length);
    }
    setDraft(limited);
    refreshPicker();
  }

  const completeMention = useCallback((mentionHandle: string) => {
    const node = editor.current;
    const selection = document.getSelection();
    if (!node || !selection) return;
    const mention = mentionAtCaret(node, selection);
    if (!mention) return;
    const completed = `@${mentionHandle}${mention.separator}`;
    if (editorText(node).length - mention.end + mention.start + completed.length > maxMessageLength) return;
    const range = document.createRange();
    let start = mention.start;
    let length = mention.end - start;
    let text = mention.first;
    while (start >= text.length && text.nextSibling instanceof Text) {
      start -= text.length;
      text = text.nextSibling;
    }
    range.setStart(text, start);
    length += start;
    while (length > text.length && text.nextSibling instanceof Text) {
      length -= text.length;
      text = text.nextSibling;
    }
    range.setEnd(text, length);
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand('insertText', false, completed);
    const remaining = mentionAtCaret(node, selection);
    setPicker(remaining && { mention: remaining, dismissed: true });
  }, []);

  const onEnter = useCallback((node: HTMLElement, useSuggestion = true) => {
    if (useSuggestion && highlightedHandle) completeMention(highlightedHandle);
    else node.closest('form')?.requestSubmit();
  }, [completeMention, highlightedHandle]);

  useLayoutEffect(() => {
    const node = editor.current;
    if (!node) return;
    const beforeInput = (event: InputEvent) => {
      if (event.isComposing || composing.current) return;
      const paragraph = event.inputType === 'insertParagraph';
      if (paragraph && !touchKeyboard) {
        event.preventDefault();
        onEnter(node);
      } else {
        const length = event.data?.length ?? Number(paragraph || event.inputType === 'insertLineBreak');
        if (length > remainingCharacters(node)) event.preventDefault();
      }
    };
    node.addEventListener('beforeinput', beforeInput);
    return () => node.removeEventListener('beforeinput', beforeInput);
  }, [onEnter, touchKeyboard]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const unmodified = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    if (highlightedHandle && unmodified) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next = active + (event.key === 'ArrowDown' ? 1 : -1);
        const selectedHandle = options[(next + options.length) % options.length].mentionHandle;
        setPicker(current => current && { ...current, selectedHandle });
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        completeMention(highlightedHandle);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setPicker(current => current && { ...current, dismissed: true });
        return;
      }
    }
    if (!touchKeyboard && event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      onEnter(event.currentTarget, unmodified);
    }
  }

  const hasDraft = Boolean(draft.trim());
  return (<>
    <form className="chat-composer" data-release-editing={Boolean(hasDraft || photo || sending) || undefined} onSubmit={event => {
      if (composing.current || preparingPhoto) {
        event.preventDefault();
      } else {
        setPicker(null);
        send(event);
      }
    }}>
      {replyDraft && <div className="chat-reply-draft">
        <div className="chat-quote" role="status"><ChatQuoteText quote={replyDraft} composing /></div>
        <Button variant="quiet" aria-label="Cancel reply" title="Cancel reply" disabled={sending} onClick={cancelReply}>
          <X aria-hidden="true" />
        </Button>
      </div>}
      {photo && <div className="chat-photo-draft"><img src={photo} alt="Photo to send" /><Button variant="quiet" aria-label="Remove photo" title="Remove photo" disabled={sending} onClick={removePhoto}><X aria-hidden="true" /></Button></div>}
      <div className="chat-composer-box" onMouseDown={event => {
        // The rounded ends of the box also put the caret in the text.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        editor.current?.focus();
      }}>
        <div className="chat-composer-actions" ref={actions} onKeyDown={event => {
          if (!menuOpen || event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          closeActions();
        }} onBlur={event => {
          if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
        }}>
          <Button ref={actionsButton} variant="icon" className="chat-actions-button" aria-label="Chat actions" title="Chat actions" aria-expanded={menuOpen}
            aria-controls={menuOpen ? actionsId : undefined} pending={preparingPhoto} disabled={sending || preparingPhoto} onClick={() => setMenuOpen(!menuOpen)}>
            <Plus aria-hidden="true" />
          </Button>
          {menuOpen && <div id={actionsId} className="chat-composer-menu">
            <Button autoFocus variant="quiet" aria-haspopup="dialog" onClick={() => { closeActions(); setChoice('poll'); }}>
              <ChartNoAxesColumn aria-hidden="true" />Create Poll
            </Button>
            <Button variant="quiet" aria-haspopup="dialog" onClick={() => { closeActions(); setChoice('meetup'); }}>
              <CalendarDays aria-hidden="true" />Share a Meetup or Invite
            </Button>
            <Button variant="quiet" onClick={() => { closeActions(); attachPhoto(); }}>
              <ImagePlus aria-hidden="true" />Upload Image
            </Button>
          </div>}
        </div>
        <span id={`${label}-help`} className="sr-only">
          {crewChat
            && (touchKeyboard
              ? 'Type @ to find a crew member. Tap a suggestion to insert it. '
              : 'Type @ to find a crew member. Use the arrow keys to choose a suggestion and Tab or Enter to insert it. ')}
          {touchKeyboard
            ? 'Enter adds a line break. Use the Send button to send.'
            : `${crewChat ? 'Enter sends when suggestions are closed.' : 'Enter sends.'} Shift+Enter adds a line break.`}
        </span>
        <div ref={editor} className="control chat-editor" role="textbox" aria-label="Message"
          aria-describedby={`${label}-help`} aria-multiline="true" aria-readonly={sending}
          aria-placeholder={placeholder} data-placeholder={placeholder} data-empty={!draft || undefined}
          aria-autocomplete={crewChat ? 'list' : undefined}
          aria-controls={options.length ? listId : undefined}
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          contentEditable={sending ? 'false' : 'plaintext-only'}
          tabIndex={0} enterKeyHint={touchKeyboard ? 'enter' : 'send'}
          onFocus={refreshPicker}
          onBlur={() => setPicker(null)}
          onInput={event => {
            if (!composing.current) readDraft(event.currentTarget);
          }}
          onCompositionStart={event => {
            composing.current = true;
            setPicker(null);
            event.currentTarget.setAttribute('data-release-editing', '');
          }}
          onCompositionEnd={event => {
            composing.current = false;
            event.currentTarget.removeAttribute('data-release-editing');
            readDraft(event.currentTarget);
          }}
          onKeyDown={onKeyDown}
          onPaste={event => {
            event.preventDefault();
            const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
            const inserted = limitText(text, remainingCharacters(event.currentTarget));
            if (!inserted) return;
            // Inserting escaped text as a single edit preserves blank lines and undo history.
            const plain = document.createElement('div');
            plain.textContent = inserted;
            if (!document.execCommand('insertHTML', false, plain.innerHTML)) document.execCommand('insertText', false, inserted);
          }}
          onDrop={event => event.preventDefault()} />
        {options.length > 0 && (
          <ul ref={popup} id={listId} className="chat-mention-picker" role="listbox" aria-label="Mention suggestions">
            {options.map((option, index) => (
              <li key={option.mentionHandle} id={`${listId}-${index}`} role="option" aria-selected={index === active}
                onMouseDown={event => event.preventDefault()} onClick={() => completeMention(option.mentionHandle)}>
                <span>{option.displayName}</span>
                <span>@{option.mentionHandle}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Button type="submit" className="chat-send" aria-label="Send" title="Send" pending={sending}
        disabled={(!hasDraft && !photo) || sending || preparingPhoto}><ArrowUp aria-hidden="true" /></Button>
      {error && <p className="col-span-full text-error" role="alert">{error}</p>}
    </form>
    {choice === 'poll' && <ChatPollForm createPoll={postComposerAction} onClose={closeChoice} />}
    {choice === 'meetup' && <ChatMeetupPicker api={api} share={postComposerAction} onClose={closeChoice} />}
  </>);
}
