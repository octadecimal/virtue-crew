import { useHookstate } from '@hookstate/core';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import { aboutMeMaxLength } from '../../server/src/profile-limits.ts';
import { useAction, useResource } from './api.js';
import { FreeTimeEditor } from './free-time.jsx';
import { setupDestination } from './navigation.js';
import { MeetupAreas, profileChanges, profileForm, ProfilePhotoPicker, SharingFields } from './profile.jsx';
import { photoPrefix } from './profile-photo.js';
import { Brand, Button, Feedback, Field, Loading, RequestError } from './ui.jsx';

const steps = [
  {
    title: 'Welcome to Virtue Crew',
    summary: 'We’re a private, invite-only crew for people in recovery who are at Virtue now or have spent time there. This is a space to support each other. Please respect everyone’s privacy and treat each other with care.',
    detail: 'Use Meetups to find time together and Chat to stay in touch. We’ll help you get set up now.',
  },
  {
    title: 'What should the crew call you?',
    summary: 'A first name or nickname is enough. You can change it anytime in your Profile Settings.',
  },
  {
    title: 'How your free time works',
    summary: 'Add free time for every week, like Tuesday evenings, or for just one day. You can use either or both.',
    detail: 'Virtue Crew uses your free time to suggest times for meetups. You decide whether to go.',
  },
  {
    title: 'Add your free time',
    summary: 'Times are shown in Pacific time. Your exact hours stay private. You can update your availability anytime in My Free Time.',
  },
  {
    title: 'Where would you like to meet?',
    summary: 'Choose any areas that work for you, including Virtual. Your choices are private and you can change them anytime in your Profile Settings.',
  },
  {
    title: 'Choose what you share',
    summary: 'Share as little as you’re comfortable with. Choose who can see your phone number and email address separately. You can change these choices anytime in your Profile Settings.',
  },
  {
    title: 'Tell the crew a little about you',
    summary: 'Only crew members can see your bio. You can leave this blank for now. You can add or edit your bio anytime in your Profile Settings.',
  },
];

const sharingKeys = [
  'phone', 'email', 'phoneAudience', 'emailAudience', 'phoneMemberIds', 'emailMemberIds', 'shareChat',
];
const setupFormId = 'setup-step-form';
const fieldsForStep = { 2: ['displayName'], 5: ['areas'], 6: sharingKeys, 7: ['aboutMe'] };

export function SetupWizard() {
  const { member, setMember, api, crew } = useOutletContext();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [step, setStep] = useState(member.setupStep || 1);
  const save = useAction();
  const shell = useRef(null);
  const heading = useRef(null);
  const title = steps[step - 1].title;

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const frame = shell.current;
    const resize = () => frame.style.setProperty('--setup-viewport-height',
      viewport.scale === 1 ? viewport.height + 'px' : '100dvh');
    resize();
    viewport.addEventListener('resize', resize);
    return () => viewport.removeEventListener('resize', resize);
  }, []);

  useLayoutEffect(() => {
    document.title = title + ' · Virtue Crew';
    heading.current.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [title]);

  async function advance(values = {}, skippedFreeTime) {
    const finished = step === steps.length;
    const body = { ...values, setupStep: finished ? 0 : step + 1 };
    if (skippedFreeTime !== undefined) body.setupSkippedFreeTime = skippedFreeTime;

    const updated = await api('/me', { method: 'PATCH', body });
    if (!heading.current) return;
    setMember(updated);
    if (finished) navigate(setupDestination(params, updated), { replace: true, state: { setupComplete: true } });
    else setStep(step + 1);
  }

  return (
    <div className="shell-width setup-shell" ref={shell}>
      <header className="setup-header">
        <div className="flex items-center justify-between gap-2">
          <Brand />
          {save.pending ? <Button variant="quiet" disabled>Close setup</Button> : (
            <Link to="/profile" state={params.has('next') ? { setupSearch: params.toString() } : undefined}
              className="button quiet">Close setup</Link>
          )}
        </div>
        <p className="eyebrow mt-1" id="setup-step-count">Step {step} of {steps.length}</p>
        <h1 id="setup-title" ref={heading} tabIndex={-1} aria-describedby="setup-step-count">{title}</h1>
        <progress className="setup-progress" aria-label="Setup progress" value={step} max={steps.length} />
      </header>
      <SetupStep key={step} step={step} member={member} crew={crew} api={api} save={save}
        advance={advance} back={() => {
          save.clear();
          setStep(step - 1);
        }} />
    </div>
  );
}

function SetupStep({ step, member, crew, api, save, advance, back }) {
  const [initial] = useState(() => profileForm(member));
  const form = useHookstate(() => profileForm(member));
  const availability = useResource(step === 4 ? '/me/availability' : null, api);

  const photoAction = useAction();
  const [draftPhoto, setDraftPhoto] = useState();
  const pending = save.pending || photoAction.pending;

  function submit(event) {
    event.preventDefault();
    if (pending) return;
    save.run(() => {
      const values = Object.fromEntries((fieldsForStep[step] ?? []).map((key) => [key, form[key].get({ noproxy: true })]));
      const changes = profileChanges(values, initial);
      for (const key of ['shareChat', 'aboutMe']) {
        if (changes[key] === initial[key]) delete changes[key];
      }
      if (changes.areas?.length === initial.areas.length && changes.areas.every((area) => initial.areas.includes(area))) {
        delete changes.areas;
      }
      if (draftPhoto !== undefined) changes.photo = draftPhoto?.slice(photoPrefix.length) ?? null;
      return advance(changes);
    });
  }

  const { summary, detail } = steps[step - 1];
  return (
    <>
      <main className="setup-wizard" aria-labelledby="setup-title" tabIndex={0}>
        <div className="mb-5">
          <p className="subtitle">{summary}</p>
          {detail && <p className="note mt-4">{detail}</p>}
        </div>
        {step === 4 ? (
          <>
            {availability.error && <RequestError onRetry={availability.refresh}>{availability.error}</RequestError>}
            {!availability.data && !availability.error && <Loading />}
            {availability.data && (
              <FreeTimeEditor data={availability.data} api={api} save={save} formId={setupFormId}
                onSave={(hasFreeTime) => advance({}, !hasFreeTime)} />
            )}
          </>
        ) : (
          <form id={setupFormId} className="grid gap-4" onSubmit={submit}>
            {step === 2 && <Field label="Display name" name="displayName" autoComplete="nickname" required maxLength={80}
              value={form.displayName.get()} disabled={pending} onChange={(event) => form.displayName.set(event.target.value)} />}
            {step === 5 && <MeetupAreas form={form} disabled={pending} />}
            {step === 6 && <SharingFields form={form} crew={crew} member={member} disabled={pending} withContactFields />}
            {step === 7 && (
              <>
                <Field as="textarea" label="About Me" name="aboutMe" optional rows={4} maxLength={aboutMeMaxLength}
                  hint="For example, “I like morning walks and I’m always up for coffee.”" className="resize-y"
                  value={form.aboutMe.get()} disabled={pending} onChange={(event) => form.aboutMe.set(event.target.value)} />
                <ProfilePhotoPicker displayName={member.displayName} savedPhoto={member.photoUrl}
                  draftPhoto={draftPhoto} setDraftPhoto={setDraftPhoto} photoAction={photoAction} disabled={pending}>
                  <p className="mt-2 text-xs text-muted">
                    A photo helps the crew put a face to your name and makes introductions feel more personal. It’s encouraged and completely optional.
                    If you don’t have a photo, we’ll show your initials. You can add or change your photo anytime in your Profile Settings.
                  </p>
                </ProfilePhotoPicker>
              </>
            )}
          </form>
        )}
      </main>
      <footer className="setup-footer">
        <Feedback action={save} />
        <div className="setup-actions">
          <Button variant="quiet" disabled={pending || step === 1} onClick={back}>Back</Button>
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            {step >= 4 && <Button variant="quiet" disabled={pending}
              onClick={() => save.run(() => advance({}, step === 4 ? true : undefined))}>Skip for now</Button>}
            <Button type="submit" form={setupFormId} disabled={pending || (step === 4 && !availability.data)}>
              {step === steps.length ? 'Finish setup' : 'Continue'}
            </Button>
          </div>
        </div>
      </footer>
    </>
  );
}
