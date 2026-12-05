import { useCallback, useState, type FormEvent } from 'react';
import { useOutletContext } from 'react-router-dom';
import { requireJson, useAction, useResource, type RequestOptions } from './api';
import type { AppContext } from './app-types';
import { moderationReasons } from './moderation';
import { localTimestamp } from './time.ts';
import { Button, Field, Loading, RequestError } from './ui';

const eventTitles = {
  registered: 'Account registered',
  name_changed: 'Display name changed',
  photo_changed: 'Profile photo changed',
  admin_granted: 'Admin access granted',
  admin_revoked: 'Admin access revoked',
  deactivated: 'Account deactivated',
  reactivated: 'Account reactivated',
  deleted: 'Account deleted',
  message_removed: 'Crew Chat message removed',
  announcement_removed: 'Announcement removed',
  meetup_removed: 'Meetup removed',
  meetup_photo_removed: 'Meetup photo removed',
};

interface ActivityPage {
  events: {
    id: number;
    type: keyof typeof eventTitles;
    createdAt: string;
    accountId: number;
    actorId?: number;
    previousName?: string;
    displayName?: string;
    reason?: keyof typeof moderationReasons;
  }[];
  nextCursor: string | null;
}

export function ActivityLog() {
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState({ name: '', revision: 0 });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearch(previous => ({ name: draft.trim(), revision: previous.revision + 1 }));
  }

  return (
    <section aria-labelledby="activity-heading">
      <h2 id="activity-heading">Activity log</h2>
      <form onSubmit={submit} className="mt-3 grid max-w-lg gap-2 min-[561px]:grid-cols-[1fr_auto] min-[561px]:items-end">
        <Field label="Display name" type="search" maxLength={80} autoComplete="off"
          value={draft} onChange={event => setDraft(event.target.value)} />
        <Button type="submit">Search</Button>
      </form>
      <p className="hint mb-3 mt-2">Search by current or former display name. Activity is kept for 90 days.</p>
      <ActivityResults key={search.revision} name={search.name} />
    </section>
  );
}

function ActivityResults({ name }: { name: string }) {
  const { api } = useOutletContext<AppContext>();
  const search = useCallback((path: string, options: RequestOptions) => api<ActivityPage>(path, { method: 'POST', body: { name: name || undefined }, ...options }), [api, name]);
  const path = '/admin/activity/search';
  const { data, error, refresh } = useResource(path, search);
  const [pages, setPages] = useState<ActivityPage[]>([]);
  const more = useAction();

  if (error) return <RequestError onRetry={refresh}>{error}</RequestError>;
  if (!data) return <Loading />;
  if (!data.events.length) return <p className="note" role="status">{name ? 'No activity matches this display name.' : 'No account activity in the last 90 days.'}</p>;

  const nextCursor = (pages.at(-1) ?? data).nextCursor;
  function loadMore() {
    more.run(async () => {
      const page = requireJson(await api<ActivityPage>(path, { method: 'POST', body: { name: name || undefined, before: nextCursor } }));
      setPages(previous => [...previous, page]);
    });
  }

  return (
    <>
      <ol className="grid gap-2.5">
        {[data, ...pages].flatMap(page => page.events).map(event => (
          <li key={event.id} className="panel">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h3>{eventTitles[event.type]}</h3>
              <time className="hint" dateTime={new Date(event.createdAt).toISOString()}>{localTimestamp(event.createdAt)}</time>
            </div>
            <dl className="invite-meta">
              <div><dt>Account ID</dt> <dd>{event.accountId}</dd></div>
              {event.actorId != null && <div><dt>Admin account ID</dt> <dd>{event.actorId}</dd></div>}
              {event.previousName && <div><dt>Previous display name</dt> <dd>{event.previousName}</dd></div>}
              {event.displayName && <div><dt>Display name</dt> <dd>{event.displayName}</dd></div>}
              {event.reason && <div><dt>Reason</dt> <dd>{moderationReasons[event.reason]}</dd></div>}
            </dl>
          </li>
        ))}
      </ol>
      {more.error && <RequestError onRetry={loadMore} pending={more.pending}>{more.error}</RequestError>}
      {nextCursor && !more.error && <Button variant="quiet" className="mt-3" disabled={more.pending} pending={more.pending} onClick={loadMore}>
        Load more
      </Button>}
    </>
  );
}
