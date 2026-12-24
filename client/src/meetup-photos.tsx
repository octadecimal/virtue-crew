import { Flag, ImagePlus, Share2, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode, type RefObject } from 'react';
import { useLocation, useOutletContext } from 'react-router-dom';
import { newClientId, requestError, useAction, useResource } from './api';
import type { AppContext } from './app-types';
import { useDialogViewport } from './dialog-viewport';
import { ConfirmModeration, meetupPhotoReportEvidence } from './moderation';
import { isAndroid, nativeResume, urls } from './native';
import { photoTypes } from './profile-photo';
import { PhotoViewer, prepareSharedPhoto } from './shared-photo';
import { ShareToChatDialog } from './share-to-chat';
import { localTimestamp, relativeTime } from './time.ts';
import { Button, Loading, RequestError } from './ui';

type MeetupPhoto = { id: number; uploaderId: number; displayName: string; createdAt: number; photoUrl: string; canRemove: boolean };
export type MeetupPhotoCollection = { photosOpen: boolean; ownCount: number; items: MeetupPhoto[] };
type PhotoSelection = { id: number; mode: 'view' | 'report'; trigger: HTMLButtonElement };

export function MeetupPhotos({ path, meetup, started, resource, focusFallback, occurrenceDate }: {
  path: string;
  started: boolean;
  occurrenceDate?: string;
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
  const remaining = Math.max(0, Math.min(100 - (items?.length ?? 0), 10 - Math.max(ownCount, data?.ownCount ?? 0)));
  const canAdd = !closed && remaining > 0;

  useEffect(() => {
    if (!started) return;
    window.addEventListener('focus', refresh);
    if (isAndroid) window.addEventListener(nativeResume, refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      if (isAndroid) window.removeEventListener(nativeResume, refresh);
    };
  }, [refresh, started]);

  const restoreFocus = useCallback((trigger?: HTMLButtonElement | null) => {
    requestAnimationFrame(() => {
      const target = trigger?.isConnected && !trigger.disabled ? trigger : heading.current ?? focusFallback.current;
      target?.focus({ preventScroll: true });
    });
  }, [focusFallback]);

  useEffect(() => {
    if (!started) {
      setSelection(null);
      setSharing(null);
    }
  }, [started]);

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

  const showSection = started && errorStatus !== 404 && (meetup.canManage || !closed || Boolean(items?.length) || error || uploading || linkedGallery);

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
      <Button variant="icon meetup-photo-action" aria-label="Share to Chat" title="Share to Chat"
        aria-haspopup="dialog" disabled={Boolean(error)} onClick={event => setSharing({ id: photo.id, trigger: event.currentTarget })}>
        <Share2 size={16} aria-hidden="true" />
      </Button>
      {!own && <Button variant="icon meetup-photo-action" aria-label="Report" title="Report"
        aria-haspopup="dialog" onClick={event => report(event.currentTarget)}>
        <Flag size={16} aria-hidden="true" />
      </Button>}
      {photo.canRemove && <ConfirmModeration title={own ? 'Remove your photo?' : 'Remove photo?'}
        action={deletion} disabled={refreshing} recordReason={!own} reasonLabel="Removal reason"
        variant="icon meetup-photo-action meetup-photo-remove" triggerLabel="Remove photo"
        confirmVariant="danger" confirmLabel="Remove photo" cancelLabel="Keep photo"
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
        })}><Trash2 size={16} aria-hidden="true" /></ConfirmModeration>}
    </>;
  }

  return <>{showSection && <section id="meetup-photos" className="panel mt-6" aria-labelledby="meetup-photos-heading">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-baseline gap-2.5">
        <h2 id="meetup-photos-heading" ref={heading} tabIndex={-1}>Meetup photos{occurrenceDate && ` · ${occurrenceDate}`}</h2>
        {items && <span className="whitespace-nowrap text-xs tabular-nums text-muted">{items.length} / 100</span>}
      </div>
      {data && !closed && <Button ref={addButton} disabled={!canAdd || refreshing || Boolean(error) || setting.pending}
        className="px-3 text-sm" aria-haspopup="dialog" onClick={() => setUploading(true)}>Add photo</Button>}
    </div>
    {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
    {!data && !error && <Loading />}
    {data && items && <>
      <p className="mt-1 text-sm text-muted">Crew-wide · Includes non-attendees and future members</p>
      {closed && !meetup.canManage && <p className="mt-2 text-xs text-muted">Uploads closed</p>}
      {!closed && !canAdd && <p className="mt-2 text-sm text-muted">
        {full ? 'This meetup has reached its 100-photo limit.' : 'You’ve shared 10 photos. Remove one to add another.'}
      </p>}
      {items.length === 0 ? <p className="py-6 text-center text-sm text-muted">No photos yet.</p> : (
        <ul className="mt-3 grid gap-3 min-[461px]:grid-cols-2">
          {items.map((photo, index) => <li key={photo.id} className="meetup-photo-tile">
            <button id={`meetup-photo-${photo.id}`} type="button" className="meetup-photo-thumbnail" aria-label={`View photo ${index + 1} by ${photo.displayName}`}
              onClick={event => setSelection({ id: photo.id, mode: 'view', trigger: event.currentTarget })}>
              <img crossOrigin={isAndroid ? 'use-credentials' : undefined}
                src={urls.photo(photo.photoUrl)} loading="lazy" decoding="async" alt="" />
            </button>
            <div className="flex flex-wrap items-center justify-between gap-x-2 px-2 py-1">
              <p className="min-w-0 break-words text-sm font-medium">{photo.uploaderId === member.id ? 'You' : photo.displayName}
                <span className="block text-xs font-normal text-muted"><time dateTime={new Date(photo.createdAt).toISOString()} title={localTimestamp(photo.createdAt)}>{relativeTime(photo.createdAt)}</time></span></p>
              <div className="ms-auto flex flex-wrap">
                {photoActions(photo, trigger => setSelection({ id: photo.id, mode: 'report', trigger }))}
              </div>
            </div>
          </li>)}
        </ul>
      )}
      <p className="mt-3 text-xs tabular-nums text-muted">{ownCount} / 10 yours · Ask before saving or resharing.</p>
    </>}
    {data && meetup.canManage && <div className="mt-4 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{closed ? 'Uploads closed' : 'Uploads open'}
          <span className="block text-xs font-normal text-muted">Existing photos stay visible.</span></p>
        <Button variant="quiet" className="px-3 text-sm" disabled={refreshing || Boolean(error) || setting.pending}
          pending={setting.pending} onClick={changeSetting}>
          {closed ? 'Enable photo sharing' : 'Close uploads'}
        </Button>
      </div>
      {setting.error && <p className="mt-2 text-error" role="alert">{setting.error}</p>}
    </div>}
    {deletion.error && selection?.mode !== 'view' && <p className="mt-2 text-error" role="alert">{deletion.error}</p>}
    {selected && selection?.mode === 'view' && <PhotoViewer src={selected.photoUrl} alt="Meetup photo enlarged" onClose={closeSelection}>
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <p className="min-w-0 break-words text-sm font-medium">{selected.displayName}
          <span className="block text-xs font-normal text-muted"><time dateTime={new Date(selected.createdAt).toISOString()} title={localTimestamp(selected.createdAt)}>{relativeTime(selected.createdAt)}</time></span></p>
        <div className="ms-auto flex flex-wrap">
          {photoActions(selected, () => setSelection({ ...selection, mode: 'report' }))}
        </div>
      </div>
      {deletion.error && <p className="mt-2 text-error" role="alert">{deletion.error}</p>}
    </PhotoViewer>}
    {sharing && <ShareToChatDialog attachment={{ meetupPhotoId: sharing.id }} onClose={() => {
      setSharing(null);
      restoreFocus(sharing.trigger);
    }} />}
    {selected && selection?.mode === 'report' && <ReportPhoto path={`${path}/photos/${selected.id}/report`} onClose={closeSelection} />}
  </section>}
    {uploading && <UploadPhoto path={path} meetupTitle={meetup.title} started={started} closed={closed}
      remaining={!started || closed || error ? 0 : remaining} refreshing={refreshing} onClose={closeUpload}
      onSaved={count => { closeUpload(); showSaveSuccess(count === 1 ? 'Photo shared.' : `${count} photos shared.`); }} refresh={refresh} />}
  </>;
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

type QueuedPhoto = { name: string; clientId: string; url?: string; attempted?: boolean; error?: string };

function UploadPhoto({ path, meetupTitle, started, closed, remaining, refreshing, onClose, onSaved, refresh }: {
  path: string; meetupTitle: string; started: boolean; closed: boolean; remaining: number; refreshing: boolean; onClose: () => void; onSaved: (count: number) => void; refresh: () => void;
}) {
  const { api } = useOutletContext<AppContext>();
  const [queue, setQueue] = useState<QueuedPhoto[]>([]);
  const [consent, setConsent] = useState(false);
  const [selectionError, setSelectionError] = useState('');
  const [uploaded, setUploaded] = useState(0);
  const [progress, setProgress] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const input = useRef<HTMLInputElement>(null);
  const prepare = useAction();
  const save = useAction();
  const pending = prepare.pending || save.pending;
  const slots = Math.max(0, remaining - queue.length);
  const canShare = started && !refreshing && queue.some(photo => photo.url && (remaining > 0 || photo.attempted));
  const availabilityError = !started ? 'Photo sharing is available once the confirmed meetup starts.'
    : closed ? 'Uploads are closed for this meetup.' : '';

  function selectPhotos(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!files.length || pending) return;
    if (files.length > slots) {
      setSelectionError(slots ? `Choose up to ${slots} more ${slots === 1 ? 'photo' : 'photos'}.` : 'No upload slots available for more photos.');
      return;
    }
    setSelectionError('');
    setConsent(false);
    void prepare.run(async () => {
      const selected: QueuedPhoto[] = [];
      for (const file of files) {
        if (!mounted.current) return;
        const photo = { name: file.name, clientId: newClientId() };
        try {
          selected.push({ ...photo, url: await prepareSharedPhoto(file) });
        } catch (error) {
          selected.push({ ...photo, error: requestError(error).message });
        }
      }
      if (mounted.current) setQueue(previous => [...previous, ...selected]);
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canShare || !consent || pending) return;
    setSelectionError('');
    void save.run(async () => {
      const unsent: QueuedPhoto[] = [];
      let sent = 0;
      let available = remaining;
      for (const [index, photo] of queue.entries()) {
        if (!mounted.current) return;
        if (!photo.url) {
          unsent.push(photo);
          continue;
        }
        // An earlier request may have saved this photo before its response was lost.
        if (!photo.attempted && available === 0) {
          unsent.push({ ...photo, error: 'No upload slots available. Retry when space opens.' });
          continue;
        }
        if (!photo.attempted) available--;
        setProgress(index + 1);
        try {
          await api(`${path}/photos`, { method: 'POST', body: { photo: photo.url.split(',')[1], consent: true, clientId: photo.clientId } });
          sent++;
        } catch (error) {
          unsent.push({ ...photo, attempted: true, error: requestError(error).message });
        }
      }
      if (!mounted.current) return;
      refresh();
      const total = uploaded + sent;
      if (!unsent.length) {
        onSaved(total);
        return;
      }
      setQueue(unsent);
      if (sent) {
        setUploaded(total);
        setConsent(false);
      }
    });
  }

  return <PhotoForm title="Add photos" pending={pending} onClose={onClose}>
    <p className="mt-1 text-sm text-muted">{meetupTitle}</p>
    <form className="mt-3 space-y-3" onSubmit={submit}>
      <div className="rounded-lg border border-border p-2">
        {/* Returning from the picker can start a refresh before the file input changes. */}
        <input ref={input} type="file" accept={photoTypes} multiple hidden disabled={pending || !slots} onChange={selectPhotos} />
        <Button variant="plain" className="px-2" pending={prepare.pending} disabled={pending || refreshing || !slots} onClick={() => input.current?.click()}>
          <ImagePlus size={16} aria-hidden="true" /> Choose photos
        </Button>
        {!!queue.length && <ul className="max-h-48 space-y-1 overflow-y-auto">
          {queue.map(photo => <li key={photo.clientId} className="flex items-center gap-2 rounded-md bg-background p-1">
            {photo.url && <img className="size-10 shrink-0 rounded object-cover" src={photo.url} alt={`Preview of ${photo.name}`} />}
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs text-muted" title={photo.name}>{photo.name}</p>
              {photo.error && <p className="text-xs text-error" role="alert">{photo.error}</p>}
            </div>
            <Button variant="icon meetup-photo-action" aria-label={`Remove ${photo.name}`} title={`Remove ${photo.name}`}
              disabled={pending} onClick={() => {
                setQueue(queue.filter(item => item.clientId !== photo.clientId));
                setConsent(false);
                setSelectionError('');
              }}><X size={16} aria-hidden="true" /></Button>
          </li>)}
        </ul>}
        {(selectionError || prepare.error || save.error) && <p className="mt-1 text-sm text-error" role="alert">
          {selectionError || prepare.error || save.error}
        </p>}
        {availabilityError && !queue.some(photo => photo.error === availabilityError) &&
          <p className="mt-1 text-sm text-error" role="alert">{availabilityError}</p>}
        {!availabilityError && !remaining && !selectionError &&
          <p className="mt-1 text-xs text-muted">No upload slots available for more photos.</p>}
        {!!uploaded && <p className="mt-1 text-xs text-muted" role="status">{uploaded} {uploaded === 1 ? 'photo' : 'photos'} shared.</p>}
      </div>
      <div className="space-y-1 text-sm text-muted">
        <p>All active crew members, including non-attendees and future members.</p>
        <p>Your name is shown. Hidden RSVPs and blocks don’t hide these photos.</p>
      </div>
      <label className="flex min-h-[44px] items-start gap-2 text-sm">
        <input className="mt-1 size-4 shrink-0 accent-primary" type="checkbox" checked={consent} disabled={!canShare || pending}
          onChange={event => setConsent(event.target.checked)} />
        <span>Everyone identifiable in these photos agreed to sharing with the whole crew.</span>
      </label>
      <details className="text-xs text-muted">
        <summary className="min-h-8 cursor-pointer py-2">Photo details</summary>
        <p>JPEG, PNG, WebP or AVIF · Up to 15 MB and 48 megapixels per photo · Optimized for viewing.</p>
        <p className="mt-1">Location metadata is removed. Visible locations remain. If you’re unsure, choose photos without identifiable people.</p>
      </details>
      <p className="min-h-5 text-xs text-muted" role={save.pending ? 'status' : undefined}>{save.pending ? `Uploading ${progress} of ${queue.length}…` : ''}</p>
      <div className="dialog-actions">
        <Button variant="quiet" disabled={pending} onClick={onClose}>Cancel</Button>
        <Button type="submit" pending={save.pending} disabled={!canShare || !consent || pending}>Share photos</Button>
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
