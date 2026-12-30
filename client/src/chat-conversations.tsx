import { Megaphone, Phone, SquarePen, User, Users, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import type { CrewMember } from './app-types';
import { avatarTint } from './avatar-tint';
import { ChatMessagePreview, type ChatProfileTrigger } from './chat-message-body';
import { memberCount } from './crew-directory';
import { phoneHref } from './crew-profile';
import { clockTime, shortDate } from './time.ts';
import { Avatar, Button } from './ui';

export type ChatSummary = {
  unreadCount: number; firstUnreadId: number | null; lastMessage: string | null; lastMessageAt: number | null;
  lastMessageIsCelebration?: true;
  lastMessageHasCelebrationMarkdown?: true;
};
export type Conversation = { memberId: number; displayName: string } & Partial<ChatSummary>;
export type ChatOverview = {
  crew: ChatSummary; announcements: ChatSummary; direct: Conversation[]; order: ('crew' | 'announcements' | number)[];
};

export const freeNow = 'Free to call now';

export function unreadLabel(count: number) {
  return `${count} unread message${count === 1 ? '' : 's'}`;
}

/** A member's photo, or the icon of a shared conversation, with a green dot for someone free to call. */
function ConversationPhoto({ children, free }: { children: ReactNode; free?: boolean }) {
  return <span className="chat-conversation-photo">{children}{free && <span className="chat-free-dot" aria-hidden="true" />}</span>;
}

function SharedIcon({ announcement }: { announcement?: boolean }) {
  const Icon = announcement ? Megaphone : Users;
  return <span className="avatar chat-shared-icon" aria-hidden="true"><Icon /></span>;
}

/**
 * The list of conversations: a column beside the messages from 1024px, and a row above them below that.
 * It is one set of elements at every width, so focus and an open New Message dialog survive a turned tablet.
 */
export function ChatConversations({ wide, verified, overview, drafts, current, photos, free, onNewMessage, onCloseChat }: {
  wide: boolean;
  verified: boolean;
  overview: ChatOverview | null;
  /** People with only an unsent message, or no messages yet. */
  drafts: CrewMember[];
  /** The open conversation: `crew`, `announcements`, or a member's id. */
  current: string;
  photos: ReadonlyMap<number, string | null>;
  free: ReadonlySet<number>;
  onNewMessage: () => void;
  onCloseChat: (member: ChatProfileTrigger) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  const threads = new Map(overview?.direct.map(thread => [thread.memberId, thread]));
  // The server orders every conversation by activity. The two shared ones stay above the direct messages.
  const direct = overview?.order.flatMap(key => typeof key === 'number' ? threads.get(key) ?? [] : []) ?? [];
  const place = direct.some(thread => String(thread.memberId) === current) ? 'direct'
    : drafts.some(person => String(person.id) === current) ? 'draft' : '';

  useLayoutEffect(() => {
    nav.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current, place, verified, wide]);

  const member = (id: number, displayName: string, summary?: Partial<ChatSummary>) => {
    const closeLabel = `Close chat with ${displayName}`;
    return <div className="chat-direct-row" key={id}>
      <ConversationLink to={`/chat/dm/${id}`} name={displayName} summary={summary} free={free.has(id)}
        photo={<Avatar displayName={displayName} photoUrl={photos.get(id)} className={avatarTint(id)} lazy />} />
      {wide && <Button variant="chat-round" className="chat-direct-close" aria-label={closeLabel} title={closeLabel}
        aria-haspopup="dialog" onClick={event => onCloseChat({ id, displayName, trigger: event.currentTarget })}>
        <X aria-hidden="true" />
      </Button>}
    </div>;
  };

  return (
    <div className="chat-conversation-strip">
      {wide && <h1>Chat</h1>}
      {verified && <Button className="chat-new-message" variant="chat-round" aria-haspopup="dialog" aria-label="New Message"
        title="New Message" onClick={onNewMessage}><SquarePen aria-hidden="true" /></Button>}
      <nav className="chat-conversations" aria-label="Conversations" ref={nav}>
        <ConversationLink to="/chat" name="Crew Chat" summary={overview?.crew} photo={<SharedIcon />} />
        <ConversationLink to="/chat/announcements" name="Announcements" summary={overview?.announcements} photo={<SharedIcon announcement />} />
        {wide && direct.length + drafts.length > 0 && <h2 className="chat-conversation-label">Direct Messages</h2>}
        {direct.map(thread => member(thread.memberId, thread.displayName, thread))}
        {drafts.map(person => member(person.id, person.displayName))}
      </nav>
    </div>
  );
}

function ConversationLink({ to, name, summary, photo, free }: {
  to: string; name: string; summary?: Partial<ChatSummary>; photo: ReactNode; free?: boolean;
}) {
  const unread = summary?.unreadCount ?? 0;
  const label = useId();
  const stamp = summary?.lastMessageAt;
  // The link has a name of its own, so its contents are not read. Everything else about it goes here.
  const description = unread > 0 ? `${unreadLabel(unread)}${free ? `, ${freeNow.toLowerCase()}` : ''}` : free ? freeNow : '';
  return (
    <NavLink to={to} end aria-label={name} aria-describedby={description ? label : undefined}
      className={unread > 0 ? 'chat-conversation-unread' : undefined}>
      <ConversationPhoto free={free}>{photo}</ConversationPhoto>
      <span className="chat-conversation-text">
        <span className="chat-conversation-name">{name}</span>
        {summary?.lastMessage && <ChatMessagePreview body={summary.lastMessage}
          literal={summary.lastMessageIsCelebration && !summary.lastMessageHasCelebrationMarkdown} />}
      </span>
      <span className="chat-conversation-meta">
        {stamp != null && <time dateTime={new Date(stamp).toISOString()}>{conversationTime(stamp)}</time>}
        {unread > 0 && <span className="chat-unread-badge" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
      </span>
      {/* Not drawn, so it cannot widen the row of conversations. */}
      {description && <span id={label} hidden>{description}</span>}
    </NavLink>
  );
}

function conversationTime(stamp: number) {
  const date = new Date(stamp);
  return date.toDateString() === new Date().toDateString()
    ? clockTime(date)
    : shortDate(date);
}

/** The peer of a direct message. The name is missing until it is known. */
export type ChatPeer = { id: number; displayName?: string; photoUrl?: string | null; free: boolean; phone?: string | null };

/** Names the open conversation and shows its actions. */
export function ChatHeader({ title, peer, announcement, members, free, onViewProfile, onCloseChat }: {
  /** Missing while nobody has been confirmed as signed in, or the name is still loading. */
  title?: string;
  /** Only in a direct message. */
  peer?: ChatPeer;
  announcement: boolean;
  /** How many members the Crew page lists, and how many can be called. Missing until the list has loaded. */
  members?: number;
  free: number;
  onViewProfile: (member: ChatProfileTrigger) => void;
  onCloseChat: (member: ChatProfileTrigger) => void;
}) {
  const profile = useRef<HTMLButtonElement>(null);
  const peerName = peer?.displayName;
  const detail = peer ? peer.free && freeNow
    : announcement ? 'Posts from the Operator'
      : members !== undefined && `${memberCount(members)}${free ? ` · ${free} ${freeNow.toLowerCase()}` : ''}`;
  return (
    <header className="chat-header">
      {title && (!peer || peer.displayName) && <ConversationPhoto free={peer?.free}>
        {peer?.displayName ? <Avatar key={peer.id} displayName={peer.displayName} photoUrl={peer.photoUrl} className={avatarTint(peer.id)} />
          : <SharedIcon announcement={announcement} />}
      </ConversationPhoto>}
      <div className="chat-header-text">
        {title && <h2>{title}</h2>}
        {title && detail && <p className={peer ? 'chat-header-free' : undefined}>{detail}</p>}
      </div>
      <div className="chat-header-actions">
        {peer?.displayName && peer.free && peer.phone && <CallLink name={peer.displayName} phone={peer.phone} fallback={profile} className="button chat-round chat-header-call">
          <Phone aria-hidden="true" />
        </CallLink>}
        {peer && (!title || peer.displayName) && <Button ref={profile} variant="chat-round" aria-label="View Profile" title="View Profile"
          aria-haspopup="dialog" aria-disabled={!peer.displayName || undefined} onClick={event => {
            if (peer.displayName) onViewProfile({ id: peer.id, displayName: peer.displayName, trigger: event.currentTarget });
          }}><User aria-hidden="true" /></Button>}
        {peer && peerName && <Button variant="chat-round" aria-label="Close chat" title="Close chat" aria-haspopup="dialog"
          onClick={event => onCloseChat({ id: peer.id, displayName: peerName, trigger: event.currentTarget })}>
          <X aria-hidden="true" />
        </Button>}
        {!peer && !announcement && <Link to="/crew" className="button chat-round" aria-label="See the Crew" title="See the Crew">
          <Users aria-hidden="true" />
        </Link>}
      </div>
    </header>
  );
}

export function CallLink({ name, phone, fallback, className, children }: {
  name: string; phone: string; fallback: { readonly current: HTMLElement | null }; className: string; children: ReactNode;
}) {
  const link = useRef<HTMLAnchorElement>(null);
  // A refresh can take the button away while it has focus. The one beside it takes over.
  useLayoutEffect(() => {
    const node = link.current;
    return () => { if (node && node === document.activeElement) fallback.current?.focus({ preventScroll: true }); };
  }, [fallback]);
  return <a ref={link} className={className} href={phoneHref(phone)} aria-label={`Call ${name}`} title={`Call ${name}`}>{children}</a>;
}
