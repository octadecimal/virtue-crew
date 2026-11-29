import { useHookstate } from '@hookstate/core';
import { Lock } from 'lucide-react';
import { useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { aboutMeMaxLength } from '../../server/src/profile-limits.ts';
import { request, useAction } from './api.js';
import { photoPrefix, photoTypes, preparePhoto } from './profile-photo.js';
import { Avatar, Button, Feedback, Field, Intro, Setting } from './ui.jsx';

const areas = ['Northwest', 'Southwest', 'Eastside', 'Henderson'];

export function Profile() {
  const { member, setMember, api, crew } = useOutletContext();
  const form = useHookstate({
    displayName: member.displayName,
    phone: member.phone,
    email: member.email,
    aboutMe: member.aboutMe,
    areas: member.areas,
    sharePhone: member.sharePhone,
    shareEmail: member.shareEmail,
    shareChat: member.shareChat,
  });
  const save = useAction();
  const logout = useAction();
  const photoAction = useAction();
  const fileInput = useRef(null);
  const choosePhoto = useRef(null);
  const [draftPhoto, setDraftPhoto] = useState();
  const photoUrl = draftPhoto === undefined ? member.photoUrl : draftPhoto;
  const photoBusy = save.pending || logout.pending || photoAction.pending;

  function submit(event) {
    event.preventDefault();
    if (photoBusy) return;
    save.run(async () => {
      const body = { ...form.get({ noproxy: true }) };
      if (body.phone === member.phone) delete body.phone;
      if (body.email === member.email) delete body.email;
      if (body.shareEmail === member.shareEmail) delete body.shareEmail;
      if (draftPhoto !== undefined) body.photo = draftPhoto?.slice(photoPrefix.length) ?? null;
      const updated = await api('/me', { method: 'PATCH', body });
      const { displayName, phone, email, aboutMe, areas, sharePhone, shareEmail, shareChat } = updated;
      form.set({ displayName, phone, email, aboutMe, areas, sharePhone, shareEmail, shareChat });
      setMember(updated);
      setDraftPhoto(undefined);
      crew.refresh();
    }, 'Profile saved.');
  }

  return (
    <div className="profile-page">
      <Intro eyebrow="A little about you" title="Your profile">
        <p className="subtitle max-w-none">Help the crew recognize you. Choose how you’d like to stay in touch.</p>
        <div className="mt-4 flex items-start gap-3 rounded-xl border border-primary/25 bg-primary/10 px-4 py-3">
          <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
          <div>
            <h2>Only Virtue Crew members can see your profile</h2>
            <p className="mt-1 text-xs text-muted">
              Virtue Crew is invite-only, and your profile isn’t public. Under <strong className="text-foreground">What you share</strong>, choose whether to show your phone number and email address.
            </p>
            <p className="mt-2 text-xs text-muted">
              If you share call availability, members see you’re open to calls for help or a chat only during your saved free time.
            </p>
          </div>
        </div>
      </Intro>
      <form onSubmit={submit}>
        <div className="profile-fields">
          <div className="profile-photo col-span-full" role="group" aria-labelledby="profile-photo-label" aria-describedby="profile-photo-hint">
            <Avatar className="profile-avatar" displayName={form.displayName.get()} photoUrl={photoUrl} />
            <div>
              <strong id="profile-photo-label" className="text-xs">Profile photo</strong>
              <div className="profile-photo-actions">
                <input ref={fileInput} type="file" accept={photoTypes} hidden disabled={photoBusy}
                  onChange={(event) => {
                    const file = event.target.files[0];
                    event.target.value = '';
                    if (file) photoAction.run(async () => setDraftPhoto(await preparePhoto(file)));
                  }} />
                <Button ref={choosePhoto} variant="quiet" disabled={photoBusy} onClick={() => fileInput.current.click()}>
                  {photoUrl ? 'Change photo' : 'Choose photo'}
                </Button>
                {photoUrl && <Button variant="quiet" disabled={photoBusy} onClick={() => {
                  photoAction.clear();
                  setDraftPhoto(null);
                  choosePhoto.current.focus();
                }}>Remove</Button>}
              </div>
              <p className="hint mt-1.5" id="profile-photo-hint">Only crew members can see your photo.</p>
              {(photoAction.pending || photoAction.error) && <Feedback action={photoAction} />}
            </div>
          </div>
          <div className="col-span-full">
            <Field label="Display name" name="displayName" autoComplete="nickname" required maxLength={80}
              hint="A first name or familiar nickname is enough." disabled={save.pending}
              value={form.displayName.get()} onChange={(event) => form.displayName.set(event.target.value)} />
          </div>
          <Field label="Phone number" name="phone" type="tel" autoComplete="tel" optional maxLength={40}
            hint="Choose whether to share your phone number with Crew below." disabled={save.pending}
            value={form.phone.get()} onChange={(event) => form.phone.set(event.target.value)} />
          <Field label="Email address" name="email" type="email" autoComplete="email" optional maxLength={254}
            hint="Choose whether to share your email address with Crew below." disabled={save.pending}
            value={form.email.get()} onChange={(event) => form.email.set(event.target.value)} />
          <fieldset className="col-span-full" aria-describedby="area-help" disabled={save.pending}>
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
        </div>
        <section className="mt-6" aria-labelledby="sharing-title">
          <h2 className="mb-3" id="sharing-title">What you share</h2>
          <Setting title="Share my phone number" description="Show my number in the Crew directory and on my member page."
            checked={form.sharePhone.get()} onCheckedChange={(checked) => form.sharePhone.set(checked)} disabled={save.pending} />
          <Setting title="Share my email address" description="Show my email address in the Crew directory and on my member page."
            checked={form.shareEmail.get()} onCheckedChange={(checked) => form.shareEmail.set(checked)} disabled={save.pending} />
          <Setting title="Show when I’m available to call"
            description="Use my saved availability to show a badge in Crew. No need to enter hours again."
            checked={form.shareChat.get()} onCheckedChange={(checked) => form.shareChat.set(checked)} disabled={save.pending} />
        </section>
        <p className="note">Your exact free-time windows stay private. The badge lets the crew know when it’s a good time to call.</p>
        <div className="mt-6">
          <Field as="textarea" label="About Me" name="aboutMe" optional rows={4} maxLength={aboutMeMaxLength}
            hint="A short introduction is encouraged but optional. Only crew members can see it." disabled={save.pending}
            className="resize-y" value={form.aboutMe.get()} onChange={(event) => form.aboutMe.set(event.target.value)} />
        </div>
        <div className="form-actions profile-save">
          <Button type="submit" disabled={photoBusy}>Save profile</Button>
          <Feedback action={save} />
        </div>
      </form>
      <footer className="footer">
        <Button variant="quiet" disabled={photoBusy} onClick={() => logout.run(async () => {
          await request('/auth/logout', { method: 'POST' }).catch((error) => {
            if (error.status !== 401) throw error;
          });
          window.location.replace('/login');
        })}>Sign out</Button>
        <Feedback action={logout} />
      </footer>
    </div>
  );
}
