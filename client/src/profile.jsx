import { useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { request, useAction } from './api.js';
import { photoPrefix, photoTypes, preparePhoto } from './profile-photo.js';
import { Avatar, Button, Feedback, Field, Intro, Setting } from './ui.jsx';

const areas = ['Northwest', 'Southwest', 'Eastside', 'Henderson'];
const textFields = ['displayName', 'phone', 'email'];
const contactSharing = { phone: 'sharePhone', email: 'shareEmail' };
const validationMessages = {
  displayName: 'Enter your display name.',
  phone: 'Enter a 10-digit US phone number, with an optional +1.',
  email: 'Enter a valid email address.',
};

function sameValue(value, saved) {
  return Array.isArray(value)
    ? value.length === saved.length && value.every(area => saved.includes(area))
    : value === saved;
}

export function Profile() {
  const { member, setMember, api, crew } = useOutletContext();
  const [form, setForm] = useState(() => ({
    displayName: member.displayName,
    phone: member.phone,
    email: member.email,
    areas: member.areas,
    sharePhone: member.sharePhone,
    shareEmail: member.shareEmail,
    shareChat: member.shareChat,
  }));
  const [errors, setErrors] = useState({});
  const [save, setSave] = useState({});
  const confirmed = useRef(member);
  const queued = useRef(null);
  const saving = useRef(false);
  const failed = useRef(new Map());
  const profileForm = useRef(null);
  const logout = useAction();
  const photoAction = useAction();
  const fileInput = useRef(null);
  const choosePhoto = useRef(null);
  const [draftPhoto, setDraftPhoto] = useState();
  const photoUrl = draftPhoto === undefined ? member.photoUrl : draftPhoto;
  const photoBusy = logout.pending || photoAction.pending;

  async function enqueue(fields, explicit = false) {
    queued.current = { fields: { ...queued.current?.fields, ...fields }, explicit: explicit || queued.current?.explicit };
    if (saving.current) return;
    saving.current = true;
    let feedback = '';

    while (queued.current) {
      const { fields: requested, explicit } = queued.current;
      queued.current = null;
      const previous = confirmed.current;
      const body = Object.fromEntries(Object.entries(requested).filter(([field, value]) =>
        field === 'photo' || failed.current.has(field) || !sameValue(value, previous[field])));
      const changes = Object.keys(body);
      if (changes.length || (explicit && !previous.hasEditedProfile)) {
        setSave({ pending: true });
        try {
          const updated = await api('/me', { method: 'PATCH', body });
          confirmed.current = updated;
          setMember(updated);
          setForm(current => Object.fromEntries(Object.entries(current).map(([field, value]) =>
            [field, sameValue(value, body[field] ?? previous[field]) ? updated[field] : value])));
          if (queued.current) {
            for (const field of changes) {
              if (field !== 'photo' && queued.current.fields[field] === body[field]) {
                queued.current.fields[field] = updated[field];
              }
            }
          }
          if ('photo' in body) {
            setDraftPhoto(current => (current?.slice(photoPrefix.length) ?? null) === body.photo ? undefined : current);
            if (queued.current?.fields.photo === body.photo) delete queued.current.fields.photo;
          }
          crew.refresh();
          feedback = 'Profile saved.';
          failed.current.delete('profile');
        } catch (error) {
          for (const field of changes.length ? changes : ['profile']) {
            failed.current.set(field, error.message);
          }
          continue;
        }
      }
      for (const field of Object.keys(requested)) failed.current.delete(field);
      if (explicit && !failed.current.size) feedback = 'Profile saved.';
    }

    saving.current = false;
    const error = failed.current.values().next().value;
    if (error) setSave({ error: `Couldn’t save all profile changes. ${error} Use Save profile to retry.` });
    else if (feedback || save.error) setSave({ feedback });
  }

  function fieldError(field, value) {
    if (field === 'displayName') return !value.trim();
    if (field === 'phone') {
      const digits = value.replace(/[\s().-]/g, '');
      return Boolean(digits) && !/^(?:\+?1)?\d{10}$/.test(digits);
    }
    return profileForm.current.elements.email.validity.typeMismatch;
  }

  function change(values) {
    setForm(current => ({ ...current, ...values }));
  }

  function textInput(field) {
    return {
      value: form[field],
      error: validationMessages[field],
      'aria-invalid': errors[field] || undefined,
      onChange: (event) => {
        change({ [field]: event.target.value });
        if (errors[field]) setErrors(current => ({ ...current, [field]: false }));
      },
      onBlur: (event) => {
        if (logout.pending) return;
        const value = event.target.value;
        const error = fieldError(field, value);
        setErrors(current => ({ ...current, [field]: error }));
        if (error) return;
        const sharing = contactSharing[field];
        // A contact update must respect a sharing change even if its earlier save failed.
        enqueue({ [field]: value, ...(sharing && { [sharing]: form[sharing] }) });
      },
    };
  }

  function select(field, value, contact) {
    if (logout.pending) return;
    change({ [field]: value });
    if (value && contact) {
      const error = fieldError(contact, form[contact]);
      if (error) {
        setErrors(current => ({ ...current, [contact]: error }));
        return;
      }
      enqueue({ [field]: value, [contact]: form[contact] });
    } else {
      enqueue({ [field]: value });
    }
  }

  function submit(event) {
    event.preventDefault();
    if (photoBusy) return;
    const invalid = Object.fromEntries(textFields.map(field => [field, fieldError(field, form[field])]));
    setErrors(invalid);
    const firstInvalid = textFields.find(field => invalid[field]);
    if (firstInvalid) {
      profileForm.current.elements[firstInvalid].focus();
      return;
    }
    enqueue({
      ...form,
      ...(draftPhoto !== undefined && { photo: draftPhoto?.slice(photoPrefix.length) ?? null }),
    }, true);
  }

  return (
    <>
      <Intro eyebrow="A little about you" title="Your profile">
        <p className="subtitle max-w-none">Help the crew recognize you. Choose how you’d like to stay in touch.</p>
      </Intro>
      <form ref={profileForm} onSubmit={submit} noValidate>
        <div className="profile-fields">
          <div className="profile-photo col-span-full" role="group" aria-labelledby="profile-photo-label" aria-describedby="profile-photo-hint">
            <Avatar className="profile-avatar" displayName={form.displayName} photoUrl={photoUrl} />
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
              <p className="hint mt-1.5" id="profile-photo-hint">
                Only crew members can see your photo. {draftPhoto === undefined
                  ? 'Use Save profile to apply photo changes.'
                  : 'Photo change pending. Use Save profile to apply it.'}
              </p>
              {(photoAction.pending || photoAction.error) && <Feedback action={photoAction} />}
            </div>
          </div>
          <div className="col-span-full">
            <Field label="Display name" name="displayName" autoComplete="nickname" required maxLength={80}
              hint="A first name or familiar nickname is enough." {...textInput('displayName')} />
          </div>
          <Field label="Phone number" name="phone" type="tel" autoComplete="tel" optional maxLength={40}
            hint="Choose whether to share your phone number with Crew below." {...textInput('phone')} />
          <Field label="Email address" name="email" type="email" autoComplete="email" optional maxLength={254}
            hint="Choose whether to share your email address with Crew below." {...textInput('email')} />
          <fieldset className="col-span-full" aria-describedby="area-help">
            <legend className="text-xs font-semibold">Preferred meetup areas <span className="optional">Optional</span></legend>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {areas.map((area) => (
                <label key={area} className="area-option">
                  <input type="checkbox" checked={form.areas.includes(area)} onChange={(event) =>
                    select('areas', event.target.checked ? [...form.areas, area] : form.areas.filter(item => item !== area))} />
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
            checked={form.sharePhone} onCheckedChange={(checked) => select('sharePhone', checked, 'phone')} />
          <Setting title="Share my email address" description="Show my email address in the members-only Crew directory."
            checked={form.shareEmail} onCheckedChange={(checked) => select('shareEmail', checked, 'email')} />
          <Setting title="Show when I’m available to chat"
            description="Use my saved availability to show a badge in Crew. No need to enter hours again."
            checked={form.shareChat} onCheckedChange={(checked) => select('shareChat', checked)} />
        </section>
        <p className="note">Your exact free-time windows stay private. The chat badge lets the crew know when it’s a good time to reach out.</p>
        <div className="form-actions">
          <Button type="submit" disabled={photoBusy}>Save profile</Button>
          <Feedback action={save} />
        </div>
      </form>
      <footer className="footer">
        <Button variant="quiet" disabled={photoBusy || save.pending} onClick={() => {
          if (saving.current) return;
          logout.run(async () => {
            await request('/auth/logout', { method: 'POST' }).catch((error) => {
              if (error.status !== 401) throw error;
            });
            window.location.replace('/login');
          });
        }}>Sign out</Button>
        <Feedback action={logout} />
      </footer>
    </>
  );
}
