import { Mail, MessageCircle, Phone } from 'lucide-react';
import { useEffect } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { requireJson, useAction, useResource } from './api';
import type { ApiRequest } from './api';
import type { CrewMember, Member, SetMember } from './app-types';
import { Feedback, Setting } from './ui';

const contactLabels = [['phone', 'phone number'], ['email', 'email address']] as const;
type ContactGrants = Partial<Record<typeof contactLabels[number][0], boolean>>;
type CrewProfile = CrewMember & { contactSharing?: ContactGrants };
type CrewProfileDetailsProps = {
  person: CrewProfile; heading?: 'h2' | 'h3'; api: ApiRequest; viewerId: number;
  setMember: SetMember; refresh: () => void; refreshing: boolean;
};

export function useCrewProfile(id: string | number | undefined, api: ApiRequest) {
  const resource = useResource<CrewProfile>(`/crew/${encodeURIComponent(String(id))}`, api);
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

export function CrewProfileDetails({ person, heading: Heading = 'h2', api, viewerId, setMember, refresh, refreshing }: CrewProfileDetailsProps) {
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
        <ContactSharing key={person.id} person={person} contactSharing={person.contactSharing} heading={Heading} api={api} viewerId={viewerId}
          setMember={setMember} refresh={refresh} refreshing={refreshing} />
      )}
    </>
  );
}

function ContactSharing({ person, contactSharing, heading: Heading, api, viewerId, setMember, refresh, refreshing }: CrewProfileDetailsProps & {
  contactSharing: ContactGrants; heading: NonNullable<CrewProfileDetailsProps['heading']>;
}) {
  const save = useAction();
  return (
    <section className="panel mt-4">
      <Heading className="font-semibold">What I Share</Heading>
      {contactLabels.map(([field, label]) => {
        const shared = contactSharing[field];
        if (shared === undefined) return null;
        return <Setting key={field} title={`Share my ${label} with ${person.displayName}`}
          checked={shared} busy={save.pending || refreshing}
          onCheckedChange={next => save.run(async () => {
            const updated = requireJson(await api<Member>(`/me/contact-grants/${person.id}/${field}`, {
              method: 'PUT', body: { ownerId: viewerId, shared: next },
            }));
            setMember(updated);
            refresh();
          })} />;
      })}
      {(save.pending || save.error) && <Feedback action={save} />}
    </section>
  );
}

export function PrivateMessage({ person, viewerId, onClick }: { person: Pick<CrewMember, 'id'>; viewerId: number; onClick?: LinkProps['onClick'] }) {
  if (person.id === viewerId) return null;
  return <Link to={`/chat/dm/${person.id}`} className="button primary mt-4 w-full" onClick={onClick}>
    <MessageCircle size={16} aria-hidden="true" />Send Private Message
  </Link>;
}
