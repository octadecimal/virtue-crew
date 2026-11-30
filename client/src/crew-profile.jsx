import { Mail, MessageCircle, Phone } from 'lucide-react';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAction, useResource } from './api.js';
import { Feedback, Setting } from './ui.jsx';

const contactLabels = { phone: 'phone number', email: 'email address' };

export function useCrewProfile(id, api) {
  const resource = useResource(`/crew/${encodeURIComponent(id)}`, api);
  const { refresh } = resource;
  useEffect(() => {
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);
  return resource;
}

export function CrewContact({ person, directory }) {
  const phoneIcon = directory && <Phone className="crew-contact-icon" size={14} aria-hidden="true" />;
  const emailIcon = directory && <Mail className="crew-contact-icon" size={14} aria-hidden="true" />;
  return (
    <>
      {person.phone && (
        <a className="phone-link text-link" href={`tel:+1${person.phone.replace(/-/g, '')}`}>
          {phoneIcon}<span>{person.phone}</span>
        </a>
      )}
      {person.email && (
        <a className="email-link text-link" href={`mailto:${encodeURIComponent(person.email).replace('%40', '@')}`} title={directory ? person.email : undefined}>
          {emailIcon}<span>{person.email}</span>
        </a>
      )}
      {person.availableToChat && (
        <div className="chat-status">
          <span className="font-semibold text-success"><span className="dot" aria-hidden="true" />Available to call</span>
        </div>
      )}
    </>
  );
}

export function CrewProfileDetails({ person, heading: Heading = 'h2', api, viewerId, setMember, refresh, refreshing }) {
  return (
    <>
      {person.aboutMe && (
        <section className="panel mt-4">
          <Heading className="font-semibold">About Me</Heading>
          <p className="mt-2 whitespace-pre-wrap break-words">{person.aboutMe}</p>
        </section>
      )}
      {(person.phone || person.email || person.availableToChat) && (
        <section className="panel mt-4">
          <Heading className="font-semibold">Contact</Heading>
          <CrewContact person={person} />
        </section>
      )}
      {person.contactSharing && person.id !== viewerId && (
        <ContactSharing key={person.id} person={person} heading={Heading} api={api} viewerId={viewerId}
          setMember={setMember} refresh={refresh} refreshing={refreshing} />
      )}
    </>
  );
}

function ContactSharing({ person, heading: Heading, api, viewerId, setMember, refresh, refreshing }) {
  const save = useAction();
  return (
    <section className="panel mt-4">
      <Heading className="font-semibold">What I Share</Heading>
      {Object.entries(contactLabels).map(([field, label]) => {
        const shared = person.contactSharing[field];
        if (shared === undefined) return null;
        return <Setting key={field} title={`Share my ${label} with ${person.displayName}`}
          checked={shared} disabled={save.pending || refreshing}
          onCheckedChange={next => save.run(async () => {
            const updated = await api(`/me/contact-grants/${person.id}/${field}`, {
              method: 'PUT', body: { ownerId: viewerId, shared: next },
            });
            setMember(updated);
            refresh();
          })} />;
      })}
      {(save.pending || save.error) && <Feedback action={save} />}
    </section>
  );
}

export function PrivateMessage({ person, viewerId, onClick }) {
  if (person.id === viewerId) return null;
  return <Link to={`/chat/dm/${person.id}`} className="button primary mt-4 w-full" onClick={onClick}>
    <MessageCircle size={16} aria-hidden="true" />Send Private Message
  </Link>;
}
