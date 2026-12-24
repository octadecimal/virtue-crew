import { MessageCircle, Phone, Search } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import type { AppContext, CrewMember } from './app-types';
import { matchesName, placeCrew, type CrewPlacement } from './crew-list';
import { phoneHref } from './crew-profile';
import { Avatar, Button, Loading, RequestError } from './ui';

const memberCount = (count: number) => `${count} ${count === 1 ? 'member' : 'members'}`;

export function CrewDirectory() {
  const { member, crew } = useOutletContext<AppContext>();
  const { data, error, refresh } = crew;
  const [params, setParams] = useSearchParams();
  const onlyFree = params.get('show') === 'available';
  const [query, setQuery] = useState('');
  const [placement, setPlacement] = useState<CrewPlacement>();
  const lists = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  useLayoutEffect(() => {
    if (!data) return;
    const inUse = pressed.current || Boolean(lists.current?.contains(document.activeElement));
    setPlacement(shown => placeCrew(data, member.id, inUse ? shown : undefined));
  }, [data, member.id, query, onlyFree]);

  function showOnlyFree(next: boolean) {
    if (next === onlyFree) return;
    setParams(current => {
      if (next) current.set('show', 'available');
      else current.delete('show');
      return current;
    });
  }

  const release = () => { pressed.current = false; };

  if (error) return <RequestError onRetry={refresh}>{error}</RequestError>;
  if (!data) return <Loading />;
  if (data.length === 0) {
    return <p className="empty-state">No crew members to show yet. Members will appear here as they join.</p>;
  }

  const people = new Map(data.map(person => [person.id, person]));
  const placed = (placement?.ids ?? []).flatMap(id => people.get(id) ?? []);
  const free = placed.filter(person => placement!.free.has(person.id));
  const freeShown = free.filter(person => matchesName(person.displayName, query));
  const restShown = onlyFree ? []
    : placed.filter(person => !placement!.free.has(person.id) && matchesName(person.displayName, query));
  const shownCount = freeShown.length + restShown.length;
  const nobodyFree = Boolean(placement) && onlyFree && free.length === 0;
  const emptyMessage = nobodyFree ? 'Nobody is free to call right now.'
    : placement && shownCount === 0 ? `No ${onlyFree ? 'free ' : ''}members match “${query.trim()}”.` : '';

  return (
    <>
      <div className="crew-search">
        <Search size={18} aria-hidden="true" />
        <input type="search" className="control" aria-label="Search the Crew" placeholder="Search the Crew"
          value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <div className="crew-filters" role="group" aria-label="Show">
        <Button variant="quiet" aria-pressed={!onlyFree} onClick={() => showOnlyFree(false)}>
          Everyone · {data.length}
        </Button>
        <Button variant="quiet" aria-pressed={onlyFree} onClick={() => showOnlyFree(true)}>
          Free to Call <span className="crew-filter-count">
            {data.filter(person => person.availableToChat && person.id !== member.id).length}
          </span>
        </Button>
      </div>
      <div role="status">
        {emptyMessage
          ? <p className="empty-state">{emptyMessage}</p>
          : <span className="sr-only">{memberCount(shownCount)}</span>}
      </div>
      {nobodyFree && <Link to="/meetups/anyone-free/new" className="button primary mt-3">Anyone Free?</Link>}
      <div ref={lists}
        onPointerDown={event => {
          if (event.pointerType !== 'mouse') return;
          pressed.current = true;
          window.addEventListener('pointerup', release, { once: true });
        }}
        onTouchStart={() => { pressed.current = true; }}
        onTouchEnd={event => { pressed.current = event.touches.length > 0; }}
        onTouchCancel={event => { pressed.current = event.touches.length > 0; }}>
        {freeShown.length > 0 && <>
          <h2 className="crew-group crew-group-free" id="crew-free"><span className="dot" aria-hidden="true" />Free to Call Now</h2>
          <ul className="crew-list" aria-labelledby="crew-free">
            {freeShown.map(person => <CrewRow key={person.id} person={person} viewerId={member.id} free />)}
          </ul>
        </>}
        {restShown.length > 0 && <>
          <h2 className="crew-group" id="crew-everyone">Everyone</h2>
          <ul className="crew-list" aria-labelledby="crew-everyone">
            {restShown.map(person => <CrewRow key={person.id} person={person} viewerId={member.id} />)}
          </ul>
        </>}
      </div>
      <p className="hint mt-4">A green dot means they’ve opted in and their shared free time includes now.</p>
      <footer className="footer">
        <strong>Shared with our invited crew only.</strong>
        <p>Members choose which contact details to share and whether to show when they’re available to call.</p>
      </footer>
    </>
  );
}

function CrewRow({ person, viewerId, free }: { person: CrewMember; viewerId: number; free?: boolean }) {
  const own = person.id === viewerId;
  return (
    <li className="crew-member">
      <span className="relative">
        <Avatar displayName={person.displayName} photoUrl={person.photoUrl} lazy />
        {free && person.availableToChat && <span className="crew-member-dot" aria-hidden="true" />}
      </span>
      <div className="crew-member-text">
        <p className="crew-member-name">
          <Link className="crew-member-link" to={`/crew/${person.id}`}>{person.displayName}</Link>
          {own && <span className="hint ml-1.5 font-normal">You</span>}
        </p>
        {free && <p className="crew-member-detail">
          {!person.availableToChat ? 'Not free right now' : person.phone ? 'Available to call' : 'Message to set up a call'}
        </p>}
      </div>
      {!own && !person.blocked && <span className="crew-member-actions">
        {free && person.phone && <a className="button icon crew-action crew-call" href={phoneHref(person.phone)}
          aria-label={`Call ${person.displayName}`} title="Call">
          <Phone size={19} aria-hidden="true" />
        </a>}
        <Link className="button icon crew-action" to={`/chat/dm/${person.id}`}
          aria-label={`Message ${person.displayName}`} title="Message">
          <MessageCircle size={19} aria-hidden="true" />
        </Link>
      </span>}
    </li>
  );
}
