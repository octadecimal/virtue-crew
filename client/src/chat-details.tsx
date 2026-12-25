// The panel beside the messages on very wide windows. It loads only while it is on screen, and a failure stays in its own section.
import { Phone, User } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import type { HomeDashboard } from '../../server/src/home-types';
import { useResource, type ApiRequest } from './api';
import type { AppContext, CrewMember } from './app-types';
import { avatarTint } from './avatar-tint';
import { CallLink, freeNow, type ChatPeer } from './chat-conversations';
import type { ChatProfileTrigger } from './chat-message-body';
import { CrewRow, memberCount } from './crew-directory';
import { useCrewProfile } from './crew-profile';
import { asSummary, meetupKey, meetupPath, useFreeToCall, useHomeRefresh, useUpNext } from './home-meetups';
import { useMinWidth } from './media-query';
import { MeetupDateBlock } from './meetup-format';
import { meetupDay, meetupStatusChip, meetupTimeLine } from './meetup-status.ts';
import { useMeetupNow } from './meetups';
import { shortDate } from './time.ts';
import { Avatar, Button, Loading, RequestError } from './ui';

const panelWindow = 1600;
// In root font sizes, so larger text hides the panel sooner and the messages keep their room.
const panelPage = 84;
const upNextEvents = ['boundaries', 'reconnect'];
const upNextReplies: Record<string, string> = { Going: 'You’re going', Maybe: 'You might go' };

/** Whether the window and the Chat page both have room for the panel. */
export function useDetailsPanel(page: RefObject<HTMLElement>) {
  const wide = useMinWidth(panelWindow);
  const [room, setRoom] = useState(false);
  useLayoutEffect(() => {
    const node = page.current;
    if (!wide || !node) return;
    // A media query cannot see the root font size. The side rail follows it, so the page changes width with it.
    const measure = () => setRoom(node.clientWidth >= panelPage * parseFloat(getComputedStyle(document.documentElement).fontSize));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      observer.disconnect();
      setRoom(false);
    };
  }, [page, wide]);
  return wide && room;
}

export function ChatDetails({ verified, peer, crew, currentCrew, api, onViewProfile }: {
  /** Nothing shows until the session is confirmed, and everything then loads again. */
  verified: boolean;
  /** Only in a direct message. */
  peer?: ChatPeer;
  /** The last crew list that loaded: for names, photos, and the member count. */
  crew: CrewMember[] | null;
  /** The same list, missing while it is too old to show anyone as free. */
  currentCrew: CrewMember[] | null;
  api: ApiRequest;
  onViewProfile: (member: ChatProfileTrigger) => void;
}) {
  return (
    <aside className="chat-details" aria-label="Details">
      {verified && (!peer ? <SharedDetails crew={crew} currentCrew={currentCrew} />
        : peer.displayName && <PersonDetails key={peer.id} peer={peer} name={peer.displayName} api={api} onViewProfile={onViewProfile} />)}
    </aside>
  );
}

/** Moves focus to the page when what has it leaves with everything inside `content`. */
function useLeavingFocus<T extends HTMLElement = HTMLDivElement>() {
  const { focusContent } = useOutletContext<AppContext>();
  const content = useRef<T>(null);
  useLayoutEffect(() => {
    const node = content.current!;
    return () => { if (node.contains(document.activeElement)) focusContent(); };
  }, []);
  return content;
}

function SharedDetails({ crew, currentCrew }: { crew: CrewMember[] | null; currentCrew: CrewMember[] | null }) {
  const { member } = useOutletContext<AppContext>();
  const others = crew?.filter(person => person.id !== member.id && !person.blocked) ?? [];
  const faces = [...others.filter(person => person.photoUrl), ...others.filter(person => !person.photoUrl)].slice(0, 3);
  return (
    <div ref={useLeavingFocus()}>
      <FreeNow currentCrew={currentCrew} />
      <UpNext />
      {crew && <section aria-labelledby="chat-details-members">
        <h2 id="chat-details-members">In This Chat</h2>
        <Link to="/crew" className="chat-details-row">
          {faces.length > 0 && <span className="chat-details-faces">
            {faces.map(person => <Avatar key={person.id} displayName={person.displayName} photoUrl={person.photoUrl} className={avatarTint(person.id)} />)}
          </span>}
          <span className="chat-details-text">
            <strong>{memberCount(crew.length)}</strong>{' '}
            <span>See the Crew</span>
          </span>
        </Link>
      </section>}
    </div>
  );
}

function FreeNow({ currentCrew }: { currentCrew: CrewMember[] | null }) {
  const { crew } = useOutletContext<AppContext>();
  const { ref, free } = useFreeToCall(currentCrew);
  if (crew.error) return <section aria-labelledby="chat-details-free">
    <h2 id="chat-details-free">Free to Call Now</h2>
    <RequestError onRetry={crew.refresh} pending={crew.refreshing}>{crew.error}</RequestError>
  </section>;
  return free.length > 0 && <section aria-labelledby="chat-details-free" ref={ref}>
    <h2 id="chat-details-free" className="chat-details-free">Free to Call Now</h2>
    <FreeRows people={free} />
  </section>;
}

/** Apart from the section, because an error or a list that is too old takes all the rows away at once. */
function FreeRows({ people }: { people: CrewMember[] }) {
  const { member } = useOutletContext<AppContext>();
  return <ul className="crew-list" aria-labelledby="chat-details-free" ref={useLeavingFocus<HTMLUListElement>()}>
    {people.map(person => <CrewRow key={person.id} person={person} viewerId={member.id} free compact />)}
  </ul>;
}

function UpNext() {
  const { member, chat } = useOutletContext<AppContext>();
  const { data, error, refresh, refreshing } = useResource<HomeDashboard>('/home', chat.chatApi);
  useHomeRefresh(refresh, data, upNextEvents);
  const { ref, rows } = useUpNext(data);
  const now = useMeetupNow(useMemo(() => rows.map(asSummary), [rows]));
  if (!data && !error) return <Loading />;
  if (!rows.length && !error) return null;
  return <section aria-labelledby="chat-details-next" ref={ref}>
    <h2 id="chat-details-next">Up Next</h2>
    {rows.length > 0 && <ul className="chat-details-list">
      {rows.map(row => {
        const meetup = asSummary(row);
        const { label } = meetupStatusChip(meetup, now, member.id);
        return <li key={meetupKey(row)}>
          <Link to={meetupPath(row)} className="chat-details-row">
            <MeetupDateBlock day={meetupDay(meetup)} />
            <span className="chat-details-text">
              <strong>{row.title}</strong>{' '}
              <span>{meetupTimeLine(meetup, { now, brief: true })} · {upNextReplies[label] ?? label}</span>
            </span>
          </Link>
        </li>;
      })}
    </ul>}
    {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
  </section>;
}

/** The person in a direct message. Keyed by that person, so nothing here is ever about the one before. */
function PersonDetails({ peer, name, api, onViewProfile }: {
  peer: ChatPeer; name: string; api: ApiRequest; onViewProfile: (member: ChatProfileTrigger) => void;
}) {
  const { chat } = useOutletContext<AppContext>();
  const { data, error, errorStatus, refresh, refreshing } = useCrewProfile(peer.id, api, chat.updates);
  const profile = error ? null : data;
  const profileButton = useRef<HTMLButtonElement>(null);
  return (
    <div className="chat-details-person" ref={useLeavingFocus()}>
      <span className="chat-details-photo">
        <Avatar displayName={name} photoUrl={peer.photoUrl} className={avatarTint(peer.id)} />
        {peer.free && <span className="chat-free-dot" aria-hidden="true" />}
      </span>
      <h2>{name}</h2>
      {peer.free && <p className="chat-details-free">{freeNow}</p>}
      {profile?.aboutMe && <p className="chat-details-about">{profile.aboutMe}</p>}
      {profile?.sobrietyDate && <p className="chat-details-about">
        Sober since <time dateTime={profile.sobrietyDate}>{shortDate(profile.sobrietyDate)}</time>
      </p>}
      {error && <RequestError onRetry={errorStatus === 404 ? undefined : refresh} pending={refreshing}>{error}</RequestError>}
      {/* The actions wait for the text above them, so they do not move from under a pointer. */}
      {!data && !error ? <Loading /> : <div className="chat-details-actions">
        {peer.free && peer.phone && <CallLink name={name} phone={peer.phone} fallback={profileButton} className="button primary">
          <Phone aria-hidden="true" />Call
        </CallLink>}
        <Button ref={profileButton} variant="quiet" className="chat-details-profile" aria-haspopup="dialog"
          onClick={event => onViewProfile({ id: peer.id, displayName: name, trigger: event.currentTarget })}>
          <User aria-hidden="true" />Profile
        </Button>
      </div>}
    </div>
  );
}
