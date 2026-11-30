import { useHookstate } from '@hookstate/core';
import { CalendarDays, CircleHelp, Clock, Mail, MessageCircle, Phone, ShieldCheck, UserRound, UsersRound, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes, useLocation, useOutletContext, useParams } from 'react-router-dom';
import { Admin } from './admin.jsx';
import { request, useResource } from './api.js';
import confirmIllustration from './assets/guide/confirm.webp';
import findTimeIllustration from './assets/guide/find-time.webp';
import freeTimeIllustration from './assets/guide/free-time.webp';
import stayInTouchIllustration from './assets/guide/stay-in-touch.webp';
import { LinkLanding, SignIn } from './auth.jsx';
import { Chat, ChatConversation } from './chat.jsx';
import { FreeTime } from './free-time.jsx';
import { Meetup, Meetups, NewMeetup } from './meetups.jsx';
import { Profile } from './profile.jsx';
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
        <Route path="/crew/:id" element={<CrewMember />} />
        <Route path="/chat" element={<Chat />}>
          <Route index element={<ChatConversation />} />
          <Route path="dm/:memberId" element={<ChatConversation />} />
        </Route>
        <Route path="/profile" element={<Profile />} />
        <Route path="/admin" element={<Navigate to="/admin/invites" replace />} />
        <Route path="/admin/invites" element={<Admin section="invites" />} />
        <Route path="/admin/users" element={<Admin section="users" />} />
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
  return <Shell key={`${props.member.id}:${props.member.username}`} {...props} />;
}

function Shell({ member, setMember, api }) {
  const { pathname } = useLocation();
  const section = pathname.split('/')[1].toLowerCase() || 'meetups';
  const crew = useResource('/crew', api);
  const main = useRef(null);
  const focusContent = () => main.current?.focus({ preventScroll: true });

  useEffect(() => {
    main.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pathname]);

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

  return (
    <>
      <a href="#content" className="skip-link">Skip to content</a>
      <header className="topbar shell-width">
        <Brand to="/" />
        <Navigation className="primary-nav" section={section} isAdmin={member.isAdmin} />
        <div className="header-guide">
          <span className="tagline">One day at a time, together.</span>
          <Guide />
        </div>
      </header>
      <main className={`page shell-width${section === 'chat' ? ' chat-page' : ''}`} id="content" tabIndex={-1} ref={main}>
        <Outlet context={{ member, setMember, api, crew, focusContent }} />
      </main>
      <Navigation className="mobile-tabbar" section={section} isAdmin={member.isAdmin} mobile />
    </>
  );
}

const guidePages = [
  {
    title: 'Save Your Free Time', illustration: freeTimeIllustration,
    description: 'In My Free Time, save your usual weekly hours and add one-time windows. Use “Change one date” to adjust a single day of your weekly schedule. Times are shown in Pacific time.',
  },
  {
    title: 'Find a Time Together', illustration: findTimeIllustration,
    description: 'Start with a date and duration. Suggestions fit the organizer’s saved availability for the full meetup. The organizer can explore nearby dates and propose a time. Invitees can open the proposal in Meetups.',
  },
  {
    title: 'Confirm the Plan', illustration: confirmIllustration,
    description: 'Invitees reply Can make it, Maybe, or Can’t make it to the active proposal. The organizer can replace or confirm it, then members can add the confirmed meetup to their calendars.',
  },
  {
    title: 'Stay in Touch', illustration: stayInTouchIllustration,
    description: 'Crew shows the contact details members choose to share. In Profile, choose which details to share and whether to show when you’re available to call.',
  },
];

function Guide() {
  const [index, setIndex] = useState(0);
  const trigger = useRef(null);
  const dialog = useRef(null);
  const content = useRef(null);
  const heading = useRef(null);
  const { title, illustration, description } = guidePages[index];
  const lastPage = index === guidePages.length - 1;

  useLayoutEffect(() => {
    if (dialog.current.open) {
      content.current.scrollTop = 0;
      heading.current.focus({ preventScroll: true });
    }
  }, [index]);

  return (
    <>
      <button type="button" className="guide-icon" aria-label="Guide" aria-haspopup="dialog" ref={trigger}
        onClick={() => {
          dialog.current.showModal();
          content.current.scrollTop = 0;
        }}>
        <CircleHelp size={19} aria-hidden="true" />
      </button>
      <dialog className="guide-dialog" ref={dialog} aria-labelledby="guide-title" onClose={() => {
        setIndex(0);
        trigger.current?.focus();
      }}>
        <div className="guide-heading">
          <h2 id="guide-title" className="text-lg">How Virtue Crew Works</h2>
          <button type="button" className="guide-icon" aria-label="Close" onClick={() => dialog.current.close()}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <section className="guide-page" aria-labelledby="guide-page-title" tabIndex={0} ref={content}>
          <h3 id="guide-page-title" aria-describedby="guide-progress" tabIndex={-1} ref={heading}>{title}</h3>
          <img src={illustration} alt="" width={960} height={480} />
          <p>{description}</p>
        </section>
        <div className="guide-controls">
          <Button variant="quiet" disabled={index === 0} onClick={() => setIndex(index - 1)}>Back</Button>
          <p id="guide-progress">Page {index + 1} of {guidePages.length}</p>
          <Button onClick={() => {
            if (lastPage) dialog.current.close();
            else setIndex(index + 1);
          }}>{lastPage ? 'Done' : 'Next'}</Button>
        </div>
      </dialog>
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

function CrewContact({ person, directory }) {
  const phoneIcon = directory && <Phone className="crew-contact-icon" size={14} aria-hidden="true" />;
  const emailIcon = directory && <Mail className="crew-contact-icon" size={14} aria-hidden="true" />;
  return (
    <>
      {person.phone && (
        <a className="phone-link text-link" href={`tel:+1${person.phone.replace(/-/g, '')}`}>
          {phoneIcon}<span>{person.phone}</span>
        </a>
      )}
      {person.email && (
        <a className="email-link text-link" href={`mailto:${encodeURIComponent(person.email).replace('%40', '@')}`} title={directory ? person.email : undefined}>
          {emailIcon}<span>{person.email}</span>
        </a>
      )}
      {person.availableToChat && (
        <div className="chat-status">
          <span className="font-semibold text-success"><span className="dot" aria-hidden="true" />Available to call</span>
        </div>
      )}
    </>
  );
}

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
  const { api, member } = useOutletContext();
  const { id } = useParams();
  const { data, error, refresh } = useResource(`/crew/${encodeURIComponent(id)}`, api);

  useEffect(() => {
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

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
          {data.id !== member.id && <Link to={`/chat/dm/${data.id}`} className="button primary mt-4">
            <MessageCircle size={16} aria-hidden="true" />Message
          </Link>}
          {data.aboutMe && (
            <section className="panel mt-4">
              <h2>About Me</h2>
              <p className="mt-2 whitespace-pre-wrap break-words">{data.aboutMe}</p>
            </section>
          )}
          {(data.phone || data.email || data.availableToChat) && (
            <section className="panel mt-4">
              <h2>Contact</h2>
              <CrewContact person={data} />
            </section>
          )}
        </>
      )}
    </>
  );
}

createRoot(document.getElementById('root')).render(<BrowserRouter><App /></BrowserRouter>);
