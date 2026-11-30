import { useHookstate } from '@hookstate/core';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { request, useAction, useResource } from './api.js';
import { signInDestination } from './navigation.js';
import { AppVersion, Brand, Button, Feedback, Field, Intro, Loading, RequestError } from './ui.jsx';

export function SignIn({ member, setMember }) {
  const [params] = useSearchParams();
  if (member) return <Navigate to={signInDestination(params, member)} replace />;
  return <Credentials kind="login" setMember={setMember} params={params} />;
}

export function LinkLanding({ kind, setMember }) {
  const { token } = useParams();
  const link = useResource(`/links/${encodeURIComponent(token)}`);
  if (link.error || (link.data && link.data.kind !== kind)) {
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
  },
  invite: {
    title: 'Create your account',
    summary: 'Welcome to the crew! Choose a name to share and a username and password to sign in.',
    button: 'Create account',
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

function Credentials({ kind, token, setMember, params }) {
  const form = useHookstate({ displayName: '', username: '', password: '' });
  const action = useAction();
  const navigate = useNavigate();
  const { title, summary, button, action: actionPath, passwordHint } = copy[kind];
  const login = kind === 'login';
  const invite = kind === 'invite';

  function submit(event) {
    event.preventDefault();
    action.run(async () => {
      const body = { password: form.password.get() };
      if (invite) body.displayName = form.displayName.get().trim();
      if (kind !== 'reset') body.username = form.username.get().trim();
      if (!login) body.token = token;
      await request(`/auth/${actionPath}`, { method: 'POST', body });
      const member = await request('/me');
      setMember(member);
      navigate(signInDestination(params, member), { replace: true });
    });
  }

  return (
    <main className="auth-page">
      <Brand />
      <Intro title={title} summary={summary} />
      <form className="grid gap-4" onSubmit={submit}>
        {invite && <Field label="Display name" name="displayName" autoComplete="nickname" required maxLength={80}
          hint="What should your crew call you? A first name or nickname works great."
          value={form.displayName.get()} onChange={(event) => form.displayName.set(event.target.value)} />}
        {kind !== 'reset' && <Field label="Username" name="username" autoComplete="username"
          autoCapitalize="none" spellCheck={false} required minLength={3} maxLength={32}
          pattern={'[A-Za-z0-9_\\-]{3,32}'}
          hint={login ? undefined : 'Your username is private to you and crew admins. Use 3–32 letters, numbers, dashes, or underscores.'}
          value={form.username.get()} onChange={(event) => form.username.set(event.target.value)} />}
        <Field label="Password" name="password" type="password"
          autoComplete={login ? 'current-password' : 'new-password'} required minLength={login ? 1 : 8} maxLength={128}
          hint={passwordHint}
          value={form.password.get()} onChange={(event) => form.password.set(event.target.value)} />
        <Button type="submit" disabled={action.pending}>{button}</Button>
      </form>
      <Feedback action={action} />
      {login
        ? <>
          <p className="hint mt-4 text-center">Ask a crew admin for an invitation or a password reset link.</p>
          <AppVersion className="login-version mt-2" />
        </>
        : <Link to="/login" className="text-link mt-4 inline-flex">Back to sign in</Link>}
    </main>
  );
}
