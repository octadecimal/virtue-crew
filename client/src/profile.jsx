import { useHookstate } from '@hookstate/core';
import { useOutletContext } from 'react-router-dom';
import { request, useAction } from './api.js';
import { Button, Feedback, Field, Intro, Setting } from './ui.jsx';

const areas = ['Northwest', 'Southwest', 'Eastside', 'Henderson'];

export function Profile() {
  const { member, setMember, api, crew } = useOutletContext();
  const form = useHookstate({
    displayName: member.displayName,
    phone: member.phone,
    email: member.email,
    areas: member.areas,
    sharePhone: member.sharePhone,
    shareEmail: member.shareEmail,
    shareChat: member.shareChat,
  });
  const save = useAction();
  const logout = useAction();

  function submit(event) {
    event.preventDefault();
    save.run(async () => {
      const body = { ...form.get({ noproxy: true }) };
      if (body.phone === member.phone) delete body.phone;
      if (body.email === member.email) delete body.email;
      if (body.shareEmail === member.shareEmail) delete body.shareEmail;
      const updated = await api('/me', { method: 'PATCH', body });
      const { displayName, phone, email, areas, sharePhone, shareEmail, shareChat } = updated;
      form.set({ displayName, phone, email, areas, sharePhone, shareEmail, shareChat });
      setMember(updated);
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
          <Setting title="Share my phone number" description="Show my number in the members-only Crew directory."
            checked={form.sharePhone.get()} onCheckedChange={(checked) => form.sharePhone.set(checked)} disabled={save.pending} />
          <Setting title="Share my email address" description="Show my email address in the members-only Crew directory."
            checked={form.shareEmail.get()} onCheckedChange={(checked) => form.shareEmail.set(checked)} disabled={save.pending} />
          <Setting title="Show when I’m available to chat"
            description="Use my saved availability to show a badge in Crew. No need to enter hours again."
            checked={form.shareChat.get()} onCheckedChange={(checked) => form.shareChat.set(checked)} disabled={save.pending} />
        </section>
        <p className="note">Your exact free-time windows stay private. The chat badge lets the crew know when it’s a good time to reach out.</p>
        <div className="form-actions">
          <Button type="submit" disabled={save.pending || logout.pending}>Save profile</Button>
          <Feedback action={save} />
        </div>
      </form>
      <footer className="footer">
        <Button variant="quiet" disabled={save.pending || logout.pending} onClick={() => logout.run(async () => {
          await request('/auth/logout', { method: 'POST' }).catch((error) => {
            if (error.status !== 401) throw error;
          });
          window.location.replace('/login');
        })}>Sign out</Button>
        <Feedback action={logout} />
      </footer>
    </>
  );
}
