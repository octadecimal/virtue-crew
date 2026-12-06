import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { useLocation, useOutletContext } from 'react-router-dom';
import { newClientId, useAction, useResource } from './api';
import type { AppContext } from './app-types';
import { useDialogViewport } from './dialog-viewport';
import { ConfirmModeration, meetupPhotoReportEvidence } from './moderation';
import { isAndroid, nativeResume, urls } from './native';
import { photoTypes } from './profile-photo';
import { PhotoViewer, prepareSharedPhoto } from './shared-photo';
import { ShareToChatDialog } from './share-to-chat';
import { localTimestamp } from './time.ts';
import { Button, Loading, RequestError } from './ui';

type MeetupPhoto = { id: number; uploaderId: number; displayName: string; createdAt: number; photoUrl: string; canRemove: boolean };
export type MeetupPhotoCollection = { photosOpen: boolean; ownCount: number; items: MeetupPhoto[] };
type PhotoSelection = { id: number; mode: 'view' | 'report'; trigger: HTMLButtonElement };

export function MeetupPhotos({ path, meetup, resource, focusFallback }: {
  path: string;
  meetup: { title: string; canManage: boolean; photosOpen: boolean };
  resource: ReturnType<typeof useResource<MeetupPhotoCollection>>;
  focusFallback: RefObject<HTMLElement>;
}) {
  const { api, member, showSaveSuccess } = useOutletContext<AppContext>();
  const { data, error, errorStatus, refresh, refreshing } = resource;
  const { hash, key: locationKey } = useLocation();
  const linkedPhoto = /^#meetup-photo-([1-9]\d*)$/.exec(hash)?.[1];
  const linkedGallery = Boolean(linkedPhoto) || hash === '#meetup-photos';
  const focusedLink = useRef<string>();
  const [sharing, setSharing] = useState<{ id: number; trigger: HTMLButtonElement } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [selection, setSelection] = useState<PhotoSelection | null>(null);
  const [removedId, setRemovedId] = useState<number>();
  const addButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const setting = useAction();
  const deletion = useAction();
  const items = data?.items.filter(photo => photo.id !== removedId);
  const selected = items?.find(photo => photo.id === selection?.id);
  const closed = !(data?.photosOpen ?? meetup.photosOpen);
  const full = (items?.length ?? 0) >= 100;
  const ownCount = items?.filter(photo => photo.uploaderId === member.id).length ?? 0;
  const ownLimit = Math.max(ownCount, data?.ownCount ?? 0) >= 10;
  const canAdd = !closed && !full && !ownLimit;

  useEffect(() => {
    window.addEventListener('focus', refresh);
    if (isAndroid) window.addEventListener(nativeResume, refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      if (isAndroid) window.removeEventListener(nativeResume, refresh);
    };
  }, [refresh]);

  const restoreFocus = useCallback((trigger?: HTMLButtonElement | null) => {
    requestAnimationFrame(() => {
      const target = trigger?.isConnected && !trigger.disabled ? trigger : heading.current ?? focusFallback.current;
      target?.focus({ preventScroll: true });
    });
  }, [focusFallback]);

  useEffect(() => {
    if (selection && data && !selected) {
      setSelection(null);
      restoreFocus();
    }
  }, [selection, selected, data, restoreFocus]);

  useEffect(() => {
    if (!linkedGallery || !data || focusedLink.current === locationKey) return;
    const frame = requestAnimationFrame(() => {
      const target = (linkedPhoto ? document.getElementById(`meetup-photo-${linkedPhoto}`) : null) ?? heading.current;
      if (!target) return;
      focusedLink.current = locationKey;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [data, linkedGallery, linkedPhoto, locationKey]);

  if (errorStatus === 404 || (closed && !meetup.canManage && !items?.length && !error && !uploading && !linkedGallery)) return null;

  function closeUpload() {
    setUploading(false);
    restoreFocus(addButton.current);
  }

  function closeSelection() {
    setSelection(null);
    restoreFocus(selection?.trigger);
  }

  function changeSetting() {
    void setting.run(async () => {
      try {
        await api(path, { method: 'PATCH', body: { photosOpen: closed } });
        showSaveSuccess(closed ? 'Photo sharing enabled.' : 'Photo uploads closed.');
      } finally {
        refresh();
      }
    });
  }

  function photoActions(photo: MeetupPhoto, report: (trigger: HTMLButtonElement) => void) {
    const own = photo.uploaderId === member.id;
    return <>
      <Button variant="quiet" aria-haspopup="dialog" disabled={Boolean(error)}
        onClick={event => setSharing({ id: photo.id, trigger: event.currentTarget })}>Share to Chat</Button>
      {!own && <Button variant="plain" className="text-muted font-normal" onClick={event => report(event.currentTarget)}>Report</Button>}
      {photo.canRemove && <ConfirmModeration title={own ? 'Remove your photo?' : 'Remove photo?'}
        action={deletion} disabled={refreshing} recordReason={!own} reasonLabel="Removal reason"
        variant="danger-quiet" confirmVariant="danger" confirmLabel="Remove photo" cancelLabel="Keep photo"
        description={<>This removes the photo from {meetup.title} and its chat previews for everyone. This cannot be undone.
          <span className="mt-3 block">If reported, a copy stays with crew administrators until 90 days after the report.
            Existing downloads and backups can still contain copies.</span></>}
        onConfirm={reason => deletion.run(async () => {
          try {
            await api(`${path}/photos/${photo.id}`, { method: 'DELETE', body: reason ? { reason } : undefined });
            setRemovedId(photo.id);
            if (selection?.id === photo.id) setSelection(null);
            restoreFocus();
            showSaveSuccess('Photo removed.');
          } finally {
            refresh();
          }
        })}>Remove photo</ConfirmModeration>}
    </>;
  }

  return <section id="meetup-photos" className="panel mt-6" aria-labelledby="meetup-photos-heading">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="meetup-photos-heading" ref={heading} tabIndex={-1}>Meetup photos</h2>
      {data && !closed && <Button ref={addButton} disabled={!canAdd || refreshing || Boolean(error) || setting.pending}
        aria-haspopup="dialog" onClick={() => setUploading(true)}>Add photo</Button>}
    </div>
    {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
    {!data && !error && <Loading />}
    {data && linkedGallery && closed && !items?.length && <p className="hint mt-2">No photos available.</p>}
    {data && items && (!closed || items.length > 0) && <>
      <p className="hint mt-1">{items.length} / 100</p>
      <div className="meetup-photo-audience">
        <strong>Visible to all active crew members</strong>
        <p className="hint">Includes members who didn’t attend and members who join later.</p>
      </div>
      {closed && <p className="hint mb-3">Uploads are closed.</p>}
      {!closed && (full || ownLimit) && <p className="hint mb-3">
        {full ? 'This meetup has reached its 100-photo limit.' : 'You’ve shared 10 photos. Remove one to add another.'}
      </p>}
      {items.length === 0 && <p className="hint">No photos yet.</p>}
      <ul className="grid gap-3 min-[461px]:grid-cols-2">
        {items.map((photo, index) => <li key={photo.id} className="meetup-photo-tile">
          <button id={`meetup-photo-${photo.id}`} type="button" className="meetup-photo-thumbnail" aria-label={`View photo ${index + 1} by ${photo.displayName}`}
            onClick={event => setSelection({ id: photo.id, mode: 'view', trigger: event.currentTarget })}>
            <img crossOrigin={isAndroid ? 'use-credentials' : undefined}
              src={urls.photo(photo.photoUrl)} loading="lazy" decoding="async" alt="" />
          </button>
          <div className="p-2">
            <p className="break-words"><strong>{photo.uploaderId === member.id ? 'You' : photo.displayName}</strong>
              <span className="hint"> · {localTimestamp(photo.createdAt, { showZone: false })}</span></p>
            <div className="mt-1 flex flex-wrap gap-1">
              {photoActions(photo, trigger => setSelection({ id: photo.id, mode: 'report', trigger }))}
            </div>
          </div>
        </li>)}
      </ul>
      <p className="hint mt-3">Your photos {ownCount} of 10 · Please ask before saving or sharing someone else’s photo.</p>
    </>}
    {data && meetup.canManage && <div className="mt-4 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p><strong>Organizer setting</strong> <span className="hint">· Photo sharing is {closed ? 'off' : 'on'}</span></p>
        <Button variant="quiet" disabled={refreshing || Boolean(error) || setting.pending} pending={setting.pending} onClick={changeSetting}>
          {closed ? 'Enable photo sharing' : 'Close uploads'}
        </Button>
      </div>
      <p className="hint mt-1">Closing uploads leaves existing photos visible.</p>
      {setting.error && <p className="mt-2 text-error" role="alert">{setting.error}</p>}
    </div>}
    {deletion.error && selection?.mode !== 'view' && <p className="mt-2 text-error" role="alert">{deletion.error}</p>}
    {uploading && <UploadPhoto path={path} meetupTitle={meetup.title} unavailable={!canAdd || Boolean(error)} onClose={closeUpload}
      onSaved={() => { closeUpload(); showSaveSuccess('Photo shared.'); }} refresh={refresh} />}
    {selected && selection?.mode === 'view' && <PhotoViewer src={selected.photoUrl} alt="Meetup photo enlarged" onClose={closeSelection}>
      <p className="break-words"><strong>{selected.displayName}</strong> · {localTimestamp(selected.createdAt)}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {photoActions(selected, () => setSelection({ ...selection, mode: 'report' }))}
      </div>
      {deletion.error && <p className="mt-2 text-error" role="alert">{deletion.error}</p>}
    </PhotoViewer>}
    {sharing && <ShareToChatDialog attachment={{ meetupPhotoId: sharing.id }} onClose={() => {
      setSharing(null);
      restoreFocus(sharing.trigger);
    }} />}
    {selected && selection?.mode === 'report' && <ReportPhoto path={`${path}/photos/${selected.id}/report`} onClose={closeSelection} />}
  </section>;
}

function PhotoForm({ title, pending, onClose, children }: {
  title: string; pending: boolean; onClose: () => void; children: ReactNode;
}) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement | null>(null);
  const viewport = useDialogViewport();
  const dialogRef = useCallback((element: HTMLDialogElement | null) => {
    dialog.current = element;
    viewport(element);
  }, [viewport]);
  useLayoutEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  return <dialog ref={dialogRef} className="dialog form-dialog" aria-labelledby={heading} onClose={onClose}
    onCancel={event => { if (pending) event.preventDefault(); }}>
    <h2 id={heading}>{title}</h2>
    {children}
  </dialog>;
}

function UploadPhoto({ path, meetupTitle, unavailable, onClose, onSaved, refresh }: {
  path: string; meetupTitle: string; unavailable: boolean; onClose: () => void; onSaved: () => void; refresh: () => void;
}) {
  const { api } = useOutletContext<AppContext>();
  const [draft, setDraft] = useState<{ name: string; url: string; clientId: string }>();
  const [consent, setConsent] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const prepare = useAction();
  const save = useAction();
  const pending = prepare.pending || save.pending;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !consent || pending || (unavailable && !attempted)) return;
    const { url, clientId } = draft;
    setAttempted(true);
    void save.run(async () => {
      try {
        await api(`${path}/photos`, { method: 'POST', body: { photo: url.split(',')[1], consent, clientId } });
        onSaved();
      } finally {
        refresh();
      }
    });
  }

  return <PhotoForm title="Add a meetup photo" pending={pending} onClose={onClose}>
    <p className="subtitle">{meetupTitle}</p>
    <form onSubmit={submit}>
      {draft && <img className="meetup-photo-preview" src={draft.url} alt="Photo to share" />}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        {draft && <p className="hint min-w-0 break-all">{draft.name} · Ready to share</p>}
        <input ref={input} type="file" accept={photoTypes} hidden disabled={pending} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!file) return;
          setConsent(false);
          setAttempted(false);
          save.clear();
          void prepare.run(async () => {
            try {
              setDraft({ name: file.name, url: await prepareSharedPhoto(file), clientId: newClientId() });
            } catch (error) {
              setDraft(undefined);
              throw error;
            }
          });
        }} />
        <Button variant="quiet" pending={prepare.pending} disabled={pending} onClick={() => input.current?.click()}>
          {draft ? 'Choose another' : 'Choose photo'}
        </Button>
      </div>
      <div className="meetup-photo-audience">
        <strong>All active crew members can see this photo</strong>
        <p className="hint">Includes members who didn’t attend and members who join later. Your name appears with your upload, even if you hide your RSVP. Blocking leaves meetup photos visible.</p>
      </div>
      <label className="flex items-start gap-2">
        <input className="mt-1 size-4 shrink-0 accent-primary" type="checkbox" checked={consent} disabled={!draft || pending}
          onChange={event => setConsent(event.target.checked)} />
        <span>I have permission to share this photo. Everyone identifiable in it has agreed to this crew-wide audience.</span>
      </label>
      <p className="hint mt-3">If you’re unsure, choose a photo without identifiable people. Location metadata is removed. Visible locations remain.</p>
      <p className="hint mt-1">One photo at a time · JPEG, PNG, WebP or AVIF · Up to 15 MB and 48 megapixels · Optimized for viewing.</p>
      {unavailable && !attempted && <p className="hint mt-2">Uploads are currently unavailable. Check the collection and try again.</p>}
      {(prepare.error || save.error) && <p className="mt-2 text-error" role="alert">{prepare.error || save.error}</p>}
      <div className="dialog-actions">
        <Button variant="quiet" disabled={pending} onClick={onClose}>Cancel</Button>
        <Button type="submit" pending={save.pending} disabled={!draft || !consent || pending || (unavailable && !attempted)}>Share photo</Button>
      </div>
    </form>
  </PhotoForm>;
}

function ReportPhoto({ path, onClose }: { path: string; onClose: () => void }) {
  const { api, showSaveSuccess } = useOutletContext<AppContext>();
  const action = useAction();
  const reasonId = useId();
  return <PhotoForm title="Report photo" pending={action.pending} onClose={onClose}>
    <p className="subtitle">{meetupPhotoReportEvidence}</p>
    <form onSubmit={event => {
      event.preventDefault();
      const reason = new FormData(event.currentTarget).get('reason');
      void action.run(async () => {
        await api(path, { method: 'POST', body: { reason } });
        onClose();
        showSaveSuccess('Report submitted.');
      });
    }}>
      <label className="field mt-3" htmlFor={reasonId}>Reason (optional)
        <textarea id={reasonId} name="reason" className="control" rows={3} maxLength={1000} disabled={action.pending} />
      </label>
      {action.error && <p className="mt-2 text-error" role="alert">{action.error}</p>}
      <div className="dialog-actions">
        <Button variant="quiet" disabled={action.pending} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={action.pending} pending={action.pending}>Submit report</Button>
      </div>
    </form>
  </PhotoForm>;
}
