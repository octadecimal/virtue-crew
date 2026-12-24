import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useOutletContext } from 'react-router-dom';
import { meetupFeedbackMaxLength } from '../../server/src/meetup-limits.ts';
import { requireJson, useAction, useResource, type RequestOptions } from './api';
import type { AppContext } from './app-types';
import { localTimestamp, relativeTime } from './time.ts';
import { Button, ConfirmAction, Feedback, Field, Loading, RequestError } from './ui';

type Entry = {
  authorId: number; authorName: string; workedWell: string; couldImprove: string; createdAt: string; updatedAt: string;
};
type AttendeeFeedback = { role: 'attendee'; entry: Entry | null; canWrite: boolean; blocked: boolean };
type FeedbackView = AttendeeFeedback | { role: 'organizer'; entries: Entry[] } | { role: 'pending'; retryAfterMs: number };

const prompts = [['workedWell', 'What worked well?'], ['couldImprove', 'What could improve?']] as const;
const emptyDraft = { workedWell: '', couldImprove: '' };

function Answers({ entry }: { entry: Entry }) {
  const updated = entry.updatedAt !== entry.createdAt;
  return <>
    <p className="hint mt-1">{updated ? 'Updated ' : ''}<time dateTime={entry.updatedAt} title={localTimestamp(entry.updatedAt)}>{relativeTime(entry.updatedAt)}</time></p>
    <dl className="mt-3 grid gap-3">
      {prompts.map(([field, label]) => entry[field] && <div key={field}>
        <dt className="font-semibold">{label}</dt>
        <dd className="mt-1 whitespace-pre-wrap break-words">{entry[field]}</dd>
      </div>)}
    </dl>
  </>;
}

export function MeetupFeedback({ path, organizer, expected, proposalVersion }: { path: string; organizer: string; expected: boolean; proposalVersion: number }) {
  const { api, member } = useOutletContext<AppContext>();
  const read = useCallback((path: string, options: RequestOptions) => api<FeedbackView>(path, {
    ...options, headers: { 'X-Meetup-Feedback-Member-Id': String(member.id) },
  }), [api, member.id]);
  const { data, error, errorStatus, refresh, refreshing } = useResource(`${path}/feedback`, read);
  useEffect(() => {
    if (data?.role !== 'pending' || error) return;
    const timer = window.setTimeout(refresh, Math.min(2_147_483_647, data.retryAfterMs + 100));
    return () => window.clearTimeout(timer);
  }, [data, error, refresh]);
  if (errorStatus === 404) return null;
  if (error) return expected && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>;
  if (!data) return expected && <div className="mt-5"><Loading /></div>;
  if (data.role === 'pending') return <p className="hint mt-5">Private feedback opens when the meetup ends.</p>;
  if (data.role === 'attendee') return <AttendeeSection path={`${path}/feedback`} organizer={organizer} initial={data} proposalVersion={proposalVersion} />;
  return <section className="panel mt-5" aria-labelledby="private-feedback-title">
    <h2 id="private-feedback-title">Private feedback ({data.entries.length})</h2>
    <p className="subtitle mt-1">Each entry is visible only to you and its author.</p>
    {data.entries.length ? <ul className="mt-4 grid gap-3">
      {data.entries.map(entry => <li key={entry.authorId} className="min-w-0 rounded-xl border border-border bg-card p-4">
        <h3 className="break-words">{entry.authorName}</h3>
        <Answers entry={entry} />
      </li>)}
    </ul> : <p className="hint mt-3">No feedback yet.</p>}
  </section>;
}

function AttendeeSection({ path, organizer, initial, proposalVersion }: { path: string; organizer: string; initial: AttendeeFeedback; proposalVersion: number }) {
  const { api, member, showSaveSuccess } = useOutletContext<AppContext>();
  const [entry, setEntry] = useState(initial.entry);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const [attended, setAttended] = useState(false);
  const action = useAction();
  const heading = useRef<HTMLHeadingElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const nextFocus = useRef<'heading' | 'edit' | 'form' | null>(null);

  useLayoutEffect(() => {
    const target = nextFocus.current === 'form' ? form.current?.querySelector('textarea')
      : nextFocus.current === 'edit' ? editButton.current : nextFocus.current && heading.current;
    target?.focus();
    nextFocus.current = null;
  }, [entry, editing]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    action.run(async () => {
      const saved = requireJson(await api<Entry>(path, {
        method: entry ? 'PATCH' : 'POST', body: { ownerId: member.id, proposalVersion, ...draft, ...(!entry && { attended }) },
      }));
      nextFocus.current = entry ? 'edit' : 'heading';
      setEntry(saved);
      setEditing(false);
      setAttended(false);
      setDraft(emptyDraft);
      showSaveSuccess(entry ? 'Private feedback updated.' : 'Private feedback sent.');
    });
  }

  const canSubmit = initial.canWrite && (entry !== null || attended) && Boolean(draft.workedWell.trim() || draft.couldImprove.trim());
  const showForm = initial.canWrite && (!entry || editing);
  return <section className="panel mt-5" aria-labelledby="private-feedback-title">
    <h2 id="private-feedback-title" ref={heading} tabIndex={-1}>{entry ? 'Your private feedback' : 'Private feedback'}</h2>
    {entry ? <p className="subtitle mt-1">Shared with {organizer} as {entry.authorName}. Only you and {organizer} can read it in Virtue Crew.</p>
      : <p className="subtitle mt-1">Help {organizer} make the next meetup better.</p>}
    {initial.blocked && <p className="note mt-3">You can’t send or edit feedback while either of you has blocked the other.</p>}
    {showForm ? <form ref={form} className="mt-4 grid gap-4" onSubmit={submit}
      data-release-editing={Boolean(editing || attended || draft.workedWell || draft.couldImprove || action.pending) || undefined}>
      {!entry && <div className="note">
        <p className="font-semibold">Shared with {organizer}, the organizer</p>
        <p className="mt-1">Your name, {member.displayName}, will appear with your feedback—even if you hide your name in meetup attendance. Only you and {organizer} can read it in Virtue Crew. It won’t appear in chat or on your profile.</p>
      </div>}
      <p className="hint">Answer either or both · Up to 2,000 characters each</p>
      {prompts.map(([field, label]) => <Field key={field} as="textarea" label={label} optional rows={3}
        maxLength={meetupFeedbackMaxLength} value={draft[field]} disabled={action.pending}
        onChange={event => setDraft({ ...draft, [field]: event.target.value })} />)}
      {!entry && <label className="flex items-center gap-2">
        <input type="checkbox" checked={attended} disabled={action.pending} onChange={event => setAttended(event.target.checked)} />
        I attended this meetup.
      </label>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!canSubmit || action.pending} pending={action.pending}>{entry ? 'Save changes' : 'Send private feedback'}</Button>
        {editing && <Button variant="quiet" disabled={action.pending} onClick={() => {
          action.clear();
          nextFocus.current = 'edit';
          setDraft(emptyDraft);
          setEditing(false);
        }}>Cancel</Button>}
      </div>
      {!entry && <p className="hint">You can edit or delete your feedback later.</p>}
    </form> : entry && <>
      <Answers entry={entry} />
      <div className="mt-3 flex flex-wrap gap-2">
        {initial.canWrite && <Button ref={editButton} variant="quiet" disabled={action.pending} onClick={() => {
          setDraft({ workedWell: entry.workedWell, couldImprove: entry.couldImprove });
          action.clear();
          nextFocus.current = 'form';
          setEditing(true);
        }}>Edit feedback</Button>}
        <ConfirmAction title="Delete feedback" description={`Permanently delete your private feedback? Deleting it can’t undo what ${organizer} already read.`}
          action={action} confirmVariant="danger" onConfirm={() => action.run(async () => {
            await api(path, { method: 'DELETE', body: { ownerId: member.id } });
            nextFocus.current = 'heading';
            setEntry(null);
            showSaveSuccess('Private feedback deleted.');
          })}>Delete feedback</ConfirmAction>
      </div>
    </>}
    <Feedback action={action} />
  </section>;
}
