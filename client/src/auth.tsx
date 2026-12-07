import { useHookstate } from '@hookstate/core';
import { currentTermsVersion } from '../../server/src/terms-version';
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { request, requireJson, useAction, useResource } from './api';
import { LegalFooter, PolicyLink } from './legal-footer';
import { GoogleButton, googleHeaders, googleUnavailable, useGoogleConfig } from './google-auth';
import type { Member, SetMember } from './app-types';
import { signInDestination } from './navigation.ts';
import { deviceTimeZone } from './time.ts';
import { AppVersion, Brand, Button, Feedback, Field, Intro, Loading, RequestError } from './ui';

type LinkKind = 'invite' | 'reset';

export function SignIn({ member, setMember }: { member: Member | null; setMember: SetMember }) {
  const [params] = useSearchParams();
  if (member) return <Navigate to={signInDestination(params, member)} replace />;
  return <Credentials kind="login" setMember={setMember} params={params} />;
}

export function LinkLanding({ kind, setMember }: { kind: LinkKind; setMember: SetMember }) {
  const { token } = useParams();
  const link = useResource<{ kind: LinkKind }>(token ? `/links/${encodeURIComponent(token)}` : null);
  if (!token || link.error || (link.data && link.data.kind !== kind)) {
    return (
      <main className="auth-page">
        <Brand />
        <Intro title={kind === 'invite' ? 'Invitation unavailable' : 'Reset link unavailable'} />
        <RequestError onRetry={link.refresh}>{link.error || 'Open the link provided by your crew admin.'}</RequestError>
        <Link to="/login" className="text-link mt-4 inline-flex">Sign in</Link>
      </main>
    );
  }
  if (!link.data) return <main className="auth-page"><Brand /><Loading /></main>;
  return <Credentials key={token} kind={kind} token={token} setMember={setMember} />;
}

const copy = {
  login: {
    title: 'Sign in',
    summary: 'Sign in to your Virtue Crew account.',
    button: 'Sign in',
    action: 'login',
    passwordHint: undefined,
  },
  invite: {
    title: 'Create your account',
    summary: 'Welcome to the crew! Choose how you’ll sign in.',
    button: 'Agree and create account',
    action: 'register',
    passwordHint: 'Use at least 8 characters. Forget it later? No sweat. Ask a crew admin for a reset link.',
  },
  reset: {
    title: 'Reset your password',
    summary: 'Choose a new password for your Virtue Crew account.',
    button: 'Reset password',
    action: 'reset',
    passwordHint: 'Use at least 8 characters.',
  },
};

function Credentials({ kind, token, setMember, params }: { kind: LinkKind | 'login'; token?: string; setMember: SetMember; params?: URLSearchParams }) {
  const form = useHookstate({ username: '', password: '' });
  const action = useAction();
  const googleAction = useAction();
  const navigate = useNavigate();
  const { title, summary, button, action: actionPath, passwordHint } = copy[kind];
  const login = kind === 'login';
  const config = useGoogleConfig(kind !== 'reset');
  const clientId = config.data?.clientId;
  const [acceptGoogleTerms, setAcceptGoogleTerms] = useState(false);

  async function signIn(path: string, body: object, headers?: Record<string, string>) {
    await request(path, { method: 'POST', body, headers });
    const member = requireJson(await request<Member>('/me'));
    setMember(member, { signedIn: true });
    navigate(signInDestination(params, member), { replace: true });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (googleAction.pending) return;
    googleAction.clear();
    void action.run(() => signIn(`/auth/${actionPath}`, {
      password: form.password.get(),
      ...(kind === 'invite' ? { homeTimeZone: deviceTimeZone(), termsVersion: currentTermsVersion } : { deviceTimeZone: deviceTimeZone() }),
      ...(kind !== 'reset' && { username: form.username.get().trim() }),
      ...(!login && { token }),
    }));
  }

  return (
    <main className="auth-page">
      <Brand />
      <Intro title={title} summary={summary} />
      <form className="grid gap-4" onSubmit={submit}>
        {kind !== 'reset' && <Field label="Username" name="username" autoComplete="username"
          autoCapitalize="none" spellCheck={false} required minLength={3} maxLength={32}
          pattern={'[A-Za-z0-9_\\-]{3,32}'}
          hint={login ? undefined : 'Your username is private to you and crew admins. Use 3–32 letters, numbers, dashes, or underscores.'}
          value={form.username.get()} onChange={(event) => form.username.set(event.target.value)} />}
        <Field label="Password" name="password" type="password"
          autoComplete={login ? 'current-password' : 'new-password'} required minLength={login ? 1 : 8} maxLength={128}
          hint={passwordHint}
          value={form.password.get()} onChange={(event) => form.password.set(event.target.value)} />
        {kind === 'invite' && <p className="text-sm text-muted">By selecting Agree and create account, you accept the <PolicyLink path="/terms" separate>Terms of service</PolicyLink>. Read our <PolicyLink path="/privacy" separate>Privacy policy</PolicyLink>.</p>}
        <Button type="submit" disabled={action.pending || googleAction.pending} pending={action.pending}>{button}</Button>
      </form>
      <Feedback action={action} />
      {kind !== 'reset' && <div className="mt-4 grid gap-3">
        {clientId ? <>
          <div className="flex items-center gap-3 text-sm text-muted before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">or</div>
          {!login && <label className="flex items-start gap-2 text-sm text-muted">
            <input type="checkbox" className="mt-1" checked={acceptGoogleTerms} disabled={action.pending || googleAction.pending}
              onChange={event => setAcceptGoogleTerms(event.target.checked)} />
            <span>I accept the <PolicyLink path="/terms" separate>Terms of service</PolicyLink> and want to create an account with Google.</span>
          </label>}
          <GoogleButton clientId={clientId} intent={login ? { action: 'login' } : { action: 'register', token: token! }}
            enabled={login || acceptGoogleTerms} disabled={action.pending}
            onCredential={credential => {
              action.clear();
              return googleAction.run(() => signIn(login ? '/auth/google/login' : '/auth/google/register', {
                credential,
                ...(login ? { deviceTimeZone: deviceTimeZone() } : { token, termsVersion: currentTermsVersion, homeTimeZone: deviceTimeZone() }),
              }, googleHeaders));
            }} />
          <Feedback action={googleAction} className="empty:mt-0 empty:min-h-0" />
        </> : config.error ? <RequestError onRetry={config.refresh}>{config.error}</RequestError>
          : config.data && <p className="hint text-center">{googleUnavailable}</p>}
      </div>}
      {login
        ? <>
          <p className="hint mt-4 text-center">Ask a crew admin for an invitation or a password reset link.</p>
          <AppVersion className="login-version mt-2" />
        </>
        : <Link to="/login" className="text-link mt-4 inline-flex">Back to sign in</Link>}
      {kind !== 'reset' && <LegalFooter separate={kind === 'invite'} />}
    </main>
  );
}
