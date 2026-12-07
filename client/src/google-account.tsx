import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { request, requireJson, useAction } from './api';
import type { AppContext, Member } from './app-types';
import { GoogleButton, googleHeaders, googleUnavailable, useGoogleConfig } from './google-auth';
import { Button, Feedback, Field, RequestError } from './ui';

export function GoogleAccount({ member, setMember, showSaveSuccess }: Pick<AppContext, 'member' | 'setMember' | 'showSaveSuccess'>) {
  const config = useGoogleConfig(!member.operatorManaged);
  const action = useAction();
  const [currentPassword, setCurrentPassword] = useState('');
  const [credential, setCredential] = useState('');
  if (member.operatorManaged) return null;

  return <section className="panel grid gap-3">
    <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
      <KeyRound aria-hidden="true" className="size-4 text-primary" />Google sign-in
    </h2>
    {member.googleLinked ? <>
      <p>Google is connected. {member.hasPassword ? 'You can also sign in with your username and password.'
        : 'If you lose access to Google, ask a crew admin for a password reset link to recover this account.'}</p>
      <p>Your Virtue Crew username is <strong>{member.username}</strong>.</p>
    </> : <p>Connect Google to sign in to this account and keep your existing profile and crew history.</p>}
    {config.error ? <RequestError onRetry={config.refresh}>{config.error}</RequestError>
      : config.data?.clientId === null ? <p>{googleUnavailable}</p>
        : config.data?.clientId && !member.googleLinked && member.hasPassword && <form className="grid gap-3" onSubmit={event => {
          event.preventDefault();
          if (!credential || !currentPassword) return;
          void action.run(async () => {
            try {
              await request('/auth/google/link', { method: 'POST', headers: googleHeaders,
                body: { memberId: member.id, currentPassword, credential } });
              const updated = requireJson(await request<Member>('/me'));
              if (updated.id !== member.id) throw new Error('Your signed-in account changed. Reload and try again.');
              setMember(updated);
              setCurrentPassword('');
              showSaveSuccess('Google connected.');
            } finally {
              setCredential('');
            }
          });
        }}>
          <Field label="Your current password" name="currentPassword" type="password" autoComplete="current-password"
            required maxLength={128} value={currentPassword} disabled={action.pending}
            onChange={event => setCurrentPassword(event.target.value)} />
          {credential
            ? <div className="flex flex-wrap items-center gap-3">
              <p role="status">Google account selected.</p>
              <Button type="button" variant="quiet" disabled={action.pending} onClick={() => setCredential('')}>Choose another</Button>
            </div>
            : <GoogleButton clientId={config.data.clientId} intent={{ action: 'link', memberId: member.id }}
              enabled={Boolean(currentPassword)} disabled={action.pending} onCredential={setCredential} />}
          <Button type="submit" disabled={!credential || !currentPassword || action.pending} pending={action.pending}>Connect Google</Button>
          <Feedback action={action} className="empty:mt-0 empty:min-h-0" />
        </form>}
  </section>;
}
