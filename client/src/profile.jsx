import { useHookstate } from '@hookstate/core';
import { useRef, useState } from 'react';
import { useOutletContext, useNavigate } from 'react-router-dom';
import { request, useAction } from './api.js';
import { photoPrefix, photoTypes, preparePhoto } from './profile-photo.js';
import { Avatar, Button, Feedback, Field, Intro, Setting } from './ui.jsx';

const areas = ['Northwest', 'Southwest', 'Eastside', 'Henderson'];

export function Profile() {
  const { member, setMember, api, crew } = useOutletContext();
  const form = useHookstate({
    displayName: member.displayName,
    phone: member.phone,
    areas: member.areas,
    sharePhone: member.sharePhone,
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
  const navigate = useNavigate();

  function submit(event) {
    event.preventDefault();
    if (photoBusy) return;
    save.run(async () => {
      const body = { ...form.get({ noproxy: true }) };
      if (body.phone === member.phone) delete body.phone;
      if (draftPhoto !== undefined) body.photo = draftPhoto?.slice(photoPrefix.length) ?? null;
      const updated = await api('/me', { method: 'PATCH', body });
      const { displayName, phone, areas, sharePhone, shareChat } = updated;
      form.set({ displayName, phone, areas, sharePhone, shareChat });
      setMember(updated);
      setDraftPhoto(undefined);
      crew.refresh();
    }, 'Profile saved.');
  }

  return (
    <>
      <Intro eyebrow="A little about you" title="Your profile">
        <p className="subtitle max-w-none">Help the crew recognize you. Choose how you’d like to stay in touch.</p>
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
          <Field label="Display name" name="displayName" autoComplete="nickname" required maxLength={80}
            hint="A first name or familiar nickname is enough." disabled={save.pending}
            value={form.displayName.get()} onChange={(event) => form.displayName.set(event.target.value)} />
          <Field label="Phone number" name="phone" type="tel" autoComplete="tel" optional maxLength={40}
            hint="Use a US phone number. The +1 country code is optional." disabled={save.pending}
            value={form.phone.get()} onChange={(event) => form.phone.set(event.target.value)} />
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
          <Setting title="Share my phone number" description="Show my number in the members-only Crew directory."
            checked={form.sharePhone.get()} onCheckedChange={(checked) => form.sharePhone.set(checked)} disabled={save.pending} />
          <Setting title="Show when I’m available to chat"
            description="Use my saved availability to show a badge in Crew. No need to enter hours again."
            checked={form.shareChat.get()} onCheckedChange={(checked) => form.shareChat.set(checked)} disabled={save.pending} />
        </section>
        <p className="note">Your exact free-time windows stay private. The chat badge lets the crew know when it’s a good time to reach out.</p>
        <div className="form-actions">
          <Button type="submit" disabled={photoBusy}>Save profile</Button>
          <Feedback action={save} />
        </div>
      </form>
      <footer className="footer">
        <Button variant="quiet" disabled={photoBusy} onClick={() => logout.run(async () => {
          await request('/auth/logout', { method: 'POST' }).catch((error) => {
            if (error.status !== 401) throw error;
          });
          setMember(null);
          navigate('/login', { replace: true });
        })}>Sign out</Button>
        <Feedback action={logout} />
      </footer>
    </>
  );
}
