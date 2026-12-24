import { useHookstate } from '@hookstate/core';
import { Calendar, CalendarDays, Clock, MapPin, Repeat, UserRound } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import { aboutMeMaxLength } from '../../server/src/profile-limits.ts';
import { requireJson, useAction, useResource } from './api';
import type { AppContext, Member } from './app-types';
import { crewCode, crewWelcome, StepContent, type StepCopy } from './crew-information';
import { FreeTimeEditor, type Availability } from './free-time';
import { notificationStepHasGuidance, SetupNotifications, useNotifications } from './notifications';
import { MeetupAreas, profileChanges, profileForm, ProfilePhotoPicker, ProfileTimeZone, SharingFields, type ProfileChanges } from './profile';
import { photoPrefix } from './profile-photo.ts';
import { rememberTimeZoneChoice } from './time-zone-prompt';
import { Brand, Button, Feedback, Field, Loading, RequestError } from './ui';

const notificationsStepId = 8;
type Step = StepCopy & { id: number | 'crewCode'; followUp?: string };

const steps: Step[] = [
  { id: 1, ...crewWelcome },
  { id: 'crewCode', ...crewCode },
  {
    id: 2,
    title: 'What should the crew call you?',
    summary: 'You can change your display name anytime in your Profile Settings.',
  },
  {
    id: 3,
    title: 'How your free time works',
    summary: 'Your exact hours stay private. We use them to suggest meetup times, and you choose whether to go.',
    followUp: 'On the next screen, you can add your free time or skip it for now. You can add or change your hours anytime in My Free Time.',
    featuresTitle: 'Two ways to add free time',
    featuresTitleIcon: CalendarDays,
    features: [
      {
        title: 'Every week',
        Icon: Repeat,
        description: 'Free every Tuesday evening? Enter your hours once, and they’ll repeat every Tuesday.',
      },
      {
        title: 'Just one day',
        Icon: Calendar,
        description: 'Free this Saturday afternoon? Add it for that day only.',
      },
    ],
  },
  {
    id: 4,
    title: 'Add your free time',
    summary: 'Your exact hours stay private. You can update your availability anytime in My Free Time.',
  },
  {
    id: 5,
    title: 'Where would you like to meet?',
    summary: 'Choose any areas that work for you, including Virtual. Your choices are private and you can change them anytime in your Profile Settings.',
  },
  {
    id: 6,
    title: 'Choose what you share',
    summary: 'Your phone number and email are optional. You choose who can see each one. You can change these choices anytime in your Profile Settings.',
  },
  {
    id: 7,
    title: 'Tell the crew a little about you',
    summary: 'Only crew members can see your bio. You can leave this blank for now. You can add or edit your bio anytime in your Profile Settings.',
  },
  {
    id: notificationsStepId,
    title: 'Hear about what matters',
    summary: 'Turn on the essentials for this device. Everything else stays off.',
  },
];

const setupFormId = 'setup-step-form';
const fieldsForStep: Partial<Record<Step['id'], (keyof ReturnType<typeof profileForm>)[]>> = {
  2: ['displayName'], 5: ['areas'],
  6: ['phone', 'email', 'phoneAudience', 'emailAudience', 'phoneMemberIds', 'emailMemberIds', 'shareChat',
    'showMeetupAttendance', 'sobrietyDate', 'showSobrietyDate', 'celebrateSobrietyMilestones'],
  7: ['aboutMe', 'homeTimeZone'],
};

export function SetupWizard() {
  const { member, setMember, api, crew, showSaveSuccess } = useOutletContext<AppContext>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [stepIndex, setStepIndex] = useState(() => {
    if (member.setupOnNextOpen || !member.setupStep) return 0;
    const resumeId = member.setupAtCrewCode ? 'crewCode' : member.setupStep;
    return steps.findIndex(({ id }) => id === resumeId);
  });
  const save = useAction();
  const shell = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const step = steps[stepIndex];
  const notifications = useNotifications(api, member.id, showSaveSuccess, step.id === notificationsStepId);
  const closeDisabled = save.pending || member.setupOnNextOpen || notifications.action.pending || notifications.timingSaving;
  const nextStep = steps[stepIndex + 1];

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const frame = shell.current;
    if (!viewport || !frame) return;
    const resize = () => frame.style.setProperty('--setup-viewport-height',
      viewport.scale === 1 ? viewport.height + 'px' : '100dvh');
    resize();
    viewport.addEventListener('resize', resize);
    return () => viewport.removeEventListener('resize', resize);
  }, []);

  async function startScheduledSetup() {
    const updated = requireJson(await api<Member>('/me/setup/start', { method: 'POST' }));
    if (heading.current) setMember(updated);
  }

  useLayoutEffect(() => {
    if (member.setupOnNextOpen) {
      save.run(startScheduledSetup);
      return;
    }
    if (member.setupStep) return;
    save.run(async () => {
      const updated = requireJson(await api<Member>('/me', { method: 'PATCH', body: { setupStep: 1 } }));
      if (heading.current) setMember(updated);
    });
  }, []);

  useLayoutEffect(() => {
    document.title = step.title + ' · Virtue Crew';
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [step.title]);

  async function advance(values: ProfileChanges = {}, skippedFreeTime?: boolean) {
    if (member.setupOnNextOpen) await startScheduledSetup();
    const body: ProfileChanges & { setupStep: number; setupAtCrewCode?: boolean; setupSkippedFreeTime?: boolean } = {
      ...values, setupStep: nextStep?.id === 'crewCode' ? 1 : nextStep?.id ?? 0,
    };
    if (nextStep?.id === 'crewCode') {
      body.setupAtCrewCode = true;
    }
    if (skippedFreeTime !== undefined) body.setupSkippedFreeTime = skippedFreeTime;

    const updated = requireJson(await api<Member>('/me', { method: 'PATCH', body }));
    if (!heading.current) return;
    if (body.homeTimeZone !== undefined) rememberTimeZoneChoice(updated);
    setMember(updated);
    if (nextStep) setStepIndex(stepIndex + 1);
    else navigate('/', { replace: true });
  }

  return (
    <div className="shell-width setup-shell" ref={shell}>
      <header className="setup-header">
        <div className="flex items-center justify-between gap-2">
          <Brand />
          {closeDisabled ? <Button variant="setup-close" disabled>Close setup</Button> : (
            <Link to="/profile" state={params.has('next') ? { setupSearch: params.toString() } : undefined}
              className="button setup-close">Close setup</Link>
          )}
        </div>
        <p className="eyebrow mt-1" id="setup-step-count">Step {stepIndex + 1} of {steps.length}</p>
        <h1 id="setup-title" ref={heading} tabIndex={-1} aria-describedby="setup-step-count">{step.title}</h1>
        <progress className="setup-progress" aria-label="Setup progress" value={stepIndex + 1} max={steps.length} />
      </header>
      <SetupStep key={step.id} data={step} member={member} crew={crew} api={api} save={save} notifications={notifications}
        advance={advance} finished={!nextStep} back={() => {
          save.clear();
          setStepIndex(stepIndex - 1);
        }} />
    </div>
  );
}

type SetupStepProps = Pick<AppContext, 'member' | 'crew' | 'api'> & {
  data: Step; save: ReturnType<typeof useAction>; advance: (values?: ProfileChanges, skippedFreeTime?: boolean) => Promise<void>;
  back: () => void; finished: boolean; notifications: ReturnType<typeof useNotifications>;
};

function SetupStep({ data, member, crew, api, save, advance, back, finished, notifications }: SetupStepProps) {
  const { id: step, followUp } = data;
  const [initial] = useState(() => profileForm(member));
  const form = useHookstate(() => profileForm({
    ...member, displayName: step === 2 && member.setupNamePending ? '' : member.displayName,
  }));
  const availability = useResource<Availability>(step === 4 ? '/me/availability' : null, api);

  const photoAction = useAction();
  const [draftPhoto, setDraftPhoto] = useState<string | null>();
  const [skipping, setSkipping] = useState(false);
  const [notificationsCustomized, setNotificationsCustomized] = useState(false);
  const pending = save.pending || photoAction.pending || notifications.action.pending || notifications.timingSaving;
  const finishAsSkip = step === notificationsStepId && !notificationsCustomized &&
    !notifications.categories.length && !notificationStepHasGuidance(notifications);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setSkipping(false);
    save.run(() => {
      const values = Object.fromEntries((fieldsForStep[step] ?? []).map((key) => [key, form[key].get({ noproxy: true })]));
      const changes = profileChanges(values, initial);
      if (changes.aboutMe === initial.aboutMe) delete changes.aboutMe;
      if (changes.areas?.length === initial.areas.length && changes.areas.every((area) => initial.areas.includes(area))) {
        delete changes.areas;
      }
      if (draftPhoto !== undefined) changes.photo = draftPhoto?.slice(photoPrefix.length) ?? null;
      return advance(changes);
    });
  }

  return (
    <>
      <main className="setup-wizard" aria-labelledby="setup-title" tabIndex={0}>
        <StepContent data={data} cards />
        {followUp && <p className="subtitle mt-4">{followUp}</p>}
        {finished && <p className="mb-4 text-sm text-muted">
          Questions? {pending ? 'Help & FAQ' : <Link to="/help" className="text-link">Help & FAQ</Link>} is always in Profile → Account.
          If you open it now, use your browser or device’s Back button to return.
        </p>}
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
            {step === 2 && <section className="panel">
              <h2 className="mb-4 flex items-center gap-2 text-base font-semibold [&>svg]:text-primary"><UserRound aria-hidden="true" className="size-4" />Your name</h2>
              <Field label="Display name" name="displayName" autoComplete="nickname" required maxLength={80}
                hint="This is the name the crew will see. A first name or nickname is fine."
                value={form.displayName.get()} disabled={pending} onChange={(event) => form.displayName.set(event.target.value)} />
            </section>}
            {step === 5 && <section className="panel">
              <h2 className="mb-4 flex items-center gap-2 text-base font-semibold [&>svg]:text-primary"><MapPin aria-hidden="true" className="size-4" />Meetup preferences</h2>
              <MeetupAreas form={form} disabled={pending} />
            </section>}
            {step === 6 && <SharingFields form={form} crew={crew} member={member} disabled={pending} withContactFields />}
            {step === 7 && (
              <>
                <section className="panel">
                  <h2 className="mb-4 flex items-center gap-2 text-base font-semibold [&>svg]:text-primary"><UserRound aria-hidden="true" className="size-4" />About you</h2>
                  <div className="grid gap-4">
                    <Field as="textarea" label="About Me" name="aboutMe" optional rows={4} maxLength={aboutMeMaxLength}
                      hint="For example, “I like morning walks and I’m always up for coffee.”" className="resize-y"
                      value={form.aboutMe.get()} disabled={pending} onChange={(event) => form.aboutMe.set(event.target.value)} />
                    <ProfilePhotoPicker displayName={member.displayName} savedPhoto={member.photoUrl}
                      draftPhoto={draftPhoto} setDraftPhoto={setDraftPhoto} photoAction={photoAction} disabled={pending}>
                      <p className="mt-2 text-sm text-muted">
                        A photo helps the crew put a face to your name and makes introductions feel more personal. It’s encouraged and completely optional.
                        If you don’t have a photo, we’ll show your initials. You can add or change your photo anytime in your Profile Settings.
                      </p>
                    </ProfilePhotoPicker>
                  </div>
                </section>
                <section className="panel">
                  <h2 className="mb-4 flex items-center gap-2 text-base font-semibold [&>svg]:text-primary"><Clock aria-hidden="true" className="size-4" />Time zone</h2>
                  <ProfileTimeZone form={form} disabled={pending} />
                </section>
              </>
            )}
            {step === notificationsStepId && <SetupNotifications notifications={notifications} disabled={save.pending || photoAction.pending}
              customized={notificationsCustomized} onCustomize={() => setNotificationsCustomized(true)} />}
          </form>
        )}
      </main>
      <footer className="setup-footer">
        <Feedback action={save} />
        <div className="setup-actions">
          <Button variant="quiet" disabled={pending || step === 1} onClick={back}>Back</Button>
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            {typeof step === 'number' && [4, 5, 6].includes(step) && <Button variant="quiet" disabled={pending} pending={save.pending && skipping}
              onClick={() => {
                setSkipping(true);
                void save.run(() => advance({}, step === 4 ? true : undefined)).finally(() => setSkipping(false));
              }}>Skip for now</Button>}
            <Button type="submit" form={setupFormId} pending={save.pending && !skipping} disabled={pending || (step === 4 && !availability.data)}>
              {finished ? (finishAsSkip ? 'Skip for Now' : 'Finish Setup') : 'Continue'}
            </Button>
          </div>
        </div>
      </footer>
    </>
  );
}
