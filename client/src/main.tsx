import { useHookstate } from '@hookstate/core';
import { currentTermsVersion } from '../../server/src/terms-version';
import { App as AndroidApp } from '@capacitor/app';
import { CalendarDays, ChevronRight, Clock, House, MessageCircle, UsersRound } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Link, Navigate, NavLink, Outlet, Route, RouterProvider, Routes, useLocation, useMatch, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { Admin } from './admin';
import { request, requestError, useAction, useResource } from './api';
import type { RequestOptions } from './api';
import type { AppContext, CrewMember as CrewPerson, Member } from './app-types';
import { LinkLanding, SignIn } from './auth';
import { BetaNotice } from './beta-notice';
import { ReleaseUpdate } from './changelog';
import { Chat, ChatConversation, unreadLabel, useChatConnection } from './chat';
import { MyReminders, myRemindersPath } from './connection-reminders';
import { crewCode, crewOpenSource, crewWelcome, StepContent } from './crew-information';
import { CrewContact, CrewProfileActions, CrewProfileDetails, useCrewProfile } from './crew-profile';
import { FreeTime } from './free-time';
import { Help } from './help';
import { Home } from './home';
import { Expenses } from './expenses';
import { MemberReminder } from './member-reminder';
import { Meetup, Meetups, NewMeetup } from './meetups';
import type { MeetupDrafts } from './meetup-plan';
import { NewSpontaneous, Spontaneous } from './spontaneous';
import { ActivityIdeaDetail, ActivityIdeas, SuggestActivity } from './activity-ideas';
import { isAndroid, nativeResume, openExternalAnchor } from './native';
import {
  clearNativeNotifications, consumeNativeNotificationTap, listenForNotificationTap, nativeNotificationSession,
  refreshNativeNotifications,
} from './native-notifications';
import { androidAppLink, androidBackAction } from './native-urls';
import { revealNavigationLink, setupRedirect } from './navigation.ts';
import { clearDeviceNotifications, NotificationPrompt } from './notifications';
import { DeleteAccount } from './delete-account';
import { PrivacyPolicy } from './privacy-policy';
import { TermsOfService } from './terms-of-service';
import { Profile } from './profile';
import { AccountDeletion, PublicInformation } from './public-information';
import { SetupWizard } from './setup';
import { TimeZonePrompt } from './time-zone-prompt';
import { Avatar, Brand, Button, Feedback, Intro, Loading, RequestError, SaveToast, TopicNavigation, useSaveToast } from './ui';
import './styles.css';

const navigation = [
  { section: 'home', path: '/', label: 'Home', Icon: House },
  { section: 'meetups', path: '/meetups', label: 'Meetups', Icon: CalendarDays },
  { section: 'chat', path: '/chat', label: 'Chat', Icon: MessageCircle },
  { section: 'crew', path: '/crew', label: 'Crew', Icon: UsersRound },
  { section: 'free-time', path: '/free-time', label: 'Free Time', Icon: Clock },
];

function App() {
  const { search, hash } = useLocation();
  const session = useHookstate<{ member: Member | null; loading: boolean; error: string }>({ member: null, loading: true, error: '' });
  const memberId = useRef<number | undefined>(undefined);
  const setMember = useCallback((member: Member | null, { signedIn = false } = {}) => {
    if (isAndroid && (!member || (memberId.current !== undefined && member.id !== memberId.current))) {
      void clearNativeNotifications().catch(() => {});
    }
    memberId.current = member?.id;
    // Only a new session load or authentication should pick up newly scheduled setup.
    session.member.set(member && { ...member, setupOnNextOpen: signedIn && member.setupOnNextOpen });
  }, [session]);
  const api = useCallback(async <T,>(path: string, options?: RequestOptions) => {
    const version = nativeNotificationSession.version;
    try {
      return await request<T>(path, options);
    } catch (error) {
      if (requestError(error).status === 401 && !options?.signal?.aborted &&
        (!isAndroid || nativeNotificationSession.isCurrent(version))) setMember(null);
      throw error;
    }
  }, [setMember]);
  const loadSession = useCallback(async (signal?: AbortSignal) => {
    session.loading.set(true);
    try {
      const member = await request<Member>('/me', { signal });
      if (!signal?.aborted) {
        if (isAndroid && (!member || (memberId.current !== undefined && member.id !== memberId.current))) {
          void clearNativeNotifications().catch(() => {});
        }
        memberId.current = member?.id;
        session.set({ member, loading: false, error: '' });
      }
    } catch (error) {
      if (!signal?.aborted) {
        const { status, message } = requestError(error);
        if (isAndroid && status === 401) {
          memberId.current = undefined;
          void clearNativeNotifications().catch(() => {});
        }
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
        {error ? <RequestError onRetry={() => loadSession()} pending={loading}>{error}</RequestError> : <Loading />}
      </main>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={<SignIn member={member} setMember={setMember} />} />
      <Route path="/join/:token" element={<LinkLanding kind="invite" setMember={setMember} />} />
      <Route path="/reset/:token" element={<LinkLanding kind="reset" setMember={setMember} />} />
      <Route element={<Protected member={member} setMember={setMember} api={api} />}>
        <Route index element={<Home key={member?.id} />} />
        <Route path="/meetups" element={<Meetups />} />
        <Route path="/meetups/ideas" element={<ActivityIdeas />} />
        <Route path="/meetups/ideas/new" element={<SuggestActivity />} />
        <Route path="/meetups/ideas/:id" element={<ActivityIdeaDetail />} />
        <Route path="/meetups/new" element={<NewMeetup />} />
        <Route path="/meetups/anyone-free/new" element={<NewSpontaneous />} />
        <Route path="/meetups/anyone-free/:id" element={<Spontaneous />} />
        <Route path="/meetups/:id" element={<Meetup />} />
        <Route path="/free-time" element={<FreeTime />} />
        <Route path="/expenses" element={<Expenses />} />
        <Route path="/crew" element={<Crew />} />
        <Route path={myRemindersPath} element={<Crew section="reminders" />} />
        <Route path="/crew/about" element={<Crew section="about" />} />
        <Route path="/crew/code" element={<Navigate to="/crew/about#crew-code" replace />} />
        <Route path="/crew/open-source" element={<Navigate to="/crew/about#our-commitment" replace />} />
        <Route path="/crew/:id" element={<CrewMember />} />
        <Route path="/chat" element={<Chat />}>
          <Route index element={<ChatConversation />} />
          <Route path="announcements" element={<ChatConversation />} />
          <Route path="dm/:memberId" element={<ChatConversation />} />
        </Route>
        <Route path="/profile" element={<Profile />} />
        <Route path="/help" element={<Crew section="help" />} />
        <Route path="/setup" element={<SetupWizard />} />
        <Route path="/admin" element={<Navigate to="/admin/invites" replace />} />
        <Route path="/admin/invites" element={<Admin section="invites" />} />
        <Route path="/admin/users" element={<Admin section="users" />} />
        <Route path="/admin/activity" element={<Admin section="activity" />} />
        <Route path="/admin/reports" element={<Admin section="reports" />} />
        <Route path="/admin/changelog" element={<Admin section="changelog" />} />
        <Route path="/admin/developer" element={<Admin section="developer" />} />
        <Route path="/admin/actions" element={<Admin section="actions" />} />
        <Route path="/admin/members" element={<Navigate to={{ pathname: '/admin/actions', search, hash }} replace />} />
        <Route path="*" element={<>
          <Intro title="Page unavailable" summary="Check the address or return to your meetups." />
          <Link to="/meetups" className="text-link">Back to Meetups</Link>
        </>} />
      </Route>
    </Routes>
  );
}

function AndroidAppLinks() {
  const navigate = useNavigate();
  const navigation = useRef(navigate);
  useLayoutEffect(() => { navigation.current = navigate; }, [navigate]);

  useEffect(() => {
    let active = true;
    let opened = false;
    function open(url: string, replace: boolean) {
      const path = androidAppLink(url);
      if (!active || !path) return;
      opened = true;
      navigation.current(path, { replace });
    }
    const listener = AndroidApp.addListener('appUrlOpen', ({ url }) => open(url, false));
    void listener.then(async () => {
      if (!active || opened) return;
      const launch = await AndroidApp.getLaunchUrl();
      if (!opened && launch) open(launch.url, true);
    }).catch(() => {});
    return () => {
      active = false;
      void listener.then(handle => handle.remove()).catch(() => {});
    };
  }, []);
  return null;
}

function Protected({ member, ...props }: Pick<AppContext, 'api' | 'setMember'> & { member: Member | null }) {
  const { pathname, search, hash } = useLocation();
  if (!member) {
    return <Navigate to={`/login?${new URLSearchParams({ next: pathname + search + hash })}`} replace />;
  }
  if (member.acceptedTermsVersion !== currentTermsVersion) return <TermsPrompt key={member.id} member={member} setMember={props.setMember} />;
  if (member.setupOnNextOpen) {
    const setup = setupRedirect(pathname + search + hash);
    if (setup) return <Navigate to={setup} replace />;
  }
  if (pathname === '/' && member.setupRequired) return <Navigate to="/setup" replace />;
  return <Shell key={`${member.id}:${member.username}`} member={member} {...props} />;
}

function TermsPrompt({ member, setMember }: Pick<AppContext, 'member' | 'setMember'>) {
  const action = useAction();
  const logout = useAction();
  const deletion = useAction();
  const pending = action.pending || logout.pending || deletion.pending;
  const currentMember = useRef(member);
  const acceptanceRequest = useRef<AbortController | undefined>(undefined);
  currentMember.current = member;
  useEffect(() => {
    let controller: AbortController | undefined;
    function refresh() {
      if (document.visibilityState === 'hidden') return;
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      void request<Member>('/me', { signal }).then(updated => {
        if (signal.aborted || !updated) return;
        const previous = currentMember.current;
        setMember(updated.id === previous.id ? { ...updated, setupOnNextOpen: previous.setupOnNextOpen } : updated, { signedIn: true });
      }).catch(error => {
        if (!signal.aborted && requestError(error).status === 401) setMember(null);
      });
    }
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    if (isAndroid) window.addEventListener(nativeResume, refresh);
    return () => {
      controller?.abort();
      acceptanceRequest.current?.abort();
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      if (isAndroid) window.removeEventListener(nativeResume, refresh);
    };
  }, [member.id, setMember]);
  const { pathname, search, hash } = useLocation();
  const state = { termsReturn: pathname + search + hash };
  return <main className="auth-page">
    <Brand />
    <Intro title="Before you continue" summary="Please read our terms and privacy policy. They explain how the crew works and how we look after your information." />
    <ul className="divide-y divide-border rounded-xl border border-border bg-card px-4">
      {[['/terms', 'Terms of Service'], ['/privacy', 'Privacy Policy']].map(([path, label]) => <li key={path}>
        <Link className="flex min-h-14 items-center justify-between gap-3 font-semibold" to={path} state={state}>
          {label}<ChevronRight size={18} className="shrink-0 text-muted" aria-hidden="true" />
        </Link>
      </li>)}
    </ul>
    <div className="mt-4 grid gap-3">
      <Button pending={action.pending} disabled={pending} onClick={() => action.run(async () => {
        const controller = new AbortController();
        acceptanceRequest.current = controller;
        await request('/auth/terms', { method: 'POST', body: { version: currentTermsVersion, memberId: member.id }, signal: controller.signal });
        const updated = await request<Member>('/me', { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!updated || updated.id !== member.id) throw new Error('Your signed-in account changed. Reload and try again.');
        setMember({ ...updated, setupOnNextOpen: member.setupOnNextOpen }, { signedIn: true });
      })}>Agree and Continue</Button>
      <Button variant="quiet" pending={logout.pending} disabled={pending} onClick={() => logout.run(async () => {
        await request('/auth/logout', { method: 'POST' }).catch((error) => {
          if (error.status !== 401) throw error;
        });
        await clearDeviceNotifications().catch(() => {});
        setMember(null);
      })}>Sign Out</Button>
    </div>
    <Feedback action={action} />
    <Feedback action={logout} />
    <div className="mt-10 border-t border-border pt-3 text-sm text-muted">
      <p>Don’t want to agree? You can{' '}
        <DeleteAccount member={member} action={deletion} trigger={<button type="button" className="text-link inline-flex min-h-11 items-center disabled:cursor-not-allowed disabled:opacity-60" disabled={pending}>delete your account</button>} />.
      </p>
      <p><Link className="text-link inline-flex min-h-11 items-center" to="/account-deletion" state={state}>How account deletion works</Link></p>
    </div>
  </main>;
}

function Shell({ member, setMember, api }: Pick<AppContext, 'member' | 'setMember' | 'api'>) {
  const { pathname, hash, key } = useLocation();
  const about = Boolean(useMatch('/crew/about'));
  const setup = Boolean(useMatch('/setup'));
  const help = Boolean(useMatch('/help'));
  const firstPart = pathname.split('/')[1].toLowerCase() || 'home';
  // Profile, Help, About and Admin live behind the avatar, so they mark it and no tab.
  const section = help || about || firstPart === 'admin' ? 'profile' : firstPart;
  const profile = firstPart === 'profile';
  // A Profile section is a page of its own, though only the hash changes.
  const page = profile ? pathname + hash : pathname;
  const crew = useResource<CrewPerson[]>('/crew', api);
  const chat = useChatConnection({ member, setMember, api, crew }, !setup);
  // Held here so that every way a session ends, and a reload, clears them.
  const [meetupDrafts] = useState<MeetupDrafts>(() => new Map());
  const [betaDismissed, setBetaDismissed] = useState(true); // Keep the notice available for a future beta launch.
  const { notice, showSaveSuccess, onDismiss, setNotice } = useSaveToast();
  const main = useRef<HTMLElement>(null);
  const focusContent = () => main.current?.focus({ preventScroll: true });

  useEffect(() => {
    if (!isAndroid) return;
    let check = new AbortController();
    const refreshNotifications = (signal: AbortSignal) =>
      refreshNativeNotifications(api, member.id, signal).catch(() => {});
    void refreshNotifications(check.signal);
    function resume() {
      check.abort();
      const { signal } = check = new AbortController();
      void api<Member>('/me', { signal }).then(current => {
        if (signal.aborted || !current) return;
        if (current.id !== member.id || current.username !== member.username) setMember(current);
        else {
          crew.refresh();
          void refreshNotifications(signal);
        }
      }).catch(() => {
        // The authenticated API clears an expired session.
      });
    }
    window.addEventListener(nativeResume, resume);
    return () => {
      check.abort();
      window.removeEventListener(nativeResume, resume);
    };
  }, [api, crew.refresh, member.id, member.username, setMember]);

  const navigate = useNavigate();
  useEffect(() => {
    if (!isAndroid) return;
    const controller = new AbortController();
    const { signal } = controller;
    const openTap = () => {
      void consumeNativeNotificationTap(api, member.id, signal).then(url => {
        if (url && !signal.aborted) navigate(url);
      }).catch(() => {});
    };
    const listener = listenForNotificationTap(openTap);
    void listener.then(() => { if (!signal.aborted) openTap(); }).catch(() => {});
    return () => {
      controller.abort();
      void listener.then(handle => handle.remove()).catch(() => {});
    };
  }, [api, member.id, navigate]);

  useEffect(() => {
    setNotice(null);
  }, [setup, setNotice]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let lastReport = -Infinity;
    function reportActivity() {
      const now = performance.now();
      if (document.visibilityState !== 'visible' || !document.hasFocus() || now - lastReport < 60_000) return;
      lastReport = now;
      const report = isAndroid ? api : request;
      void report('/auth/activity', {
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
  }, [api, member.id]);

  useEffect(() => {
    main.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [page]);

  useEffect(() => {
    const target = pathname === '/profile' && hash === '#notifications' ? document.getElementById('notifications')
      : (help || pathname === '/crew/about') && hash ? document.getElementById(hash.slice(1)) : undefined;
    if (!target || !main.current?.contains(target)) return;
    if (help && target.tagName === 'SUMMARY' && target.parentElement instanceof HTMLDetailsElement) {
      target.parentElement.open = true;
    }
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: help || pathname === '/crew/about' ? 'start' : 'center' });
  }, [pathname, hash, key, help]);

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

  useEffect(() => {
    if (setup) return;
    const tabbar = document.querySelector<HTMLElement>('.mobile-tabbar');
    if (!tabbar) return;
    const update = () => {
      const height = tabbar.getBoundingClientRect().height;
      if (height > 0) {
        document.documentElement.style.setProperty('--mobile-tabbar-height', `${height}px`);
      } else {
        document.documentElement.style.removeProperty('--mobile-tabbar-height');
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(tabbar, { box: 'border-box' });
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty('--mobile-tabbar-height');
    };
  }, [setup]);

  const context: AppContext = { member, setMember, api, crew, chat, focusContent, showSaveSuccess, meetupDrafts };
  const releaseUpdate = !isAndroid && <ReleaseUpdate paused={setup} />;
  const saveToast = <SaveToast notice={notice} onDismiss={onDismiss}
    aboveBottomActions={setup || (profile && (hash === '#about' || hash === '#privacy'))} />;
  if (setup) return <>{releaseUpdate}<Outlet context={context} />{saveToast}</>;

  return (
    <>
      {releaseUpdate}
      <a href="#content" className="skip-link" onClick={event => {
        // Leave the address alone: its hash names the open Profile section.
        event.preventDefault();
        main.current?.scrollIntoView();
        focusContent();
      }}>Skip to content</a>
      <header className="topbar shell-width">
        <Brand to="/" />
        <Navigation className="primary-nav" section={section} unreadCount={chat.unreadCount ?? 0} />
        <Link to="/profile" className="header-profile" aria-label="Your Profile" aria-current={section === 'profile' ? 'page' : undefined}>
          <Avatar displayName={member.displayName} photoUrl={member.photoUrl} />
        </Link>
      </header>
      <main className={`page shell-width${section === 'chat' ? ' chat-page' : ''}`} id="content" tabIndex={-1} ref={main}>
        <Outlet context={context} />
      </main>
      <Navigation className="mobile-tabbar" section={section} unreadCount={chat.unreadCount ?? 0} mobile />
      {saveToast}
      {!betaDismissed && <BetaNotice member={member} onClose={() => {
        setBetaDismissed(true);
        focusContent();
      }} />}
      {!member.setupRequired && !member.setupOnNextOpen && <MemberReminder api={api} memberId={member.id}
        hasSobrietyDate={Boolean(member.sobrietyDate)} focusContent={focusContent} />}
      <TimeZonePrompt member={member} api={api} setMember={setMember} crew={crew} showSaveSuccess={showSaveSuccess}
        paused={member.setupRequired || member.setupOnNextOpen || Boolean(member.setupStep) || member.setupNamePending} />
      <NotificationPrompt api={api} memberId={member.id} showSaveSuccess={showSaveSuccess} paused={member.setupRequired || member.setupOnNextOpen ||
        (pathname === '/profile' && hash === '#notifications')} />
    </>
  );
}

function Navigation({ className, mobile, section, unreadCount }: { className: string; mobile?: boolean; section: string; unreadCount: number }) {
  return (
    <nav className={className} aria-label="Main navigation"
      onFocus={mobile ? undefined : ({ target }) => { if (target instanceof HTMLElement) revealNavigationLink(target); }}>
      {navigation.map(({ path, section: itemSection, label, Icon }) => (
        <Link key={path} to={path} aria-current={section === itemSection ? 'page' : undefined}
          aria-description={itemSection === 'chat' && unreadCount > 0 ? unreadLabel(unreadCount) : undefined}>
          {mobile && <Icon size={23} strokeWidth={1.8} aria-hidden="true" />}
          <span>{label}</span>
          {itemSection === 'chat' && unreadCount > 0 && <span className="chat-unread-badge nav-unread-badge" aria-hidden="true">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>}
        </Link>
      ))}
    </nav>
  );
}

const memberCount = (count: number) => `${count} ${count === 1 ? 'member' : 'members'}`;

const helpTitle = 'Help & FAQ';
const aboutSections = [
  ['about-virtue-crew', 'About Virtue Crew', crewWelcome],
  ['crew-code', crewCode.title, crewCode],
  ['our-commitment', crewOpenSource.title, crewOpenSource],
] as const;

function Crew({ section }: { section?: 'about' | 'reminders' | 'help' }) {
  const tabs = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const activeTab = tabs.current?.querySelector<HTMLAnchorElement>('[aria-current="page"]');
    if (activeTab) revealNavigationLink(activeTab);
  }, [section]);

  return (
    <>
      <Intro title={section === 'help' ? helpTitle : section === 'about' ? 'About' : 'Crew'} summary={section === 'help'
        ? 'Find answers about your account, making plans, and staying in touch with the crew.'
        : section === 'about' ? 'Get to know Virtue Crew, the Crew Code, and our commitment to a free, private space for recovery.'
        : 'A familiar name when you feel like calling someone.'} />
      {section !== 'about' && section !== 'help' && <nav className="subnav" aria-label="Crew sections" ref={tabs}
        onFocus={({ target }) => { if (target instanceof HTMLElement) revealNavigationLink(target); }}>
        <NavLink to="/crew" end>The Crew</NavLink>
        <NavLink to={myRemindersPath}>My Reminders</NavLink>
      </nav>}
      {section === 'about' ? <>
        <TopicNavigation label="About topics" topics={aboutSections.map(([id, title]) => ({ id, title }))} />
        {aboutSections.map(([id, title, data], index) =>
          <section key={id} className="mb-8 [&_.subtitle]:max-w-none" aria-labelledby={id}>
            <h2 id={id} tabIndex={-1} className="mb-3 scroll-mt-4">{title}</h2>
            <StepContent data={data} nested cards={index > 0} />
          </section>)}
      </> : section === 'reminders' ? <MyReminders /> : section === 'help' ? <Help /> : <CrewDirectory />}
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
      {data && !error && (data.length === 0
        ? <p className="empty-state">No crew members to show yet. Members will appear here as they join.</p>
        : (
        <>
          <div className="crew-summary">
            <strong><span className="dot" aria-hidden="true" />{data.filter((person) => person.availableToChat).length} available to call</strong>
            <span className="hint whitespace-nowrap">{memberCount(data.length)}</span>
          </div>
          <ul className="crew-directory">
            {data.map((person) => (
              <li className="panel crew-member" key={person.id}>
                <div className="member-heading">
                  <Avatar displayName={person.displayName} photoUrl={person.photoUrl} lazy />
                  <h2>
                    <Link className="crew-member-link" to={`/crew/${person.id}`}>{person.displayName}</Link>
                    {person.id === member.id && <span className="hint ml-1.5 font-normal">You</span>}
                  </h2>
                </div>
                <ChevronRight className="crew-member-chevron" size={18} aria-hidden="true" />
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
      ))}
    </>
  );
}

function CrewMember() {
  const { api, member, setMember, chat, showSaveSuccess } = useOutletContext<AppContext>();
  const { id } = useParams();
  const { data, error, refresh, refreshing } = useCrewProfile(id, api, chat.updates);

  return (
    <div className="crew-profile-page">
      <Link to="/crew" className="back-link"><span aria-hidden="true" className="mr-1">←</span>Back to Crew</Link>
      {error && <>
        <Intro title="Crew profile" />
        <RequestError onRetry={refresh} pending={refreshing}>{error}</RequestError>
      </>}
      {!data && !error && <Loading />}
      {data && !error && (
        <>
          <header className="crew-profile-hero">
            <div className="crew-profile-identity">
              <Avatar displayName={data.displayName} photoUrl={data.photoUrl} className="crew-profile-avatar" />
              <Intro title={data.displayName} />
            </div>
            <CrewProfileActions person={data} viewerId={member.id} api={api} showSaveSuccess={showSaveSuccess} />
          </header>
          <CrewProfileDetails person={data} api={api} viewerId={member.id} setMember={setMember}
            refresh={refresh} refreshing={refreshing} showSaveSuccess={showSaveSuccess} />
        </>
      )}
    </div>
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
// A data router, so that Profile can block moves that would drop unsaved changes. The routes stay in <Routes>.
const router = createBrowserRouter([{ path: '*', element: <>
  {isAndroid && <AndroidAppLinks />}
  <Routes>
    <Route element={<PublicInformation />}>
      <Route path="/privacy" element={<PrivacyPolicy />} />
      <Route path="/terms" element={<TermsOfService />} />
      <Route path="/account-deletion" element={<AccountDeletion />} />
    </Route>
    <Route path="*" element={<App />} />
  </Routes>
</> }]);
createRoot(root).render(<RouterProvider router={router} />);
