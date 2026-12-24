import { ChevronRight } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import type { AppContext } from './app-types';
import { CrewContact } from './crew-profile';
import { Avatar, Loading, RequestError } from './ui';

const memberCount = (count: number) => `${count} ${count === 1 ? 'member' : 'members'}`;

export function CrewDirectory() {
  const { member, crew } = useOutletContext<AppContext>();
  const { data, error, refresh } = crew;
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  return (
    <>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && !error && (data.length === 0
        ? <p className="empty-state">No crew members to show yet. Members will appear here as they join.</p>
        : (
        <>
          <div className="crew-summary">
            <strong><span className="dot" aria-hidden="true" />{data.filter((person) => person.availableToChat).length} available to call</strong>
            <span className="hint whitespace-nowrap">{memberCount(data.length)}</span>
          </div>
          <ul className="crew-directory">
            {data.map((person) => (
              <li className="panel crew-member" key={person.id}>
                <div className="member-heading">
                  <Avatar displayName={person.displayName} photoUrl={person.photoUrl} lazy />
                  <h2>
                    <Link className="crew-member-link" to={`/crew/${person.id}`}>{person.displayName}</Link>
                    {person.id === member.id && <span className="hint ml-1.5 font-normal">You</span>}
                  </h2>
                </div>
                <ChevronRight className="crew-member-chevron" size={18} aria-hidden="true" />
                <CrewContact person={person} directory />
              </li>
            ))}
          </ul>
          <p className="hint mt-4">A green badge means they’ve opted in and their shared free time includes now.</p>
          <footer className="footer">
            <strong>Shared with our invited crew only.</strong>
            <p>Members choose which contact details to share and whether to show when they’re available to call.</p>
          </footer>
        </>
      ))}
    </>
  );
}
