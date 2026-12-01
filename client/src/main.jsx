import { useHookstate } from '@hookstate/core';
import { CalendarDays, Clock, MessageCircle, ShieldCheck, UserRound, UsersRound } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes, useLocation, useMatch, useOutletContext, useParams } from 'react-router-dom';
import { Admin } from './admin.jsx';
import { request, useResource } from './api.js';
import { LinkLanding, SignIn } from './auth.jsx';
import { BetaNotice } from './beta-notice.jsx';
import { HeaderChangelog } from './changelog.jsx';
import { Chat, ChatConversation } from './chat.jsx';
import { CrewContact, CrewProfileDetails, PrivateMessage, useCrewProfile } from './crew-profile.jsx';
import { FreeTime } from './free-time.jsx';
import { Meetup, Meetups, NewMeetup } from './meetups.jsx';
import { revealNavigationLink, setupRedirect } from './navigation.js';
import { PrivacyPolicy } from './privacy-policy.jsx';
import { Profile } from './profile.jsx';
import { SetupWizard } from './setup.jsx';
import { Avatar, Brand, Button, Intro, Loading, RequestError } from './ui.jsx';
import './styles.css';

const navigation = [
  { section: 'meetups', path: '/', label: 'Meetups', Icon: CalendarDays },
  { section: 'chat', path: '/chat', label: 'Chat', Icon: MessageCircle },
  { section: 'free-time', path: '/free-time', label: 'My Free Time', Icon: Clock },
  { section: 'crew', path: '/crew', label: 'Crew', Icon: UsersRound },
  { section: 'profile', path: '/profile', label: 'Profile', Icon: UserRound },
  { section: 'admin', path: '/admin/invites', label: 'Admin', Icon: ShieldCheck, adminOnly: true },
];

function App() {
  const session = useHookstate({ member: null, loading: true, error: '' });
  const setMember = useCallback((member, { signedIn = false } = {}) => {
    // Only a new session load or authentication should pick up newly scheduled setup.
    session.member.set(member && { ...member, setupOnNextOpen: signedIn && member.setupOnNextOpen });
  }, [session]);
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
        <Route path="/crew/:id" element={<CrewMember />} />
        <Route path="/chat" element={<Chat />}>
          <Route index element={<ChatConversation />} />
          <Route path="dm/:memberId" element={<ChatConversation />} />
        </Route>
        <Route path="/profile" element={<Profile />} />
        <Route path="/privacy" element={<PrivacyPolicy />} />
        <Route path="/setup" element={<SetupWizard />} />
        <Route path="/admin" element={<Navigate to="/admin/invites" replace />} />
        <Route path="/admin/invites" element={<Admin section="invites" />} />
        <Route path="/admin/users" element={<Admin section="users" />} />
        <Route path="/admin/activity" element={<Admin section="activity" />} />
        <Route path="/admin/changelog" element={<Admin section="changelog" />} />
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
  if (props.member.setupOnNextOpen) {
    const setup = setupRedirect(pathname + search + hash);
    if (setup) return <Navigate to={setup} replace />;
  }
  if (pathname === '/' && props.member.setupRequired) return <Navigate to="/setup" replace />;
  return <Shell key={`${props.member.id}:${props.member.username}`} {...props} />;
}

function Shell({ member, setMember, api }) {
  const { pathname, hash, state } = useLocation();
  const setup = useMatch('/setup');
  const section = pathname.split('/')[1].toLowerCase() || 'meetups';
  const crew = useResource('/crew', api);
  const [betaDismissed, setBetaDismissed] = useState(false);
  const main = useRef(null);
  const focusContent = () => main.current?.focus({ preventScroll: true });

  useEffect(() => {
    if (pathname === '/profile' && hash === '#notifications') {
      const heading = document.getElementById('notifications');
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: 'center' });
      return;
    }
    main.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pathname, hash]);

  useEffect(() => {
    const viewport = window.visualViewport;
    const shell = main.current?.parentElement;
    if (section !== 'chat' || !viewport || !shell) return;
    const resize = () => {
      shell.style.setProperty('--chat-viewport-height', viewport.scale === 1 ? `${viewport.height}px` : '100dvh');
    };
    resize();
    viewport.addEventListener('resize', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      shell.style.removeProperty('--chat-viewport-height');
    };
  }, [section]);

  const context = { member, setMember, api, crew, focusContent };
  if (setup) return <Outlet context={context} />;

  return (
    <>
      <a href="#content" className="skip-link">Skip to content</a>
      <header className="topbar shell-width">
        <div className="header-brand">
          <Brand to="/" />
          <HeaderChangelog api={api} />
        </div>
        <Navigation className="primary-nav" section={section} isAdmin={member.isAdmin} />
        <span className="tagline">One day at a time, together.</span>
      </header>
      <main className={`page shell-width${section === 'chat' ? ' chat-page' : ''}`} id="content" tabIndex={-1} ref={main}>
        {state?.setupComplete && <p className="note mb-4" role="status">You’re all set.</p>}
        <Outlet context={context} />
      </main>
      <Navigation className="mobile-tabbar" section={section} isAdmin={member.isAdmin} mobile />
      {!betaDismissed && <BetaNotice member={member} onClose={() => {
        setBetaDismissed(true);
        focusContent();
      }} />}
    </>
  );
}

function Navigation({ className, isAdmin, mobile, section }) {
  return (
    <nav className={className} aria-label="Main navigation"
      onFocus={mobile ? undefined : ({ target }) => revealNavigationLink(target)}>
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
      <Intro eyebrow="Your people, within reach" title="Crew" summary="A familiar name when you feel like calling someone." />
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && !error && (
        <>
          <div className="crew-summary">
            <div>
              <strong>{data.filter((person) => person.availableToChat).length} available to call</strong>
              <p className="hint mt-1">Based on shared Pacific-time availability</p>
            </div>
            <span className="hint whitespace-nowrap">{memberCount(data.length)}</span>
          </div>
          <ul className="crew-directory">
            {data.map((person) => (
              <li className="panel crew-member" key={person.id}>
                <div className="member-heading">
                  <Avatar displayName={person.displayName} photoUrl={person.photoUrl} lazy />
                  <h2 className="break-words text-sm">
                    <Link className="text-link" to={`/crew/${person.id}`} title={person.displayName}>{person.displayName}</Link>
                    {person.id === member.id && <span className="hint ml-1.5 font-normal">You</span>}
                  </h2>
                </div>
                <CrewContact person={person} directory />
              </li>
            ))}
          </ul>
          <p className="hint mt-4">A green badge means they’ve opted in and their shared free time includes now.</p>
          <footer className="footer">
            <strong>Shared with our invited crew only.</strong>
            <p>Members choose which contact details to share and whether to show when they’re available to call.</p>
          </footer>
        </>
      )}
    </>
  );
}

function CrewMember() {
  const { api, member, setMember } = useOutletContext();
  const { id } = useParams();
  const { data, error, refresh, refreshing } = useCrewProfile(id, api);

  return (
    <>
      <Link to="/crew" className="back-link"><span aria-hidden="true" className="mr-1">←</span>Back to Crew</Link>
      {error && <>
        <Intro title="Crew profile" />
        <RequestError onRetry={refresh}>{error}</RequestError>
      </>}
      {!data && !error && <Loading />}
      {data && !error && (
        <>
          <div className="member-heading mt-4">
            <Avatar displayName={data.displayName} photoUrl={data.photoUrl} className="profile-avatar" />
            <Intro title={data.displayName} />
          </div>
          <PrivateMessage person={data} viewerId={member.id} />
          <CrewProfileDetails person={data} api={api} viewerId={member.id} setMember={setMember}
            refresh={refresh} refreshing={refreshing} />
        </>
      )}
    </>
  );
}

createRoot(document.getElementById('root')).render(<BrowserRouter><App /></BrowserRouter>);
