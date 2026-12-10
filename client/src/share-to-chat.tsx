import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useOutletContext } from 'react-router-dom';
import { newClientId, useAction } from './api';
import type { AppContext } from './app-types';
import { useDialogViewport } from './dialog-viewport';
import { Button, Field, Loading, RequestError } from './ui';

export type ChatAttachment = { meetupId: number; quickInviteId?: never; meetupPhotoId?: never }
  | { quickInviteId: number; meetupId?: never; meetupPhotoId?: never }
  | { meetupPhotoId: number; meetupId?: never; quickInviteId?: never };

export function ShareToChatDialog({ attachment, onClose }: { attachment: ChatAttachment | (() => Promise<ChatAttachment>); onClose: () => void }) {
  const { api, member, crew, showSaveSuccess } = useOutletContext<AppContext>();
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement | null>(null);
  const viewportRef = useDialogViewport();
  const heading = useId();
  const action = useAction();
  const [destination, setDestination] = useState('crew');
  const attempts = useRef(new Map<string, string>());
  const recipients = crew.error ? [] : (crew.data ?? []).filter(person => person.id !== member.id && !person.blocked);
  const peer = recipients.find(person => String(person.id) === destination);
  const conversation = destination === 'crew' || (destination === 'announcements' && member.isOperator)
    ? destination : peer ? `dm/${peer.id}` : null;

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!conversation) return;
    action.run(async () => {
      const clientId = attempts.current.get(conversation) ?? newClientId();
      attempts.current.set(conversation, clientId);
      const item = typeof attachment === 'function' ? await attachment() : attachment;
      await api(`/chat/${conversation}/messages`, {
        method: 'POST', body: { ...item, clientId }, headers: { 'X-Chat-Member-Id': String(member.id) },
      });
      if (!dialog.current?.open) return;
      if (item.meetupPhotoId !== undefined) showSaveSuccess('Meetup photo shared.');
      // Let navigation unmount the dialog without triggering the parent's cancel path.
      navigate(conversation === 'crew' ? '/chat' : `/chat/${conversation}`);
    });
  }

  return <dialog className="dialog form-dialog" ref={element => { dialog.current = element; viewportRef(element); }} aria-labelledby={heading} onClose={onClose}
    onCancel={event => { if (action.pending) event.preventDefault(); }}>
    <h2 id={heading}>Share to Chat</h2>
    <form className="mt-4 grid gap-4" onSubmit={submit}>
      <Field as="select" label="Conversation" autoFocus value={destination} disabled={action.pending} onChange={event => {
        setDestination(event.target.value);
        action.clear();
      }}>
        <option value="crew">Crew Chat</option>
        {member.isOperator && <option value="announcements">Announcements</option>}
        {recipients.map(person => <option key={person.id} value={person.id}>{person.displayName}</option>)}
        {!conversation && <option value={destination} disabled>Conversation unavailable</option>}
      </Field>
      {!crew.data && !crew.error && <Loading />}
      {crew.error && <RequestError onRetry={crew.refresh}>{crew.error}</RequestError>}
      {action.error && <p className="text-error" role="alert">{action.error}</p>}
      <div className="dialog-actions mt-0">
        <Button variant="quiet" disabled={action.pending} onClick={() => dialog.current?.close()}>Cancel</Button>
        <Button type="submit" disabled={!conversation || action.pending} pending={action.pending}>Share</Button>
      </div>
    </form>
  </dialog>;
}
