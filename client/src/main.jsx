import { useHookstate } from '@hookstate/core';
import { CalendarDays, Clock, LockKeyhole, ShieldCheck, UserRound, UsersRound } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes, useLocation, useOutletContext } from 'react-router-dom';
import { Admin } from './admin.jsx';
import { request, useAction, useResource } from './api.js';
import { LinkLanding, SignIn } from './auth.jsx';
import { FreeTime } from './free-time.jsx';
import { Meetup, Meetups, NewMeetup } from './meetups.jsx';
import { Profile } from './profile.jsx';
import { Brand, Button, Feedback, Intro, Loading, RequestError } from './ui.jsx';
import './styles.css';

const navigation = [
  { section: 'meetups', path: '/', label: 'Meetups', Icon: CalendarDays },
  { section: 'free-time', path: '/free-time', label: 'My Free Time', Icon: Clock },
  { section: 'crew', path: '/crew', label: 'Crew', Icon: UsersRound },
  { section: 'profile', path: '/profile', label: 'Profile', Icon: UserRound },
  { section: 'admin', path: '/admin/invites', label: 'Admin', Icon: ShieldCheck, adminOnly: true },
];

function App() {
  const session = useHookstate({ member: null, loading: true, error: '' });
  const setMember = useCallback((member) => session.member.set(member), [session]);
  const api = useCallback(async (path, options) => {
    try {
      return await request(path, options);
    } catch (error) {
      if (error.status === 401 && !options?.signal?.aborted) setMember(null);
      throw error;
    }
  }, [setMember]);
  const loadSession = useCallback(async (signal) => {
    session.merge({ loading: true, error: '' });
    try {
      const member = await request('/me', { signal });
      if (!signal?.aborted) session.set({ member, loading: false, error: '' });
    } catch (error) {
      if (!signal?.aborted) {
        session.set({ member: null, loading: false, error: error.status === 401 ? '' : error.message });
      }
    }
  }, [session]);

  useEffect(() => {
    const controller = new AbortController();
    loadSession(controller.signal);
    return () => controller.abort();
    // Load once. Revalidation after successful authentication sets the profile directly.
  }, []);

  const { member, loading, error } = session.get({ noproxy: true });
  if (loading || error) {
    return (
      <main className="auth-page">
        <Brand />
        {loading && <Loading />}
        {error && <RequestError onRetry={() => loadSession()}>{error}</RequestError>}
      </main>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={<SignIn member={member} setMember={setMember} />} />
      <Route path="/join/:token" element={<LinkLanding kind="invite" setMember={setMember} />} />
      <Route path="/reset/:token" element={<LinkLanding kind="reset" setMember={setMember} />} />
      <Route element={<Protected member={member} setMember={setMember} api={api} />}>
        <Route index element={<Meetups />} />
        <Route path="/meetups" element={<Meetups />} />
        <Route path="/meetups/new" element={<NewMeetup />} />
        <Route path="/meetups/:id" element={<Meetup />} />
        <Route path="/free-time" element={<FreeTime />} />
        <Route path="/crew" element={<Crew />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/admin" element={<Navigate to="/admin/invites" replace />} />
        <Route path="/admin/invites" element={<Admin section="invites" />} />
        <Route path="/admin/users" element={<Admin section="users" />} />
        <Route path="/admin/developer" element={<Admin section="developer" />} />
        <Route path="/admin/members" element={<Admin section="members" />} />
        <Route path="*" element={<>
          <Intro title="Page unavailable" summary="Check the address or return to your meetups." />
          <Link to="/" className="text-link">Back to Meetups</Link>
        </>} />
      </Route>
    </Routes>
  );
}

function Protected(props) {
  const { pathname, search, hash } = useLocation();
  if (!props.member) {
    return <Navigate to={`/login?${new URLSearchParams({ next: pathname + search + hash })}`} replace />;
  }
  return <Shell {...props} />;
}

function Shell({ member, setMember, api }) {
  const { pathname } = useLocation();
  const section = pathname.split('/')[1].toLowerCase() || 'meetups';
  const crew = useResource('/crew', api);
  const logout = useAction();
  const [savingProfile, setSavingProfile] = useState(false);
  const [logoutFromProfile, setLogoutFromProfile] = useState(false);
  const showProfileLogoutFeedback = section === 'profile' && logoutFromProfile;
  const main = useRef(null);

  function signOut(fromProfile = false) {
    setLogoutFromProfile(fromProfile);
    logout.run(async () => {
      try {
        await request('/auth/logout', { method: 'POST' });
      } catch (error) {
        if (error.status !== 401) throw new Error('Could not sign out. Try again.');
      }
      window.location.replace('/login');
    });
  }

  async function saveProfile(work) {
    setSavingProfile(true);
    try {
      await work();
    } finally {
      setSavingProfile(false);
    }
  }

  useEffect(() => {
    main.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <>
      <a href="#content" className="skip-link">Skip to content</a>
      <header className="topbar shell-width">
        <Brand />
        <Navigation className="primary-nav" section={section} isAdmin={member.isAdmin} />
        <div className="topbar-actions">
          <div className="membership">
            <LockKeyhole size={15} aria-hidden="true" />
            <span>Invite-only
              {crew.data && <small className="block">{memberCount(crew.data.length)}</small>}
            </span>
          </div>
          <Button variant="plain" className="topbar-sign-out" disabled={savingProfile || logout.pending}
            onClick={() => signOut()}>Sign out</Button>
        </div>
      </header>
      <main className="page shell-width" id="content" tabIndex={-1} ref={main}>
        {!showProfileLogoutFeedback && <Feedback action={logout} className="topbar-feedback" />}
        <Outlet context={{ member, setMember, api, crew, saveProfile, savingProfile, logout, signOut, showProfileLogoutFeedback }} />
      </main>
      <Navigation className="mobile-tabbar" section={section} isAdmin={member.isAdmin} mobile />
    </>
  );
}

function Navigation({ className, isAdmin, mobile, section }) {
  return (
    <nav className={className} aria-label="Main navigation">
      {navigation.filter((item) => isAdmin || !item.adminOnly).map(({ path, section: itemSection, label, Icon }) => (
        <Link key={path} to={path} aria-current={section === itemSection ? 'page' : undefined}>
          {mobile && <Icon size={23} strokeWidth={1.8} aria-hidden="true" />}
          <span>{label}</span>
        </Link>
      ))}
    </nav>
  );
}

const memberCount = (count) => `${count} ${count === 1 ? 'member' : 'members'}`;

function Crew() {
  const { member, crew } = useOutletContext();
  const { data, error, refresh } = crew;
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  return (
    <>
      <Intro eyebrow="Your people, within reach" title="Crew" summary="A familiar name when you feel like a chat." />
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && (
        <>
          <div className="crew-summary">
            <div>
              <strong>{data.filter((person) => person.availableToChat).length} available to chat</strong>
              <p className="hint mt-1">Based on shared Pacific-time availability</p>
            </div>
            <span className="hint whitespace-nowrap">{memberCount(data.length)}</span>
          </div>
          <ul className="crew-directory">
            {data.map((person) => (
              <li className="panel crew-member" key={person.id}>
                <div className="member-heading">
                  <span className="avatar" aria-hidden="true">
                    {person.displayName.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]?.toUpperCase()).join('')}
                  </span>
                  <h2 className="break-words text-sm">
                    {person.displayName}{person.id === member.id && <span className="hint ml-1.5 font-normal">You</span>}
                  </h2>
                </div>
                {person.phone
                  ? <a className="phone-link text-link" href={`tel:+1${person.phone.replace(/-/g, '')}`}>{person.phone}</a>
                  : <span className="phone-link text-muted">Phone hidden</span>}
                <div className="chat-status">
                  {person.availableToChat
                    ? <span className="font-semibold text-success"><span className="dot" aria-hidden="true" />Available to chat</span>
                    : <span className="text-muted">No chat badge</span>}
                </div>
              </li>
            ))}
          </ul>
          <p className="hint mt-4">A green badge means they’ve opted in and their shared free time includes now. A reply may take a little time.</p>
          <footer className="footer">
            <strong>Shared with our invited crew only.</strong>
            <p>Members choose whether to share a number and show their chat availability.</p>
          </footer>
        </>
      )}
    </>
  );
}

createRoot(document.getElementById('root')).render(<BrowserRouter><App /></BrowserRouter>);
