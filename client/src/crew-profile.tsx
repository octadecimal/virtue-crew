import { Mail, MessageCircle, Phone } from 'lucide-react';
import { useEffect } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { useResource, type ApiRequest } from './api';
import type { CrewMember } from './app-types';

export function useCrewProfile(id: string | number | undefined, api: ApiRequest) {
  const resource = useResource<CrewMember>(`/crew/${encodeURIComponent(String(id))}`, api);
  const { refresh } = resource;
  useEffect(() => {
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);
  return resource;
}

export function CrewContact({ person, directory }: { person: CrewMember; directory?: boolean }) {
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

export function CrewProfileDetails({ person, heading: Heading = 'h2' }: { person: CrewMember; heading?: 'h2' | 'h3' }) {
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
    </>
  );
}

export function PrivateMessage({ person, viewerId, onClick }: { person: Pick<CrewMember, 'id'>; viewerId: number; onClick?: LinkProps['onClick'] }) {
  if (person.id === viewerId) return null;
  return <Link to={`/chat/dm/${person.id}`} className="button primary mt-4 w-full" onClick={onClick}>
    <MessageCircle size={16} aria-hidden="true" />Send Private Message
  </Link>;
}
