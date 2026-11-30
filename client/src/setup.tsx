import { useHookstate } from '@hookstate/core';
import { Calendar, CalendarDays, Lock, MessageCircle, Phone, Repeat, UsersRound, type LucideIcon } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import { aboutMeMaxLength } from '../../server/src/profile-limits.ts';
import { requireJson, useAction, useResource } from './api';
import type { AppContext, Member } from './app-types';
import { FreeTimeEditor, type Availability } from './free-time';
import { setupDestination } from './navigation.ts';
import { notificationSummary, NotificationSettings, useNotifications } from './notifications';
import { MeetupAreas, profileChanges, profileForm, ProfilePhotoPicker, SharingFields, type ProfileChanges } from './profile';
import { photoPrefix } from './profile-photo.ts';
import { Brand, Button, Feedback, Field, Loading, RequestError } from './ui';

const notificationsStepId = 8;
type Step = {
  id: number | 'crewCode'; title: string; summary: string; connection?: string; invitation?: string; independence?: string;
  featuresTitle?: string; features?: { title: string; Icon: LucideIcon; description: string }[];
  rules?: [title: string, description: string][]; followUp?: string;
};

const steps: Step[] = [
  {
    id: 1,
    title: 'Welcome to Virtue Crew.',
    summary: 'We’re glad you’re here. Virtue Crew is a private, invite-only community for people in recovery who share a connection to Virtue.',
    connection: 'Whether you’re here to chat, meet up, or simply stay connected, this is a place to find encouragement and support one another along the way.',
    invitation: 'We encourage you to get involved, make new connections, and be part of the crew. There’s always room for you here.',
    independence: 'Virtue Crew is independent and is not affiliated with or endorsed by Virtue Recovery Center. No Virtue Recovery Center staff are members or have access to the site.',
    featuresTitle: 'What you can do with Virtue Crew',
    features: [
      {
        title: 'Stay Connected',
        Icon: UsersRound,
        description: 'Staying connected is one of the most important parts of recovery. Virtue Crew helps us keep in touch and support each other in staying sober.',
      },
      {
        title: 'Meetups',
        Icon: CalendarDays,
        description: 'Plan or join an in-person or virtual meetup. Virtue Crew finds where members’ schedules overlap and suggests days and times when the most people can meet.',
      },
      {
        title: 'Chat',
        Icon: MessageCircle,
        description: 'Send a message to the whole crew or talk privately with one person.',
      },
      {
        title: 'Reach Out',
        Icon: Phone,
        description: 'Need someone to talk to? Open Crew and look for the ‘Available to call’ badge. Members choose when to show it.',
      },
      {
        title: 'Privacy',
        Icon: Lock,
        description: 'You choose how much to share. Keep your phone number and email private, or share them with selected members or the whole crew.',
      },
    ],
  },
  {
    id: 'crewCode',
    title: 'The Crew Code',
    summary: 'This is our space. Let’s keep it a place where everyone feels comfortable, respected, and supported.',
    rules: [
      ['Keep it in the crew.', 'Respect each other’s privacy. Don’t share screenshots, conversations, or personal information outside the crew. While confidentiality is a shared expectation, it cannot be guaranteed. Be mindful of what you choose to share.'],
      ['Speak from experience.', 'Share what’s worked for you. Listen without judgment, and avoid telling others how they should recover.'],
      ['Respect each other.', 'We’re all at different points in our recovery. There’s no competition, hierarchy, or single right way to recover.'],
      ['Come as you are.', 'You don’t have to be having a good day to be here. It’s okay to struggle, ask for support, or simply listen.'],
      ['Protect the space.', 'No harassment, discrimination, solicitation, or promotion of substance use.'],
      ['Know our limits.', 'We’re peers, not professionals acting in a clinical capacity. The crew is not a substitute for treatment, medical advice, or emergency support.'],
    ],
  },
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
    summary: 'Times are shown in Pacific time. Your exact hours stay private. You can update your availability anytime in My Free Time.',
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
  { id: notificationsStepId, title: 'Notifications', summary: notificationSummary },
];

const setupFormId = 'setup-step-form';
const fieldsForStep: Partial<Record<Step['id'], (keyof ReturnType<typeof profileForm>)[]>> = {
  2: ['displayName'], 5: ['areas'], 6: ['phone', 'email', 'phoneAudience', 'emailAudience', 'phoneMemberIds', 'emailMemberIds', 'shareChat'], 7: ['aboutMe'],
};

export function SetupWizard() {
  const { member, setMember, api, crew } = useOutletContext<AppContext>();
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
  const notifications = useNotifications(api, member.id, step.id === notificationsStepId);
  const closeDisabled = save.pending || member.setupOnNextOpen || notifications.action.pending;
  const { title } = step;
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
    document.title = title + ' · Virtue Crew';
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [title]);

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
    setMember(updated);
    if (nextStep) setStepIndex(stepIndex + 1);
    else navigate(setupDestination(params, updated), { replace: true, state: { setupComplete: true } });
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
        <h1 id="setup-title" ref={heading} tabIndex={-1} aria-describedby="setup-step-count">{title}</h1>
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
  const { id: step, summary, connection, invitation, independence, featuresTitle, features, followUp, rules } = data;
  const [initial] = useState(() => profileForm(member));
  const form = useHookstate(() => profileForm({
    ...member, displayName: step === 2 && member.setupNamePending ? '' : member.displayName,
  }));
  const availability = useResource<Availability>(step === 4 ? '/me/availability' : null, api);

  const photoAction = useAction();
  const [draftPhoto, setDraftPhoto] = useState<string | null>();
  const pending = save.pending || photoAction.pending || notifications.action.pending;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    save.run(() => {
      const values = Object.fromEntries((fieldsForStep[step] ?? []).map((key) => [key, form[key].get({ noproxy: true })]));
      const changes = profileChanges(values, initial);
      for (const key of ['shareChat', 'aboutMe'] as const) {
        if (changes[key] === initial[key]) delete changes[key];
      }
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
        <div className="mb-5">
          <p className="subtitle">{summary}</p>
          {connection && <p className="subtitle mt-3">{connection}</p>}
          {invitation && <p className="subtitle mt-3">{invitation}</p>}
          {independence && (
            <>
              <hr className="my-4 border-border" />
              <p className="subtitle mt-3 text-[0.8125rem] font-bold leading-5">{independence}</p>
            </>
          )}
        </div>
        {rules && (
          <div className="grid gap-4">
            {rules.map(([title, description]) => (
              <div key={title}>
                <h2>{title}</h2>
                <p className="mt-1 text-muted">{description}</p>
              </div>
            ))}
          </div>
        )}
        {features && (
          <section className="panel" aria-labelledby="setup-features">
            <h2 id="setup-features">{featuresTitle}</h2>
            <div className="mt-3 divide-y divide-border">
              {features.map(({ title, Icon, description }) => (
                <div key={title} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                  <Icon size={18} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
                  <div>
                    <h3>{title}</h3>
                    <p className="mt-1 text-sm text-muted">{description}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
        {followUp && <p className="subtitle mt-4">{followUp}</p>}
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
              hint="This is the name the crew will see. A first name or nickname is fine."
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
            {step === notificationsStepId && <NotificationSettings notifications={notifications} disabled={pending} />}
          </form>
        )}
      </main>
      <footer className="setup-footer">
        <Feedback action={save} />
        <div className="setup-actions">
          <Button variant="quiet" disabled={pending || step === 1} onClick={back}>Back</Button>
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            {typeof step === 'number' && [4, 5, 6].includes(step) && <Button variant="quiet" disabled={pending}
              onClick={() => save.run(() => advance({}, step === 4 ? true : undefined))}>Skip for now</Button>}
            <Button type="submit" form={setupFormId} disabled={pending || (step === 4 && !availability.data)}>
              {finished ? 'Finish setup' : 'Continue'}
            </Button>
          </div>
        </div>
      </footer>
    </>
  );
}
