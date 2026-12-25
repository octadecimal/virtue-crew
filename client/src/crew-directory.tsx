import { MessageCircle, Phone, Search } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import type { AppContext, CrewMember } from './app-types';
import { avatarTint } from './avatar-tint';
import { useRowHold } from './crew-hold';
import { matchesName, placeCrew } from './crew-list';
import { phoneHref } from './crew-profile';
import { useMinWidth, wideWindow } from './media-query';
import { Avatar, Button, Loading, RequestError } from './ui';

export const memberCount = (count: number) => `${count} ${count === 1 ? 'member' : 'members'}`;

export function CrewDirectory() {
  const { member, crew, focusContent } = useOutletContext<AppContext>();
  const { data, error, refresh } = crew;
  const [params, setParams] = useSearchParams();
  const onlyFree = params.get('show') === 'available';
  const [query, setQuery] = useState('');
  const wide = useMinWidth(wideWindow);
  const [placement, setPlacement] = useState(() => data ? placeCrew(data, member.id) : undefined);
  const { ref: rows, element: rowsElement, held, releases } = useRowHold();
  const focused = useRef<{ member: string; control: string }>();

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  useLayoutEffect(() => {
    if (!data) return;
    const active = document.activeElement as HTMLElement | null;
    let row = active && rowsElement.current?.contains(active) ? active.closest('li') : null;
    // The focused row's member has left. Move focus to the page before the row goes, which also ends the hold.
    if (row && !data.some(person => person.id === Number(row!.dataset.member))) {
      focusContent();
      row = null;
    }
    const inUse = held();
    focused.current = row ? { member: row.dataset.member!, control: active!.dataset.control! } : undefined;
    setPlacement(shown => placeCrew(data, member.id, inUse ? shown : undefined));
  }, [data, member.id, query, onlyFree, releases, held, rowsElement]);

  // A row that changes group is drawn again, so hand it back the focus it had.
  useLayoutEffect(() => {
    const last = focused.current;
    if (!last || document.activeElement !== document.body) return;
    const row = rowsElement.current?.querySelector(`li[data-member="${last.member}"]`);
    (row?.querySelector<HTMLElement>(`[data-control="${last.control}"]`) ?? row?.querySelector<HTMLElement>('a'))
      ?.focus({ preventScroll: true });
    focused.current = undefined;
  }, [placement, rowsElement]);

  const placed = placement?.ids.flatMap(id => placement.people.get(id) ?? []) ?? [];
  const free = placed.filter(person => placement!.free.has(person.id));
  const freeShown = free.filter(person => matchesName(person.displayName, query));
  const restShown = onlyFree ? []
    : placed.filter(person => !placement!.free.has(person.id) && matchesName(person.displayName, query));
  const shownCount = freeShown.length + restShown.length;
  const nobodyFree = Boolean(placement) && onlyFree && free.length === 0;
  const emptyMessage = nobodyFree ? 'Nobody is free to call right now.'
    : placement && shownCount === 0 ? `No ${onlyFree ? 'free ' : ''}members match “${query.trim()}”.` : '';

  // Read a count out only after the member searches or filters, not after a background refresh.
  const asked = `${onlyFree} ${query}`;
  const announced = useRef(asked);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    const result = emptyMessage || memberCount(shownCount);
    if (announced.current === asked) {
      // A refresh changed the result: drop the old words, which reads out nothing.
      setAnnouncement(said => said === result ? said : '');
    } else {
      announced.current = asked;
      setAnnouncement(result);
    }
  }, [placement]);

  function showOnlyFree(next: boolean) {
    if (next === onlyFree) return;
    setParams(current => {
      if (next) current.set('show', 'available');
      else current.delete('show');
      return current;
    });
  }

  if (error) return <RequestError onRetry={refresh}>{error}</RequestError>;
  if (!data) return <Loading />;
  if (data.length === 0) {
    return <p className="empty-state">No crew members to show yet. Members will appear here as they join.</p>;
  }

  return (
    <>
      <div className="crew-tools">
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
      </div>
      <p role="status" className="sr-only">{announcement}</p>
      {emptyMessage && <p className="empty-state">{emptyMessage}</p>}
      {nobodyFree && <Link to="/meetups/anyone-free/new" className="button primary mt-3">Anyone Free?</Link>}
      <div ref={rows} className="crew-columns">
        {freeShown.length > 0 && <>
          <h2 className="crew-group crew-group-free" id="crew-free"><span className="dot" aria-hidden="true" />Free to Call Now</h2>
          <ul className="crew-list crew-list-free" aria-labelledby="crew-free">
            {freeShown.map(person => <CrewRow key={person.id} person={person} viewerId={member.id} free column={wide} />)}
          </ul>
        </>}
        {restShown.length > 0 && <>
          <h2 className="crew-group" id="crew-everyone">Everyone</h2>
          <div className="crew-table">
            <ul className="crew-list" aria-labelledby="crew-everyone">
              {restShown.map(person => <CrewRow key={person.id} person={person} viewerId={member.id} column={wide} />)}
            </ul>
          </div>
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

export function CrewRow({ person, viewerId, free, column, compact }: {
  person: CrewMember; viewerId: number; free?: boolean;
  // In a column on the Crew page: initials are tinted, and a name cut short shows in full on hover.
  column?: boolean;
  // In Chat's details panel: initials are tinted, and there is one action, which is to message someone only when they share no number.
  compact?: boolean;
}) {
  const own = person.id === viewerId;
  const call = free && person.availableToChat && person.phone;
  return (
    <li className="crew-member" data-member={person.id}>
      <span className="relative">
        <Avatar displayName={person.displayName} photoUrl={person.photoUrl} lazy
          className={column || compact ? avatarTint(person.id) : undefined} />
        {free && person.availableToChat && <span className="crew-member-dot" aria-hidden="true" />}
      </span>
      <div className="crew-member-text">
        <p className="crew-member-name">
          <Link className="crew-member-link" to={`/crew/${person.id}`} data-control="profile"
            title={column ? person.displayName : undefined}>{person.displayName}</Link>
          {own && <span className="hint ml-1.5 font-normal">You</span>}
        </p>
        {free && <p className={`crew-member-detail${person.availableToChat ? ' crew-member-free' : ''}`}>
          {!person.availableToChat ? 'Not free right now' : person.phone ? 'Available to call' : 'Message to set up a call'}
        </p>}
      </div>
      {!own && !person.blocked && <span className="crew-member-actions">
        {call && <RowAction>
          <a className="button icon crew-action crew-call" href={phoneHref(call)} data-control="call"
            aria-label={`Call ${person.displayName}`} title="Call">
            <Phone size={19} aria-hidden="true" />
          </a>
        </RowAction>}
        {!(compact && call) && <RowAction>
          <Link className="button icon crew-action" to={`/chat/dm/${person.id}`} data-control="message"
            aria-label={`Message ${person.displayName}`} title="Message">
            <MessageCircle size={19} aria-hidden="true" />
          </Link>
        </RowAction>}
      </span>}
    </li>
  );
}

// Keeps focus in the row when a refresh takes this control away.
function RowAction({ children }: { children: ReactNode }) {
  const slot = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = slot.current!;
    return () => {
      if (!node.contains(document.activeElement)) return;
      node.closest('li')?.querySelector<HTMLElement>('[data-control="profile"]')?.focus({ preventScroll: true });
    };
  }, []);
  return <span ref={slot} className="contents">{children}</span>;
}
