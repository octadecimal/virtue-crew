import { ArrowRight, Mail, MessageCircle, Phone, UserRound, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { requireJson, useAction, useResource } from './api';
import type { ApiRequest } from './api';
import type { AppContext, BlockState, CrewMember, Member, SetMember } from './app-types';
import { RemindToConnect } from './connection-reminders';
import { sobrietyDuration } from './time';
import { Avatar, Button, ConfirmAction, Feedback, Loading, RequestError, SaveToast, Setting, type useSaveToast } from './ui';

const contactLabels = [['phone', 'phone number'], ['email', 'email address']] as const;
const sobrietyDateFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'long' });
type ContactGrants = Partial<Record<typeof contactLabels[number][0], boolean>>;
type CrewProfile = CrewMember & { contactSharing?: ContactGrants };
type CrewProfileDetailsProps = Pick<AppContext, 'showSaveSuccess'> & {
  person: CrewProfile; heading?: 'h2' | 'h3'; api: ApiRequest; viewerId: number;
  setMember: SetMember; refresh: () => void; refreshing: boolean;
};

export function useCrewProfile(id: string | number | undefined, api: ApiRequest, updates: EventTarget) {
  const resource = useResource<CrewProfile>(`/crew/${encodeURIComponent(String(id))}`, api);
  const { refresh } = resource;
  useEffect(() => {
    const timer = setInterval(refresh, 30_000);
    updates.addEventListener('boundaries', refresh);
    updates.addEventListener('reconnect', refresh);
    return () => {
      clearInterval(timer);
      updates.removeEventListener('boundaries', refresh);
      updates.removeEventListener('reconnect', refresh);
    };
  }, [refresh, updates]);
  return resource;
}

export function CrewContact({ person, directory }: { person: CrewMember; directory?: boolean }) {
  const iconClass = directory ? 'crew-contact-icon' : 'shrink-0 text-muted';
  return (
    <>
      {person.phone && (
        <a className={directory ? 'phone-link text-link' : 'crew-profile-contact-link'} href={`tel:+1${person.phone.replace(/-/g, '')}`}>
          <Phone className={iconClass} size={14} aria-hidden="true" />
          <span>{!directory && <span className="crew-profile-contact-label">Phone</span>}{person.phone}</span>
        </a>
      )}
      {person.email && (
        <a className={directory ? 'email-link text-link' : 'crew-profile-contact-link'} href={`mailto:${encodeURIComponent(person.email).replace('%40', '@')}`} title={directory ? person.email : undefined}>
          <Mail className={iconClass} size={14} aria-hidden="true" />
          <span>{!directory && <span className="crew-profile-contact-label">Email</span>}{person.email}</span>
        </a>
      )}
      {person.availableToChat && (
        <div className={directory ? 'chat-status' : 'mt-2 text-xs text-success/85'}>
          <span className={directory ? 'font-semibold text-success' : undefined}><span className="dot" aria-hidden="true" />Available to call</span>
        </div>
      )}
    </>
  );
}

export function CrewProfileDetails({ person, heading: Heading = 'h2', api, viewerId, setMember, refresh, refreshing, showSaveSuccess }: CrewProfileDetailsProps) {
  return (
    <div className="crew-profile-details">
      {person.sobrietyDate && <SobrietyCard date={person.sobrietyDate} />}
      {person.aboutMe && (
        <section className="panel">
          <Heading className="font-semibold">About Me</Heading>
          <p className="mt-2 whitespace-pre-wrap break-words leading-[1.65]">{person.aboutMe}</p>
        </section>
      )}
      {(person.phone || person.email || person.availableToChat) && (
        <section className="panel">
          <Heading className="mb-2 font-semibold">Contact</Heading>
          <CrewContact person={person} />
        </section>
      )}
      {person.contactSharing && person.id !== viewerId && (
        <ContactSharing key={person.id} person={person} contactSharing={person.contactSharing} heading={Heading} api={api} viewerId={viewerId}
          setMember={setMember} refresh={refresh} refreshing={refreshing} showSaveSuccess={showSaveSuccess} />
      )}
      {person.id !== viewerId && <div className="flex flex-col items-start border-t border-border pt-4">
        <BlockMember peerId={person.id} state={person} viewerId={viewerId} api={api} refresh={refresh} showSaveSuccess={showSaveSuccess} />
      </div>}
    </div>
  );
}

function SobrietyCard({ date }: { date: string }) {
  const units = sobrietyDuration(date);
  const sinceDate = <>Sober since <time dateTime={date}>{sobrietyDateFormat.format(new Date(date))}</time></>;
  if (!units.length) return <p className="text-center">{sinceDate}</p>;

  return (
    <section className="panel">
      <ul className="my-3 grid auto-cols-fr grid-flow-col divide-x divide-border text-center">
        {units.map(([unit, value]) => (
          <li key={unit}>
            <span className="block text-[34px] font-semibold leading-none tabular-nums">{value}</span>
            <span className="mt-1 block text-xs text-muted">{unit}{value === 1 ? '' : 's'}</span>
          </li>
        ))}
      </ul>
      <p className="border-t border-border pt-3 text-center text-sm text-muted">{sinceDate}</p>
    </section>
  );
}

export function BlockMember({ peerId, state, viewerId, api, refresh, showSaveSuccess }: Pick<AppContext, 'showSaveSuccess'> & {
  peerId: number; state: BlockState; viewerId: number; api: ApiRequest; refresh: () => void;
}) {
  const action = useAction();
  const unblocking = state.blockedByYou;
  const label = unblocking ? 'Unblock' : 'Block';
  return <>
    <ConfirmAction title={unblocking ? 'Unblock Member?' : 'Block Member?'} action={action} confirmLabel={label} variant="crew-profile-block"
      description={unblocking
        ? 'Any contact details shared with Everyone become visible again when neither person has a block in place. Selected sharing removed by the block must be set up again.'
        : 'Neither of you will be able to send or edit private messages, add private reactions, or see each other’s contact details and call availability. Blocking removes selected contact sharing and any personal connection reminders between you, including their notes. You can still see your message history and each other’s posts in Crew Chat and Announcements.'}
      onConfirm={() => action.run(async () => {
        await api(`/me/blocks/${peerId}`, { method: unblocking ? 'DELETE' : 'PUT', body: { ownerId: viewerId } });
        refresh();
        showSaveSuccess(unblocking ? 'Member unblocked.' : 'Member blocked.');
      })}>{label}</ConfirmAction>
    <Feedback action={action} className="empty:sr-only" />
  </>;
}

function ContactSharing({ person, contactSharing, heading: Heading, api, viewerId, setMember, refresh, refreshing, showSaveSuccess }: CrewProfileDetailsProps & {
  contactSharing: ContactGrants; heading: NonNullable<CrewProfileDetailsProps['heading']>;
}) {
  const save = useAction();
  const [savingField, setSavingField] = useState<typeof contactLabels[number][0]>();
  return (
    <section className="panel crew-profile-sharing">
      <Heading className="mb-3 font-semibold">What I Share</Heading>
      {contactLabels.map(([field, label]) => {
        const shared = contactSharing[field];
        if (shared === undefined) return null;
        return <Setting key={field} title={`Share my ${label} with ${person.displayName}`}
          checked={shared} busy={save.pending || refreshing} pending={save.pending && savingField === field}
          onCheckedChange={next => save.run(async () => {
            setSavingField(field);
            const updated = requireJson(await api<Member>(`/me/contact-grants/${person.id}/${field}`, {
              method: 'PUT', body: { ownerId: viewerId, shared: next },
            }));
            setMember(updated);
            refresh();
            showSaveSuccess('Contact sharing saved.');
          })} />;
      })}
      {save.error && <Feedback action={save} />}
    </section>
  );
}

export function CrewProfileActions({ person, viewerId, api, showSaveSuccess, onMessage }: Pick<AppContext, 'showSaveSuccess'> & {
  person: Pick<CrewMember, 'id' | 'displayName' | 'blocked'>; viewerId: number; api: ApiRequest; onMessage?: LinkProps['onClick'];
}) {
  if (person.id === viewerId || person.blocked) return null;
  return <div className="crew-profile-actions">
    <Link to={`/chat/dm/${person.id}`} className="button primary" onClick={onMessage}>
      <MessageCircle size={16} aria-hidden="true" />Send Private Message
    </Link>
    <RemindToConnect person={person} viewerId={viewerId} api={api} showSaveSuccess={showSaveSuccess} />
  </div>;
}

export function CrewProfileDialog({ author, api, viewerId, peerId, setMember, updates, saveToast, onClose }: {
  author: Pick<CrewMember, 'id' | 'displayName'>; api: ApiRequest; viewerId: number; peerId?: string;
  setMember: SetMember; updates: EventTarget; saveToast: ReturnType<typeof useSaveToast>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const { data, error, errorStatus, refresh, refreshing } = useCrewProfile(author.id, api, updates);
  const profile = error ? null : data;
  const { notice, onDismiss, showSaveSuccess } = saveToast;

  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  return (
    <dialog className="dialog overscroll-contain !transform-none" ref={dialog} aria-labelledby={title} onClose={onClose}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
          event.currentTarget.close();
        }
      }}>
      <div className="flex items-start justify-between gap-2">
        <div className="member-heading min-h-11">
          <Avatar displayName={profile?.displayName ?? author.displayName} photoUrl={profile?.photoUrl} className="profile-avatar" />
          <h2 id={title} className="min-w-0 break-words text-lg">{profile?.displayName ?? author.displayName}</h2>
        </div>
        <Button variant="danger" className="size-[44px] shrink-0 p-0" aria-label="Close" onClick={() => dialog.current?.close()}>
          <X size={20} aria-hidden="true" />
        </Button>
      </div>
      {error && <RequestError onRetry={errorStatus === 404 ? undefined : refresh} pending={refreshing}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {profile && (
        <>
          <Link to={`/crew/${profile.id}`} className="button quiet mt-4 w-full hover:bg-secondary" onClick={() => dialog.current?.close()}>
            <UserRound size={16} aria-hidden="true" />
            View Full Profile
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
          <CrewProfileActions person={profile} viewerId={viewerId} api={api} showSaveSuccess={showSaveSuccess} onMessage={event => {
            if (String(profile.id) === peerId) event.preventDefault();
            dialog.current?.close();
          }} />
          <CrewProfileDetails person={profile} heading="h3" api={api} viewerId={viewerId} setMember={setMember}
            refresh={refresh} refreshing={refreshing} showSaveSuccess={showSaveSuccess} />
        </>
      )}
      <SaveToast notice={notice} onDismiss={onDismiss} />
    </dialog>
  );
}
