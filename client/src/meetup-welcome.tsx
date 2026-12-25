import { Check } from 'lucide-react';
import { useId, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import type { WelcomeGreeting, WelcomePerson, WelcomeState } from '../../server/src/meetup-limits.ts';
import { useAction, type useResource } from './api';
import type { AppContext } from './app-types';
import { Avatar, Button, Feedback, Loading, RequestError } from './ui';

export const welcomeNoteLabel = 'What to expect / how to find us';

export function MeetupWelcome({ path, resource, started, proposalVersion, meetupRefreshing, hasNote, onProfile }: {
  path: string;
  resource: ReturnType<typeof useResource<WelcomeState>>;
  started: boolean;
  proposalVersion: number;
  meetupRefreshing: boolean;
  hasNote: boolean;
  onProfile: (person: WelcomePerson, trigger: HTMLButtonElement) => void;
}) {
  const { api, showSaveSuccess } = useOutletContext<AppContext>();
  const radioName = useId();
  const [selected, setSelected] = useState<number | null>(null);
  const [saving, setSaving] = useState('');
  const action = useAction();
  const { data, error, refresh, refreshing } = resource;
  const welcome = data?.proposalVersion === proposalVersion ? data : null;
  const inProgress = started || welcome?.phase === 'started';
  const busy = action.pending || refreshing || meetupRefreshing || Boolean(error);
  const outgoing = welcome?.outgoing;
  const accepted = outgoing?.status === 'accepted' ? outgoing : welcome?.incoming.find(row => row.status === 'accepted');
  const choice = welcome?.volunteers.find(person => person.id === selected);
  if (!error && (welcome?.phase === 'hidden' || (inProgress && !accepted && outgoing?.status !== 'unavailable'))) return null;

  function save(key: string, suffix: string, body: object, message: string) {
    if (busy) return;
    setSaving(key);
    action.run(async () => {
      try {
        await api(path + suffix, { method: 'POST', body: { proposalVersion, ...body } });
        setSelected(null);
        showSaveSuccess(message);
      } finally {
        refresh();
      }
    });
  }

  function respond(greeting: WelcomeGreeting, response: 'accept' | 'decline' | 'cancel') {
    const message = response === 'accept' ? 'Greeting arranged.' : response === 'decline' ? 'Request declined.'
      : greeting.status === 'accepted' ? 'Greeting canceled.' : 'Request canceled.';
    save(`${response}-${greeting.id}`, `/requests/${greeting.id}`, { action: response }, message);
  }

  function profile(person: WelcomePerson) {
    return <button type="button" className="welcome-profile text-link min-h-[28px] min-w-0 break-words text-left font-semibold"
      onClick={event => onProfile(person, event.currentTarget)}>{person.displayName}</button>;
  }

  return <section className="panel mt-5" aria-labelledby="meetup-welcome-title">
    <h2 id="meetup-welcome-title">Want a familiar face?</h2>
    {error && <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>}
    {!welcome && !error && <Loading />}
    {welcome && !welcome.eligible && !inProgress && <p className="subtitle mt-2">Reply Yes to ask for a greeting or volunteer.</p>}
    {accepted && <div className="mt-3 rounded-xl border border-border bg-secondary p-4">
      <p className="flex items-center gap-1.5 text-sm font-semibold text-success">
        <Check size={16} aria-hidden="true" />Greeting arranged
      </p>
      <h3 className="mt-2 break-words">{outgoing === accepted
        ? <>{profile(accepted.person)} will greet you</> : <>You’re greeting {profile(accepted.person)}</>}</h3>
      <p className="mt-2">Use a private message to agree where to meet and how to recognize each other.</p>
      <Link to={`/chat/dm/${accepted.person.id}`} className="button primary mt-3 w-full"
        aria-disabled={busy} onClick={event => { if (busy) event.preventDefault(); }}>Message {accepted.person.displayName}</Link>
      <Button variant="quiet" className="mt-2 w-full" disabled={busy}
        pending={action.pending && saving === `cancel-${accepted.id}`} onClick={() => respond(accepted, 'cancel')}>Cancel greeting</Button>
      {outgoing !== accepted && <p className="hint mt-2">Canceling releases the greeting and stops new requests until you volunteer again.</p>}
    </div>}
    {outgoing?.status === 'unavailable' && !accepted && <div className="mt-3 border-l-[3px] border-primary pl-3" role="status">
      <strong>Your greeting is no longer arranged.</strong>
      {hasNote && <p className="hint mt-1">Use the welcome note to find the group.</p>}
    </div>}
    {welcome?.eligible && !inProgress && !accepted && (outgoing?.status === 'pending'
      ? <div className="mt-3">
          <div className="flex items-center gap-2"><Avatar displayName={outgoing.person.displayName} />{profile(outgoing.person)}</div>
          <p className="mt-2" role="status">Your request is sent. A greeting is arranged only after your buddy accepts.</p>
          {hasNote && <p className="hint mt-2">You can still attend. Use the welcome note to find the group.</p>}
          <Button variant="quiet" className="mt-3" disabled={busy} pending={action.pending && saving === `cancel-${outgoing.id}`}
            onClick={() => respond(outgoing, 'cancel')}>Cancel request</Button>
        </div>
      : welcome.volunteering
        ? <div className="mt-3">
            <p className="hint">You volunteered to greet one person at this meetup.</p>
            {welcome.incoming.length === 0 && <p className="mt-2" role="status">No requests yet.</p>}
            <ul className="grid gap-3">
              {welcome.incoming.map(greeting => <li key={greeting.id} className="mt-3 rounded-xl border border-border p-4">
                <div className="flex items-center gap-2">
                  <Avatar displayName={greeting.person.displayName} />
                  <div className="min-w-0">{profile(greeting.person)}<p className="hint">Asked you to greet them</p></div>
                </div>
                <p className="mt-2">Accept only if you can be there at the start. You can arrange the details privately.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button disabled={busy} pending={action.pending && saving === `accept-${greeting.id}`}
                    onClick={() => respond(greeting, 'accept')}>Accept greeting</Button>
                  <Button variant="quiet" disabled={busy} pending={action.pending && saving === `decline-${greeting.id}`}
                    onClick={() => respond(greeting, 'decline')}>Decline</Button>
                </div>
                <p className="hint mt-2">Only you and {greeting.person.displayName} can see this request.</p>
              </li>)}
            </ul>
            <Button variant="quiet" className="mt-3 w-full" disabled={busy} pending={action.pending && saving === 'stop'}
              onClick={() => save('stop', '/volunteer', { enabled: false }, 'You stopped volunteering.')}>Stop volunteering</Button>
            <p className="hint mt-2">Stopping releases pending requests and keeps your reply.</p>
          </div>
        : <>
            <p className="mt-2">Ask someone to greet you when you arrive. Anyone attending can ask.</p>
            {welcome.volunteers.length ? <>
              <fieldset className="mt-3 grid gap-2" disabled={busy}>
                <legend className="hint">Choose a welcome buddy</legend>
                {welcome.volunteers.map(person => <div key={person.id} className="flex items-center gap-2 rounded-lg border border-border p-2">
                  <label className="flex min-h-10 items-center px-2">
                    <input type="radio" name={radioName} checked={selected === person.id} onChange={() => setSelected(person.id)}
                      aria-label={`Select ${person.displayName} as your welcome buddy`} />
                  </label>
                  <Avatar displayName={person.displayName} />
                  <div className="min-w-0">{profile(person)}<p className="hint">Volunteering for this meetup</p></div>
                </div>)}
              </fieldset>
              <p className="hint mt-3 break-words">Requesting shares your name and attendance with {choice?.displayName ?? 'the buddy you choose'},
                even if your name is hidden in response lists. Only you and your buddy can see the request.</p>
              <Button className="mt-3 w-full" disabled={busy || !choice} pending={action.pending && saving === 'ask'}
                onClick={() => choice && save('ask', '/requests', { buddyId: choice.id }, 'Welcome request sent.')}>
                {choice ? `Ask ${choice.displayName} to greet me` : 'Ask for a greeting'}
              </Button>
              <p className="hint mt-2">A greeting is arranged only after your buddy accepts.</p>
            </> : <p className="mt-2" role="status">No one is available to greet you right now. You’re still welcome to attend.</p>}
            <div className="mt-4 border-t border-border pt-4">
              <p>Offer to greet one person at this meetup. You’ll choose whether to accept a request.</p>
              <p className="hint mt-2">Volunteering shares your name and attendance with eligible attendees, even if your name is hidden in response lists.</p>
              <Button variant="quiet" className="mt-3 w-full" disabled={busy} pending={action.pending && saving === 'volunteer'}
                onClick={() => save('volunteer', '/volunteer', { enabled: true }, 'You volunteered to greet someone.')}>Volunteer for this meetup</Button>
            </div>
          </>)}
    <Feedback action={action} className="mt-3 empty:hidden" />
  </section>;
}
