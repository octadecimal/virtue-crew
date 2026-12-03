import { useHookstate } from '@hookstate/core';
import { App as AndroidApp } from '@capacitor/app';
import { CalendarDays, Clock, MessageCircle, ShieldCheck, UserRound, UsersRound } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Outlet, Route, Routes, useLocation, useMatch, useOutletContext, useParams } from 'react-router-dom';
import { Admin } from './admin';
import { request, requestError, useResource } from './api';
import type { RequestOptions } from './api';
import type { AppContext, CrewMember as CrewPerson, Member } from './app-types';
import { LinkLanding, SignIn } from './auth';
import { BetaNotice } from './beta-notice';
import { HeaderChangelog, ReleaseUpdate } from './changelog';
import { Chat, ChatConversation } from './chat';
import { crewCode, crewWelcome, StepContent } from './crew-information';
import { CrewContact, CrewProfileDetails, PrivateMessage, useCrewProfile } from './crew-profile';
import { FreeTime } from './free-time';
import { MemberReminder } from './member-reminder';
import { Meetup, Meetups, NewMeetup } from './meetups';
import { isAndroid, nativeResume, openExternalAnchor } from './native';
import { androidBackAction } from './native-urls';
import { revealNavigationLink, setupRedirect } from './navigation.ts';
import { NotificationPrompt } from './notifications';
import { PrivacyPolicy } from './privacy-policy';
import { Profile } from './profile';
import { SetupWizard } from './setup';
import { Avatar, Brand, Button, Intro, Loading, RequestError, SaveToast, type SaveNotice } from './ui';
import './styles.css';

const navigation = [
  { section: 'meetups', path: '/', label: 'Meetups', Icon: CalendarDays },
  { section: 'chat', path: '/chat', label: 'Chat', Icon: MessageCircle },
  { section: 'crew', path: '/crew', label: 'Crew', Icon: UsersRound },
  { section: 'free-time', path: '/free-time', label: 'My Free Time', Icon: Clock },
  { section: 'profile', path: '/profile', label: 'Profile', Icon: UserRound },
  { section: 'admin', path: '/admin/invites', label: 'Admin', Icon: ShieldCheck, adminOnly: true },
];

function App() {
  const session = useHookstate<{ member: Member | null; loading: boolean; error: string }>({ member: null, loading: true, error: '' });
  const setMember = useCallback((member: Member | null, { signedIn = false } = {}) => {
    // Only a new session load or authentication should pick up newly scheduled setup.
    session.member.set(member && { ...member, setupOnNextOpen: signedIn && member.setupOnNextOpen });
  }, [session]);
  const api = useCallback(async <T,>(path: string, options?: RequestOptions) => {
    try {
      return await request<T>(path, options);
    } catch (error) {
      if (requestError(error).status === 401 && !options?.signal?.aborted) setMember(null);
      throw error;
    }
  }, [setMember]);
  const loadSession = useCallback(async (signal?: AbortSignal) => {
    session.merge({ loading: true, error: '' });
    try {
      const member = await request<Member>('/me', { signal });
      if (!signal?.aborted) session.set({ member, loading: false, error: '' });
    } catch (error) {
      if (!signal?.aborted) {
        const { status, message } = requestError(error);
        session.set({ member: null, loading: false, error: status === 401 ? '' : message });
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
        <Route path="/crew/about" element={<Crew section="about" />} />
        <Route path="/crew/code" element={<Crew section="code" />} />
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

function Protected({ member, ...props }: Pick<AppContext, 'api' | 'setMember'> & { member: Member | null }) {
  const { pathname, search, hash } = useLocation();
  if (!member) {
    return <Navigate to={`/login?${new URLSearchParams({ next: pathname + search + hash })}`} replace />;
  }
  if (member.setupOnNextOpen) {
    const setup = setupRedirect(pathname + search + hash);
    if (setup) return <Navigate to={setup} replace />;
  }
  if (pathname === '/' && member.setupRequired) return <Navigate to="/setup" replace />;
  return <Shell key={`${member.id}:${member.username}`} member={member} {...props} />;
}

function Shell({ member, setMember, api }: Pick<AppContext, 'member' | 'setMember' | 'api'>) {
  const { pathname, hash, key, state }: { pathname: string; hash: string; key: string; state: unknown } = useLocation();
  const setupComplete = state !== null && typeof state === 'object' && 'setupComplete' in state && Boolean(state.setupComplete);
  const setup = Boolean(useMatch('/setup'));
  const section = pathname.split('/')[1].toLowerCase() || 'meetups';
  const crew = useResource<CrewPerson[]>('/crew', api);
  const [betaDismissed, setBetaDismissed] = useState(false);
  const [saveNotice, setSaveNotice] = useState<SaveNotice | null>(null);
  const showSaveSuccess = useCallback((message: string) => {
    setSaveNotice(previous => ({ message, id: (previous?.id ?? 0) + 1 }));
  }, []);
  const dismissSaveNotice = useCallback((notice: SaveNotice) => {
    setSaveNotice(current => current === notice ? null : current);
  }, []);
  const main = useRef<HTMLElement>(null);
  const focusContent = () => main.current?.focus({ preventScroll: true });

  useEffect(() => {
    if (!isAndroid) return;
    let check: AbortController | undefined;
    function resume() {
      check?.abort();
      const { signal } = check = new AbortController();
      void api<Member>('/me', { signal }).then(current => {
        if (signal.aborted || !current) return;
        if (current.id !== member.id || current.username !== member.username) setMember(current);
        else crew.refresh();
      }).catch(() => {
        // The authenticated API clears an expired session.
      });
    }
    window.addEventListener(nativeResume, resume);
    return () => {
      check?.abort();
      window.removeEventListener(nativeResume, resume);
    };
  }, [api, crew.refresh, member.id, member.username, setMember]);

  useEffect(() => {
    setSaveNotice(null);
  }, [setup]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let lastReport = -Infinity;
    function reportActivity() {
      const now = performance.now();
      if (document.visibilityState !== 'visible' || !document.hasFocus() || now - lastReport < 60_000) return;
      lastReport = now;
      void request('/auth/activity', {
        method: 'POST', keepalive: true, headers: {
          'X-Activity-Member-Id': String(member.id),
          'X-Notification-Time-Zone': Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      }).catch(() => {
        // A missed activity report should never interrupt app use.
      });
    }
    function onInteraction(event: Event) {
      if (event.isTrusted) reportActivity();
    }

    document.addEventListener('visibilitychange', reportActivity, { signal });
    window.addEventListener('focus', reportActivity, { signal });
    window.addEventListener('pageshow', reportActivity, { signal });
    for (const type of ['pointerdown', 'click', 'keydown', 'wheel']) {
      window.addEventListener(type, onInteraction, { signal, capture: true, passive: true });
    }
    reportActivity();
    return () => controller.abort();
  }, [member.id]);

  useEffect(() => {
    main.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pathname]);

  useEffect(() => {
    if (pathname === '/profile' && hash === '#notifications') {
      const heading = document.getElementById('notifications');
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: 'center' });
    }
  }, [pathname, hash, key]);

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

  const context: AppContext = { member, setMember, api, crew, focusContent, showSaveSuccess };
  const releaseUpdate = !isAndroid && <ReleaseUpdate paused={setup} />;
  if (setup) return <>{releaseUpdate}<Outlet context={context} /></>;

  return (
    <>
      {releaseUpdate}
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
        {setupComplete && <p className="note mb-4" role="status">You’re all set.</p>}
        <Outlet context={context} />
      </main>
      <Navigation className="mobile-tabbar" section={section} isAdmin={member.isAdmin} mobile />
      <SaveToast notice={saveNotice} onDismiss={dismissSaveNotice} aboveProfileSave={section === 'profile'} />
      {!betaDismissed && <BetaNotice member={member} onClose={() => {
        setBetaDismissed(true);
        focusContent();
      }} />}
      {!member.setupRequired && !member.setupOnNextOpen && <MemberReminder api={api} memberId={member.id} focusContent={focusContent} />}
      {!isAndroid && <NotificationPrompt api={api} memberId={member.id} paused={member.setupRequired || member.setupOnNextOpen ||
        (pathname === '/profile' && hash === '#notifications')} />}
    </>
  );
}

function Navigation({ className, isAdmin, mobile, section }: { className: string; isAdmin: boolean; mobile?: boolean; section: string }) {
  return (
    <nav className={className} aria-label="Main navigation"
      onFocus={mobile ? undefined : ({ target }) => { if (target instanceof HTMLElement) revealNavigationLink(target); }}>
      {navigation.filter((item) => isAdmin || !item.adminOnly).map(({ path, section: itemSection, label, Icon }) => (
        <Link key={path} to={path} aria-current={section === itemSection ? 'page' : undefined}>
          {mobile && <Icon size={23} strokeWidth={1.8} aria-hidden="true" />}
          <span>{label}</span>
        </Link>
      ))}
    </nav>
  );
}

const memberCount = (count: number) => `${count} ${count === 1 ? 'member' : 'members'}`;

function Crew({ section }: { section?: 'about' | 'code' }) {
  const tabs = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const activeTab = tabs.current?.querySelector<HTMLAnchorElement>('[aria-current="page"]');
    if (activeTab) revealNavigationLink(activeTab);
  }, [section]);

  return (
    <>
      <Intro eyebrow="Your people, within reach" title="Crew" summary="A familiar name when you feel like calling someone." />
      <nav className="subnav" aria-label="Crew sections" ref={tabs}
        onFocus={({ target }) => { if (target instanceof HTMLElement) revealNavigationLink(target); }}>
        <NavLink to="/crew" end>The Crew</NavLink>
        <NavLink to="/crew/about">About Virtue Crew</NavLink>
        <NavLink to="/crew/code">{crewCode.title}</NavLink>
      </nav>
      {section ? (
        <section className="[&_.subtitle]:max-w-none" aria-labelledby="crew-information-heading">
          <h2 id="crew-information-heading" className="mb-3">{section === 'about' ? 'About Virtue Crew' : crewCode.title}</h2>
          <StepContent data={section === 'about' ? crewWelcome : crewCode} nested />
        </section>
      ) : <CrewDirectory />}
    </>
  );
}

function CrewDirectory() {
  const { member, crew } = useOutletContext<AppContext>();
  const { data, error, refresh } = crew;
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  return (
    <>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && !error && (
        <>
          <div className="crew-summary">
            <div>
              <strong>{data.filter((person) => person.availableToChat).length} available to call</strong>
              <p className="hint mt-1">Based on shared availability</p>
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
  const { api, member, setMember } = useOutletContext<AppContext>();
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

const root = document.getElementById('root');
if (!root) throw new Error('The application root is missing.');
if (isAndroid) {
  document.addEventListener('click', openExternalAnchor);
  void AndroidApp.addListener('resume', () => window.dispatchEvent(new Event(nativeResume)));
  void AndroidApp.addListener('backButton', ({ canGoBack }) => {
    if (androidBackAction(canGoBack, window.history.state?.idx) === 'back') window.history.back();
    else void AndroidApp.minimizeApp();
  });
}
createRoot(root).render(<BrowserRouter><App /></BrowserRouter>);
