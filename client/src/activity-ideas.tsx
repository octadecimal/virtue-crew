import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import type { ActivityIdea } from '../../server/src/activity-idea-types';
import { meetupDescriptionMaxLength } from '../../server/src/meetup-limits';
import { useAction, useResource } from './api';
import type { AppContext } from './app-types';
import { isAndroid, nativeResume } from './native';
import { shortDate } from './time';
import { Button, ConfirmAction, Field, Intro, Loading, RequestError } from './ui';

export const activityIdeasPath = '/meetups/ideas';
export const meetupHistoryPath = '/meetups/history';
const apiPath = '/activity-ideas';

export function MeetupSections({ current = 'meetups' }: { current?: 'meetups' | 'history' | 'ideas' }) {
  return <nav className="subnav section-tabs" aria-label="Meetup sections">
    <Link to="/meetups" aria-current={current === 'meetups' ? 'page' : undefined}>Meetups</Link>
    <Link to={meetupHistoryPath} aria-current={current === 'history' ? 'page' : undefined}>History</Link>
    <Link to={activityIdeasPath} aria-current={current === 'ideas' ? 'page' : undefined}>Activity Ideas</Link>
  </nav>;
}

export function useIdeaResource<T extends ActivityIdea | ActivityIdea[]>(path: string | null) {
  const { api } = useOutletContext<AppContext>();
  const resource = useResource<T>(path, api);
  const { data, refresh } = resource;
  useEffect(() => {
    if (!path) return;
    window.addEventListener('focus', refresh);
    if (isAndroid) window.addEventListener(nativeResume, refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      if (isAndroid) window.removeEventListener(nativeResume, refresh);
    };
  }, [path, refresh]);
  useEffect(() => {
    const now = Date.now();
    const ideas: ActivityIdea[] = data === null ? [] : Array.isArray(data) ? data : [data];
    const nextExpiry = ideas.reduce((next, idea) => idea.state === 'open' && idea.expiresAt > now
      ? Math.min(next, idea.expiresAt) : next, Infinity);
    if (nextExpiry === Infinity) return;
    const timer = window.setTimeout(refresh, Math.min(nextExpiry - now, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [data, refresh]);
  return resource;
}

export function useActivityIdea(id: string | null) {
  return useIdeaResource<ActivityIdea>(id ? `${apiPath}/${encodeURIComponent(id)}` : null);
}

export function ActivityIdeas() {
  const [params] = useSearchParams();
  const closed = params.get('closed') === '1';
  const { data, error, refresh, refreshing } = useIdeaResource<ActivityIdea[]>(apiPath);
  const visible = data?.filter(idea => (idea.state !== 'open') === closed);
  return <>
    <Intro title="Meetups" summary="Make a plan, or start with an idea." />
    <MeetupSections current="ideas" />
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h2>Activity Ideas</h2>
      <Link to={activityIdeasPath + '/new'} className="button primary">Suggest an Activity</Link>
    </div>
    <nav className="subnav mb-4" aria-label="Activity ideas by status">
      <Link to={activityIdeasPath} aria-current={!closed ? 'page' : undefined}>Open Ideas</Link>
      <Link to={activityIdeasPath + '?closed=1'} aria-current={closed ? 'page' : undefined}>Closed Ideas</Link>
    </nav>
    {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
    {!data && !error && <Loading />}
    {visible?.length === 0 && <p className="hint">{closed ? 'No closed ideas yet.' : 'No open ideas yet.'}</p>}
    <div className="grid gap-4">
      {visible?.map(idea => <IdeaCard key={idea.id} idea={idea} refresh={refresh} disabled={refreshing || Boolean(error)} />)}
    </div>
  </>;
}

export function ActivityIdeaDetail() {
  const { id } = useParams();
  const { data, error, refresh, refreshing } = useActivityIdea(id ?? null);
  return <>
    <Link to={activityIdeasPath + (data && data.state !== 'open' ? '?closed=1' : '')} className="back-link">← Activity Ideas</Link>
    <Intro title="Activity Idea" />
    {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
    {!data && !error && <Loading />}
    {data && <IdeaCard idea={data} refresh={refresh} disabled={refreshing || Boolean(error)} />}
  </>;
}

export function SuggestActivity() {
  const { api, showSaveSuccess } = useOutletContext<AppContext>();
  const navigate = useNavigate();
  const action = useAction();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  function post(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void action.run(async () => {
      await api(apiPath, { method: 'POST', body: { title, description } });
      showSaveSuccess('Activity idea posted.');
      navigate(activityIdeasPath, { replace: true });
    });
  }
  return <>
    <Link to={activityIdeasPath} className="back-link">← Activity Ideas</Link>
    <Intro title="Suggest an Activity" summary="You can share an idea before choosing a date or offering to organize." />
    <form className="panel detail-panel grid gap-4" onSubmit={post} data-release-editing={Boolean(title || description) || action.pending || undefined}>
      <Field label="Activity" value={title} onChange={event => setTitle(event.target.value)} required maxLength={120} disabled={action.pending} />
      <Field label="Description" as="textarea" optional rows={4} maxLength={meetupDescriptionMaxLength}
        value={description} onChange={event => setDescription(event.target.value)} disabled={action.pending} />
      <p className="hint">Crew members can see your idea. It closes in 30 days unless someone turns it into a meetup or closes it early.</p>
      {action.error && <RequestError>{action.error}</RequestError>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={action.pending || !title.trim()} pending={action.pending}>Post Idea</Button>
        <Link to={activityIdeasPath} className="button quiet">Cancel</Link>
      </div>
    </form>
  </>;
}

function IdeaCard({ idea, refresh, disabled }: { idea: ActivityIdea; refresh: () => void; disabled: boolean }) {
  const { api, showSaveSuccess, focusContent } = useOutletContext<AppContext>();
  const action = useAction();
  const [pending, setPending] = useState('');
  const open = idea.state === 'open';
  const expiry = new Date(idea.expiresAt);
  const locked = disabled || action.pending;

  function update(operation: string, message: string, body?: object) {
    if (locked) return;
    setPending(operation);
    void action.run(async () => {
      try {
        await api(`${apiPath}/${idea.id}/${operation}`, { method: body ? 'PUT' : 'POST', body });
        showSaveSuccess(message);
        if (operation === 'close') focusContent();
      } finally {
        refresh();
      }
    });
  }

  return <article className="panel detail-panel min-w-0 break-words" aria-label={idea.title}>
    <p className="eyebrow">{open ? (idea.volunteerName ? 'Volunteer offered' : 'Looking for an organizer')
      : idea.state === 'converted' ? 'Meetup Created' : idea.state === 'expired' ? 'Closed · Expired' : 'Closed'}</p>
    <h3 className="mt-1">{idea.title}</h3>
    {idea.description && <p className="mt-2 whitespace-pre-wrap">{idea.description}</p>}
    <p className="hint mt-2">{idea.authorName ? `Suggested by ${idea.authorName}` : 'Suggested by a crew member'}
      {open && <> · Closes <time dateTime={expiry.toISOString()}>{shortDate(expiry)}</time></>}
    </p>
    {open && idea.volunteerName && <p className="mt-2">{idea.volunteerName} offered to organize.</p>}
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {open && <Button variant={idea.interested ? 'primary' : 'quiet'} aria-pressed={idea.interested} disabled={locked}
        pending={action.pending && pending === 'interest'}
        onClick={() => update('interest', idea.interested ? 'Interest removed.' : 'Interest saved.', { interested: !idea.interested })}>
        I’m Interested
      </Button>}
      <p className="font-semibold" role="status">{idea.interestCount} interested</p>
    </div>
    {open && <>
      <p className="hint mt-2">Only the interest count is shared. RSVP separately if a meetup is created.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {idea.canConvert && (locked ? <Button disabled>Create Meetup from Idea</Button>
          : <Link to={`/meetups/new?idea=${idea.id}`} className="button primary">Create Meetup from Idea</Link>)}
        {(idea.canConvert || !idea.volunteerName) && <Button variant="quiet" disabled={locked}
          pending={action.pending && pending === 'volunteer'}
          onClick={() => update('volunteer', idea.canConvert ? 'Volunteer offer withdrawn.' : 'Volunteer offer saved.',
            { volunteering: !idea.canConvert })}>
          {idea.canConvert ? 'Withdraw Offer' : 'I Can Organize'}
        </Button>}
        {idea.canClose && <ConfirmAction title="Close Idea" description="Close this idea to new interest and volunteer offers? It will stay in Closed Ideas."
          action={action} disabled={locked} pending={action.pending && pending === 'close'}
          onConfirm={() => update('close', 'Activity idea closed.')}>Close Idea</ConfirmAction>}
      </div>
    </>}
    {idea.state === 'converted' && (idea.meetupId ? <>
      <p className="hint mt-2">Interested earlier? Reply to the proposed time on the meetup.</p>
      <Link to={`/meetups/${idea.meetupId}`} className="button primary mt-3">View Meetup</Link>
    </> : <p className="hint mt-2">Meetup unavailable.</p>)}
    {action.error && <RequestError>{action.error}</RequestError>}
  </article>;
}
