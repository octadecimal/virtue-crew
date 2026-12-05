import { useHookstate } from '@hookstate/core';
import { currentTermsVersion } from '../../server/src/terms-version';
import type { FormEvent } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { request, requireJson, useAction, useResource } from './api';
import { LegalFooter, PolicyLink } from './legal-footer';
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
    summary: 'Use your Virtue Crew username and password.',
    button: 'Sign in',
    action: 'login',
    passwordHint: undefined,
  },
  invite: {
    title: 'Create your account',
    summary: 'Welcome to the crew! Choose a username and password to sign in.',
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
  const navigate = useNavigate();
  const { title, summary, button, action: actionPath, passwordHint } = copy[kind];
  const login = kind === 'login';

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    action.run(async () => {
      const body = {
        password: form.password.get(),
        ...(kind === 'invite' ? { homeTimeZone: deviceTimeZone(), termsVersion: currentTermsVersion } : { deviceTimeZone: deviceTimeZone() }),
        ...(kind !== 'reset' && { username: form.username.get().trim() }),
        ...(!login && { token }),
      };
      await request(`/auth/${actionPath}`, { method: 'POST', body });
      const member = requireJson(await request<Member>('/me'));
      setMember(member, { signedIn: true });
      navigate(signInDestination(params, member), { replace: true });
    });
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
        <Button type="submit" disabled={action.pending} pending={action.pending}>{button}</Button>
      </form>
      <Feedback action={action} />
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
