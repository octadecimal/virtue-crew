import { useDialogViewport } from './dialog-viewport';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { useHookstate, type Immutable, type State } from '@hookstate/core';
import { CalendarDays, Clock, Contact, Heart, ListChecks, Lock, LogOut, MapPin, Trash2, UserRound, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useOutletContext } from 'react-router-dom';
import { aboutMeMaxLength } from '../../server/src/profile-limits.ts';
import { request, requireJson, useAction } from './api';
import type { AppContext, ContactAudience, CrewMember, Member } from './app-types';
import { isAndroid } from './native';
import { revealNavigationLink } from './navigation';
import { clearDeviceNotifications, NotificationSettings, useNotifications } from './notifications';
import { photoPrefix, photoTypes, preparePhoto } from './profile-photo.ts';
import { timeZoneOptions, zonedInput } from './time.ts';
import { rememberTimeZoneChoice } from './time-zone-prompt';
import { Avatar, Button, Feedback, Field, Intro, Loading, RequestError, Setting } from './ui';

const areas = ['Northwest', 'Southwest', 'Eastside', 'Henderson', 'Summerlin', 'Virtual'];
const contactFields = ['phone', 'email'] as const;
const memberNames = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });
const profileTabs = { about: 'About you', privacy: 'Privacy', notifications: 'Notifications', account: 'Account' } as const;
type ProfileTab = keyof typeof profileTabs;
const tabOrder = Object.keys(profileTabs) as ProfileTab[];

type ContactFieldName = typeof contactFields[number];
type ProfileValues = Pick<Member, 'displayName' | 'phone' | 'email' | 'aboutMe' | 'areas' | 'phoneAudience' | 'emailAudience'
  | 'phoneMemberIds' | 'emailMemberIds' | 'shareChat' | 'showMeetupAttendance' | 'homeTimeZone'
  | 'sobrietyDate' | 'showSobrietyDate' | 'celebrateSobrietyMilestones'>;
export type ProfileChanges = { [Key in keyof ProfileValues]?: Immutable<ProfileValues[Key]> } & {
  photo?: string | null;
  phoneExpectedMemberIds?: readonly number[];
  emailExpectedMemberIds?: readonly number[];
};
type ProfileForm = State<ProfileValues>;
type DraftPhoto = string | null | undefined;

export function profileForm({
  displayName, phone, email, aboutMe, areas, phoneAudience, emailAudience, phoneMemberIds, emailMemberIds, shareChat, homeTimeZone,
  sobrietyDate, showSobrietyDate, celebrateSobrietyMilestones, showMeetupAttendance,
}: ProfileValues): ProfileValues {
  return { displayName, phone, email, aboutMe, areas, phoneAudience, emailAudience, phoneMemberIds, emailMemberIds, shareChat, homeTimeZone,
    sobrietyDate, showSobrietyDate, celebrateSobrietyMilestones, showMeetupAttendance };
}

export function profileChanges(values: ProfileChanges, member: ProfileValues): ProfileChanges {
  const body: ProfileChanges = { ...values };
  for (const key of ['homeTimeZone', 'shareChat', 'showMeetupAttendance', 'sobrietyDate', 'showSobrietyDate', 'celebrateSobrietyMilestones'] as const) {
    if (body[key] === member[key]) delete body[key];
  }
  for (const field of contactFields) {
    if (!(field in body)) continue;
    const audience = `${field}Audience` as const;
    const memberIds = `${field}MemberIds` as const;
    const ids = body[memberIds];
    const sameAudience = body[audience] === member[audience];
    if (body[field] === member[field]) delete body[field];
    if (body[audience] !== 'selected'
      || (sameAudience && ids?.length === member[memberIds].length
        && ids.every((id) => member[memberIds].includes(id)))) {
      delete body[memberIds];
    } else {
      body[`${field}ExpectedMemberIds`] = member[memberIds];
    }
    if (sameAudience) delete body[audience];
  }
  return body;
}

function profileSections({ displayName, aboutMe, areas, homeTimeZone, ...privacy }: ProfileValues) {
  return { about: { displayName, aboutMe, areas, homeTimeZone }, privacy };
}

export function Profile() {
  const { member, setMember, api, crew, showSaveSuccess } = useOutletContext<AppContext>();
  const location = useLocation();
  const navigate = useNavigate();
  const requestedTab = tabOrder.find((section) => location.hash === `#${section}`) ?? (location.hash ? null : 'about');
  const [tab, setTab] = useState<ProfileTab>(() => requestedTab ?? 'about');
  const lastLocation = useRef(location);
  const [destination, setDestination] = useState<ProfileTab | null>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const formElement = useRef<HTMLFormElement>(null);
  const form = useHookstate(profileForm(member));
  const [initial, setInitial] = useState(() => profileForm(member));
  useLayoutEffect(() => {
    form.homeTimeZone.set(member.homeTimeZone);
    setInitial(previous => previous.homeTimeZone === member.homeTimeZone ? previous : { ...previous, homeTimeZone: member.homeTimeZone });
  }, [member.homeTimeZone]);
  const save = useAction();
  const logout = useAction();
  const deletion = useAction();
  const viewportRef = useDialogViewport();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const notifications = useNotifications(api, member.id, showSaveSuccess);
  const photoAction = useAction();
  const [draftPhoto, setDraftPhoto] = useState<DraftPhoto>();
  const [nameEdited, setNameEdited] = useState(false);
  const photoBusy = save.pending || logout.pending || photoAction.pending || deletion.pending;
  const values = profileSections(form.get({ noproxy: true }));
  const saved = profileSections(initial);
  const aboutChanges: ProfileChanges = {};
  if (values.about.displayName !== saved.about.displayName || (member.setupNamePending && nameEdited)) {
    aboutChanges.displayName = values.about.displayName;
  }
  if (values.about.aboutMe !== saved.about.aboutMe) aboutChanges.aboutMe = values.about.aboutMe;
  if (values.about.homeTimeZone !== saved.about.homeTimeZone) aboutChanges.homeTimeZone = values.about.homeTimeZone;
  if (values.about.areas.length !== saved.about.areas.length
    || values.about.areas.some((area) => !saved.about.areas.includes(area))) aboutChanges.areas = values.about.areas;
  if (draftPhoto !== undefined && draftPhoto !== member.photoUrl) aboutChanges.photo = draftPhoto?.slice(photoPrefix.length) ?? null;
  const privacyChanges = profileChanges(values.privacy, initial);
  const changes = tab === 'about' ? aboutChanges : tab === 'privacy' ? privacyChanges : null;
  const dirty = Boolean(changes && Object.keys(changes).length);
  const replaceTabHash = useCallback((next: ProfileTab) => {
    const { pathname, search, state } = location;
    navigate({ pathname, search, hash: next === 'about' ? '' : `#${next}` }, { replace: true, state });
  }, [location, navigate]);

  useEffect(() => {
    if (photoBusy || lastLocation.current === location) return;
    lastLocation.current = location;
    if (!requestedTab || requestedTab === tab) return;
    if (dirty) {
      setDestination(requestedTab);
      replaceTabHash(tab);
    } else setTab(requestedTab);
  }, [dirty, location, photoBusy, replaceTabHash, requestedTab, tab]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function showTab(next: ProfileTab) {
    setDestination(null);
    setTab(next);
    replaceTabHash(next);
  }

  function selectTab(next: ProfileTab) {
    if (tab === next || photoBusy) return;
    save.clear();
    if (dirty) setDestination(next);
    else showTab(next);
  }

  function saveProfile(next?: ProfileTab) {
    if (photoBusy) return;
    void save.run(async () => {
      const invalid = formElement.current?.querySelector<HTMLInputElement>('input:invalid, textarea:invalid');
      if (invalid) throw new Error(invalid.validationMessage);
      const body = { ...changes };
      const updated = requireJson(await api<Member>('/me', { method: 'PATCH', body }));
      if (body.homeTimeZone !== undefined) rememberTimeZoneChoice(updated);
      form.set(profileForm(updated));
      setInitial(profileForm(updated));
      setMember(updated);
      setDraftPhoto(undefined);
      setNameEdited(false);
      crew.refresh();
      showSaveSuccess('Profile saved.');
      if (next) showTab(next);
    });
  }

  return (
    <div className={changes ? 'profile-page' : undefined} data-release-editing={photoBusy || dirty || undefined}>
      <Intro eyebrow="A little about you" title="Your profile">
        <p className="subtitle max-w-none">Help the crew recognize you. Choose how you’d like to stay in touch.</p>
        <p className="mt-4 flex items-center gap-2 rounded-xl border border-primary/25 bg-primary/10 px-4 py-3 text-xs">
          <Lock aria-hidden="true" className="size-4 shrink-0 text-primary" />
          Only Virtue Crew members can see your profile.
        </p>
      </Intro>
      <div className="subnav" role="tablist" aria-label="Profile sections" ref={tabs}
        onFocus={({ target }) => { if (target instanceof HTMLElement) revealNavigationLink(target); }}>
        {tabOrder.map((section, index) => (
          <button key={section} id={`profile-tab-${section}`} type="button" role="tab" aria-selected={tab === section}
            aria-controls={`profile-panel-${section}`} tabIndex={tab === section ? 0 : -1} disabled={photoBusy}
            onClick={() => selectTab(section)} onKeyDown={(event) => {
              const last = tabOrder.length - 1;
              const positions = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last };
              const position = positions[event.key as keyof typeof positions];
              if (typeof position !== 'number') return;
              event.preventDefault();
              tabs.current?.querySelectorAll('button')[position]?.focus();
            }}>{profileTabs[section]}</button>
        ))}
      </div>
      {tabOrder.filter((section) => section !== tab).map((section) => (
        <section key={section} role="tabpanel" hidden id={`profile-panel-${section}`} aria-labelledby={`profile-tab-${section}`} />
      ))}
      <section role="tabpanel" id={`profile-panel-${tab}`} aria-labelledby={`profile-tab-${tab}`} tabIndex={0}>
        {changes && (
          <form ref={formElement} onSubmit={(event) => { event.preventDefault(); saveProfile(); }}>
            {tab === 'about' ? (
              <div className="grid gap-6">
                <section className="panel" aria-labelledby="profile-about-heading">
                  <h2 id="profile-about-heading" className="mb-4 flex items-center gap-2 text-base font-semibold"><UserRound aria-hidden="true" className="size-4 text-primary" />Profile details</h2>
                  <div className="profile-fields">
                    <ProfilePhotoPicker displayName={form.displayName.get()} savedPhoto={member.photoUrl}
                      draftPhoto={draftPhoto} setDraftPhoto={setDraftPhoto} photoAction={photoAction} disabled={photoBusy} />
                    <div className="col-span-full">
                      <Field label="Display name" name="displayName" autoComplete="nickname" required maxLength={80}
                        hint="A first name or familiar nickname is enough." disabled={save.pending}
                        value={form.displayName.get()} onChange={(event) => {
                          form.displayName.set(event.target.value);
                          setNameEdited(true);
                        }} />
                    </div>
                    <div className="col-span-full">
                      <Field as="textarea" label="About Me" name="aboutMe" optional rows={4} maxLength={aboutMeMaxLength}
                        hint="A short introduction is encouraged but optional. Only crew members can see it." disabled={save.pending}
                        className="resize-y" value={form.aboutMe.get()} onChange={(event) => form.aboutMe.set(event.target.value)} />
                    </div>
                  </div>
                </section>
                <section className="panel" aria-labelledby="profile-preferences-heading">
                  <h2 id="profile-preferences-heading" className="mb-4 flex items-center gap-2 text-base font-semibold"><MapPin aria-hidden="true" className="size-4 text-primary" />Meetup preferences</h2>
                  <div className="grid gap-4"><MeetupAreas form={form} disabled={save.pending} /><ProfileTimeZone form={form} disabled={save.pending} /></div>
                </section>
              </div>
            ) : (
              <>
                <div className="note mb-4">
                  <p>Virtue Crew is invite-only. Choose who can see each of your contact details.</p>
                  <p className="mt-2">If you share call availability, members see a badge only during your saved free time. Your exact free-time windows stay private.</p>
                  <Link className="text-link mt-2 inline-block" to="/privacy">Read the privacy policy</Link>
                </div>
                <SharingFields form={form} crew={crew} member={member} disabled={save.pending} withContactFields profileCards />
              </>
            )}
            <div className="form-actions profile-save">
              <Button type="submit" disabled={photoBusy} pending={save.pending}>Save changes</Button>
              <Feedback action={save} />
            </div>
          </form>
        )}
        {tab === 'notifications' && <NotificationSettings notifications={notifications} title disabled={logout.pending}
          showSaveSuccess={showSaveSuccess} />}
        {tab === 'account' && <footer className="mt-6 grid gap-6 text-sm text-muted">
          <section className="panel">
            <h2 className="mb-4 flex items-center gap-2 text-base font-semibold text-foreground"><LogOut aria-hidden="true" className="size-4 text-primary" />Sign out</h2>
            <div className="grid gap-3">
              <p id="profile-sign-out-description">Sign out on this device. You can sign back in whenever you’re ready.</p>
              <Button variant="quiet" disabled={photoBusy || notifications.action.pending} pending={logout.pending} aria-describedby="profile-sign-out-description"
                onClick={() => logout.run(async () => {
                  await request('/auth/logout', { method: 'POST' }).catch((error) => {
                    if (error.status !== 401) throw error;
                  });
                  await clearDeviceNotifications().catch(() => {});
                  window.location.replace('/login');
                })}>Sign out</Button>
            </div>
            <Feedback action={logout} className="empty:mt-0 empty:min-h-0" />
          </section>
          <section className="panel">
            <h2 className="mb-4 flex items-center gap-2 text-base font-semibold text-foreground"><ListChecks aria-hidden="true" className="size-4 text-primary" />Setup</h2>
            <div className="grid gap-3">
            <p id="profile-setup-description">
              {member.setupStep ? 'Continue the setup wizard from where you left off.' : 'Walk through your profile, sharing preferences, and availability again.'}
            </p>
            <Link to={{ pathname: '/setup', search: location.state?.setupSearch }} className="button quiet" aria-describedby="profile-setup-description">
              {member.setupStep ? 'Resume setup' : 'Rerun Setup Wizard'}
            </Link>
            </div>
          </section>
          <AlertDialog.Root open={deleteOpen} onOpenChange={(open) => {
            if (deletion.pending) return;
            setDeleteOpen(open);
            if (!open) { setCurrentPassword(''); deletion.clear(); }
          }}>
            <section className="panel grid gap-3">
              <h2 className="flex items-center gap-2 text-base font-semibold text-foreground"><Trash2 aria-hidden="true" className="size-4 text-error" />Delete account</h2>
              <div>
                <p id="profile-delete-description">Your account and associated data will be deleted. You’ll review the details and confirm with your password.</p>
                <p id="profile-delete-warning" className="mt-1 text-[11px] font-semibold text-error">
                  WARNING: Deleting your account is permanent and cannot be undone.
                </p>
              </div>
              <AlertDialog.Trigger asChild>
                <Button variant="danger-quiet" disabled={photoBusy || notifications.action.pending}
                  aria-describedby="profile-delete-description profile-delete-warning">Delete my account</Button>
              </AlertDialog.Trigger>
            </section>
            <AlertDialog.Portal>
              <AlertDialog.Overlay className="dialog-overlay" />
              <AlertDialog.Content ref={viewportRef} className="dialog form-dialog" onEscapeKeyDown={(event) => { if (deletion.pending) event.preventDefault(); }}>
                <AlertDialog.Title asChild><h2>Delete my account?</h2></AlertDialog.Title>
                <AlertDialog.Description className="subtitle">This cannot be undone. Your profile, availability, RSVPs, access links, sessions, notifications, Crew Chat messages, and announcements will be deleted. Meetups you organized and their RSVPs will be deleted. Your entire direct conversations, including the other person's messages, will be deleted for both people. Recent activity log entries remain for up to 90 days, and earlier backups may retain copies.</AlertDialog.Description>
                <form onSubmit={(event) => {
                  event.preventDefault();
                  void deletion.run(async () => {
                    await request('/me', { method: 'DELETE', body: { currentPassword } });
                    await clearDeviceNotifications().catch(() => {});
                    window.location.replace('/login');
                  });
                }}>
                  <div className="mt-4"><Field label="Your current password" type="password" autoComplete="current-password" required maxLength={128} disabled={deletion.pending} value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} /></div>
                  <Feedback action={deletion} />
                  <div className="dialog-actions">
                    <AlertDialog.Cancel asChild><Button variant="quiet" disabled={deletion.pending}>Cancel</Button></AlertDialog.Cancel>
                    <Button type="submit" variant="danger" disabled={deletion.pending} pending={deletion.pending}>Delete my account</Button>
                  </div>
                </form>
              </AlertDialog.Content>
            </AlertDialog.Portal>
          </AlertDialog.Root>
        </footer>}
      </section>
      <AlertDialog.Root open={destination !== null} onOpenChange={(open) => {
        if (!open && !save.pending) setDestination(null);
      }}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="dialog-overlay" />
          <AlertDialog.Content className="dialog" onEscapeKeyDown={(event) => { if (save.pending) event.preventDefault(); }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              tabs.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
            }}>
            <AlertDialog.Title asChild><h2 className="pr-10">You have unsaved changes</h2></AlertDialog.Title>
            <AlertDialog.Cancel asChild>
              <Button variant="quiet" className="absolute right-2 top-2 !min-h-11 !min-w-11 !px-2" aria-label="Close" disabled={save.pending}>
                <X aria-hidden="true" className="size-5" />
              </Button>
            </AlertDialog.Cancel>
            <AlertDialog.Description className="subtitle mt-2">
              Save or discard your changes before switching to {destination && profileTabs[destination]}.
            </AlertDialog.Description>
            <Feedback action={save} />
            <div className="dialog-actions">
              <Button disabled={save.pending} pending={save.pending} onClick={() => { if (destination) saveProfile(destination); }}>
                Save and continue
              </Button>
              <Button variant="quiet" disabled={save.pending} onClick={() => {
                if (!destination || (tab !== 'about' && tab !== 'privacy')) return;
                form.merge(saved[tab]);
                if (tab === 'about') {
                  setDraftPhoto(undefined);
                  setNameEdited(false);
                  photoAction.clear();
                }
                save.clear();
                showTab(destination);
              }}>Discard changes</Button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}

type ProfilePhotoPickerProps = {
  displayName: string; savedPhoto: string | null; draftPhoto: DraftPhoto; setDraftPhoto: (value: DraftPhoto) => void;
  photoAction: ReturnType<typeof useAction>; disabled: boolean; children?: ReactNode;
};

export function ProfilePhotoPicker({ displayName, savedPhoto, draftPhoto, setDraftPhoto, photoAction, disabled, children }: ProfilePhotoPickerProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const choosePhoto = useRef<HTMLButtonElement>(null);
  const labelId = useId();
  const hintId = useId();
  const photoUrl = draftPhoto === undefined ? savedPhoto : draftPhoto;

  return (
    <div className="profile-photo col-span-full" role="group" aria-labelledby={labelId} aria-describedby={hintId}>
      <Avatar className="profile-avatar" displayName={displayName} photoUrl={photoUrl} />
      <div>
        <strong id={labelId} className="text-xs">Profile photo</strong>
        <div className="profile-photo-actions">
          <input ref={fileInput} type="file" accept={photoTypes} hidden disabled={disabled}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) photoAction.run(async () => setDraftPhoto(await preparePhoto(file)));
            }} />
          <Button ref={choosePhoto} variant="quiet" disabled={disabled} pending={photoAction.pending} onClick={() => fileInput.current?.click()}>
            {photoUrl ? 'Change photo' : 'Choose photo'}
          </Button>
          {photoUrl && <Button variant="quiet" disabled={disabled} onClick={() => {
            photoAction.clear();
            setDraftPhoto(null);
            choosePhoto.current?.focus();
          }}>Remove</Button>}
        </div>
        <p className="hint mt-1.5" id={hintId}>Only crew members can see your photo.</p>
        {children}
        {photoAction.error && <Feedback action={photoAction} />}
      </div>
    </div>
  );
}

const contactDetails = {
  phone: { label: 'Phone number', type: 'tel', autoComplete: 'tel', maxLength: 40 },
  email: { label: 'Email address', type: 'email', autoComplete: 'email', maxLength: 254 },
};

const audienceLabels = {
  phone: 'Who can see my phone number?',
  email: 'Who can see my email?',
};

function ContactField({ field, form, disabled, hint }: { field: ContactFieldName; form: ProfileForm; disabled: boolean; hint?: string }) {
  return (
    <Field {...contactDetails[field]} name={field} optional disabled={disabled} hint={hint}
      value={form[field].get()} onChange={(event) => form[field].set(event.target.value)} />
  );
}

export function ProfileTimeZone({ form, disabled }: { form: ProfileForm; disabled: boolean }) {
  const selected = form.homeTimeZone.get();
  const zones = useMemo(() => timeZoneOptions(selected), [selected]);
  return <Field as="select" label="Time Zone" name="homeTimeZone" value={selected} disabled={disabled}
    onChange={event => form.homeTimeZone.set(event.target.value)}
    hint="Weekly hours follow this time zone and keep the same clock times when you change it.">
    {zones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
  </Field>;
}

export function MeetupAreas({ form, disabled }: { form: ProfileForm; disabled: boolean }) {
  return (
    <fieldset className="col-span-full" aria-describedby="area-help" disabled={disabled}>
      <legend className="text-xs font-semibold">Preferred meetup areas <span className="optional">Optional</span></legend>
      <div className="mt-2 grid grid-cols-2 gap-2">
        {areas.map((area) => (
          <label key={area} className="area-option">
            <input type="checkbox" checked={form.areas.get().includes(area)} onChange={(event) => {
              form.areas.set((selected) => event.target.checked
                ? [...selected, area]
                : selected.filter((item) => item !== area));
            }} />
            {area}
          </label>
        ))}
      </div>
      <p id="area-help" className="hint mt-1.5">Choose any areas you’d like to meet in, or leave all unchecked. Your preferences are private.</p>
    </fieldset>
  );
}

type SharingFieldsProps = { form: ProfileForm; crew: AppContext['crew']; member: Member; disabled: boolean; withContactFields?: boolean; profileCards?: boolean };

export function SharingFields({ form, crew, member, disabled, withContactFields, profileCards }: SharingFieldsProps) {
  const [editingMembers, setEditingMembers] = useState<ContactFieldName | null>(null);
  const sobrietyDate = form.sobrietyDate.get();
  const showDate = form.showSobrietyDate.get();
  const celebrate = form.celebrateSobrietyMilestones.get();
  const { refresh } = crew;
  const otherMembers = (crew.data ?? []).filter((person) => person.id !== member.id);
  const names = new Map<string, number>();
  for (const { displayName } of otherMembers) {
    const key = displayName.toLowerCase();
    names.set(key, (names.get(key) ?? 0) + 1);
  }
  const peers = otherMembers.map((person) => {
    const ambiguousName = (names.get(person.displayName.toLowerCase()) ?? 0) > 1;
    const pickerName = ambiguousName ? `${person.displayName} · Member #${person.id}` : person.displayName;
    return { ...person, ambiguousName, pickerName };
  });
  useEffect(() => { refresh(); }, [refresh]);

  return (
    <div className={profileCards ? 'grid gap-6' : 'grid gap-7'}>
      <fieldset className={`${profileCards ? 'panel grid ' : ''}grid min-w-0 gap-4 [&>.setting]:min-h-[44px] [&>.setting]:border-0 [&>.setting]:p-0`}>
        <legend className={profileCards ? 'float-left mb-4 flex w-full items-center gap-2 text-base font-semibold [&>svg]:text-primary' : 'mb-3 text-[13px] font-semibold text-primary'}>{profileCards && <Heart aria-hidden="true" className="size-4" />}Sobriety</legend>
        <Field label="Sobriety date" name="sobrietyDate" type="date" optional disabled={disabled}
          max={zonedInput(Date.now(), member.homeTimeZone).date} value={sobrietyDate ?? ''}
          onChange={event => form.sobrietyDate.set(event.target.value || null)} />
        <Setting title="Show my sobriety date on my crew profile" disabled={disabled}
          description={`Sharing preview: ${sobrietyDate
            ? `Your sobriety date is ${showDate ? 'visible' : 'hidden'} on your crew profile.`
            : 'No sobriety date entered.'}`}
          checked={showDate} onCheckedChange={(checked) => form.showSobrietyDate.set(checked)} />
        <Setting title="Celebrate my milestones in Crew Chat" disabled={disabled}
          description={`Sharing preview: ${celebrate && sobrietyDate
            ? 'Celebrations mention you and share your milestone in Crew Chat, even if your date is hidden.'
            : celebrate
              ? 'Add a sobriety date to be mentioned in future milestone celebrations in Crew Chat.'
              : 'Future milestone celebrations are off.'} Past posts stay in chat.`}
          checked={celebrate} onCheckedChange={(checked) => form.celebrateSobrietyMilestones.set(checked)} />
      </fieldset>
      <fieldset className={`${profileCards ? 'panel grid ' : ''}grid min-w-0 gap-5`}>
        <legend className={profileCards ? 'float-left mb-4 flex w-full items-center gap-2 text-base font-semibold [&>svg]:text-primary' : 'mb-3 text-[13px] font-semibold text-primary'}>{profileCards && <Contact aria-hidden="true" className="size-4" />}Contact details</legend>
        {contactFields.map((field) => {
          const audience = form[`${field}Audience`];
          const memberIds = form[`${field}MemberIds`];
          return (
            <ContactSharing key={field} label={contactDetails[field].label}
              audienceLabel={withContactFields ? audienceLabels[field] : undefined}
              value={form[field].get()} audience={audience.get()} memberIds={memberIds.get()}
              input={withContactFields && <ContactField field={field} form={form} disabled={disabled} />}
              crew={crew} peers={peers} disabled={disabled}
              editing={editingMembers === field} onEdit={(open) => setEditingMembers(open ? field : null)}
              onChange={(value) => {
                audience.set(value);
                setEditingMembers(value === 'selected' ? field : null);
              }}
              onToggle={(id, checked) => memberIds.set((ids) => checked ? [...ids, id] : ids.filter((item) => item !== id))} />
          );
        })}
      </fieldset>
      <fieldset className={`${profileCards ? 'panel grid ' : ''}min-w-0 [&>.setting]:min-h-[44px] [&>.setting]:border-0 [&>.setting]:p-0`}>
        <legend className={profileCards ? 'float-left mb-4 flex w-full items-center gap-2 text-base font-semibold [&>svg]:text-primary' : 'mb-3 text-[13px] font-semibold text-primary'}>{profileCards && <Clock aria-hidden="true" className="size-4" />}Availability</legend>
        <Setting title="Show when I’m available to call"
          description="Let the crew know when you’re available to listen and offer support. Your badge follows your saved availability."
          checked={form.shareChat.get()} onCheckedChange={(checked) => form.shareChat.set(checked)} disabled={disabled} />
      </fieldset>
      {typeof form.showMeetupAttendance.get() === 'boolean' && <fieldset className={`${profileCards ? 'panel grid ' : ''}min-w-0 [&>.setting]:min-h-[44px] [&>.setting]:border-0 [&>.setting]:p-0`}>
        <legend className={profileCards ? 'float-left mb-4 flex w-full items-center gap-2 text-base font-semibold [&>svg]:text-primary' : 'mb-3 text-[13px] font-semibold text-primary'}>{profileCards && <CalendarDays aria-hidden="true" className="size-4" />}Meetups</legend>
        <Setting title="Show my name in meetup response lists"
          description="When turned off, you appear as “Crew member” in meetup response lists."
          checked={Boolean(form.showMeetupAttendance.get())} onCheckedChange={(checked) => form.showMeetupAttendance.set(checked)} disabled={disabled} />
      </fieldset>}
    </div>
  );
}

type Peer = CrewMember & { ambiguousName: boolean; pickerName: string };
type MemberPickerProps = {
  peers: Peer[]; crew: AppContext['crew']; memberIds: readonly number[]; disabled: boolean; onToggle: (id: number, checked: boolean) => void;
};
type ContactSharingProps = MemberPickerProps & {
  label: string; audienceLabel?: string; value: string; input?: ReactNode; audience: ContactAudience; editing: boolean;
  onEdit: (open: boolean) => void; onChange: (audience: ContactAudience) => void;
};

function ContactSharing({ label, audienceLabel, value, input, audience, memberIds, crew, peers, disabled, editing, onEdit, onChange, onToggle }: ContactSharingProps) {
  const id = useId();
  const editButton = useRef<HTMLButtonElement>(null);
  const names = crew.error ? [] : peers
    .filter(person => !person.blocked && memberIds.includes(person.id)).map(person => person.pickerName);
  const summary = !value.trim() ? `No ${label.toLowerCase()} entered.`
    : audience === 'onlyMe' ? 'Only you can see this.'
    : audience === 'everyone' ? 'Visible to everyone in Crew, including members who join later.'
    : !memberIds.length ? 'Only you can see this until you select someone.'
    : [
      names.length ? `Visible to ${memberNames.format(names)}.` : '',
      memberIds.length > names.length ? 'Some selected members are unavailable.' : '',
    ].filter(Boolean).join(' ');
  const blockedNote = value.trim() && audience === 'everyone' && peers.some(person => person.blocked) ? ' Blocks still apply.' : '';

  return (
    <div>
      {input}
      <div className={`flex flex-wrap items-center justify-between gap-x-5 gap-y-2${input ? ' mt-3' : ''}`}>
        <div className="min-w-0">
          <label htmlFor={id} className="block text-xs font-semibold">{audienceLabel ?? <>{label}<span className="sr-only"> audience</span></>}</label>
          {!input && value && <p className="hint mt-1 break-all">{value}</p>}
        </div>
        <select id={id} aria-describedby={`${id}-preview`} className="control !w-auto max-w-full" value={audience} disabled={disabled}
          onChange={(event) => {
            const selected = event.target.value;
            if (selected === 'onlyMe' || selected === 'selected' || selected === 'everyone') onChange(selected);
          }}>
          <option value="onlyMe">Nobody</option>
          <option value="selected">Selected members</option>
          <option value="everyone">Everyone in Crew</option>
        </select>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3">
        <p id={`${id}-preview`} className="hint min-w-0 break-words">Sharing preview: {summary}{blockedNote}</p>
        {audience === 'selected' && <Button variant="quiet" ref={editButton} disabled={disabled}
          aria-label={`Edit members for ${label.toLowerCase()}`} aria-expanded={editing}
          onClick={() => onEdit(!editing)}>Edit members</Button>}
      </div>
      {audience === 'selected' && editing && <MemberPicker peers={peers} crew={crew} memberIds={memberIds}
        disabled={disabled} onToggle={onToggle} onDone={() => {
          onEdit(false);
          editButton.current?.focus();
        }} />}
    </div>
  );
}

function MemberPicker({ peers, crew, memberIds, disabled, onToggle, onDone }: MemberPickerProps & { onDone: () => void }) {
  const [query, setQuery] = useState('');
  const matches = peers.filter((person) => person.displayName.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <fieldset className="panel mt-2 min-w-0" disabled={disabled} onKeyDown={(event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onDone();
      }
    }}>
      <legend className="px-1 text-xs font-semibold">Choose members</legend>
      <Field label="Search members" type="search" value={query} autoFocus
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }} />
      {crew.error && <RequestError onRetry={crew.refresh}>{crew.error}</RequestError>}
      {!crew.data && !crew.error && <Loading />}
      {crew.data && (
        <div className="mt-2 grid max-h-60 gap-1 overflow-auto p-1">
          {matches.map((person) => (
            <div key={person.id} className="flex items-center gap-2">
              <label className="area-option min-w-0 flex-1">
                <input type="checkbox" checked={memberIds.includes(person.id)}
                  onChange={(event) => onToggle(person.id, event.target.checked)} />
                <span className="min-w-0 break-words">{person.pickerName}</span>
              </label>
              {person.ambiguousName && (
                <Link to={`/crew/${person.id}`} target={isAndroid ? undefined : '_blank'} rel="noopener"
                  className="text-link flex min-h-11 shrink-0 items-center text-xs"
                  aria-label={`View profile for ${person.pickerName}${isAndroid ? '' : ' (opens in a new tab)'}`}>View profile</Link>
              )}
            </div>
          ))}
          {!matches.length && <p className="empty-state" role="status">{peers.length ? 'No matching members. Try a different name.' : 'No other members yet.'}</p>}
        </div>
      )}
      <Button className="mt-2" onClick={onDone}>Done</Button>
    </fieldset>
  );
}
