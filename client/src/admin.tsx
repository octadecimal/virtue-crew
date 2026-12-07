import { useDialogViewport } from './dialog-viewport';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useHookstate } from '@hookstate/core';
import { ArrowUp, Bell, CalendarClock, Check, ChevronDown, KeyRound, ListRestart, Send, ShieldMinus, ShieldPlus, Trash2, UserCheck, UserX } from 'lucide-react';
import { NavLink, useOutletContext } from 'react-router-dom';
import type { ReminderKind } from './member-reminder';
import { ActivityLog } from './activity-log';
import { adminUserColumns, adminUserRole, notificationColumns, sortAdminUsers, type AdminMember, type SortDirection } from './admin-users-sort';
import { requireJson, useAction, useResource } from './api';
import type { AppContext } from './app-types';
import { ChangelogEntries } from './changelog';
import { ConfirmModeration } from './moderation';
import { isAndroid, urls } from './native';
import { revealNavigationLink } from './navigation.ts';
import { localTimestamp } from './time.ts';
import { Avatar, Button, ConfirmAction, CopyLink, Feedback, Field, Intro, Loading, RequestError } from './ui';

const invitationMessage = 'You’re invited to join Virtue Crew! It’s a private, invite-only group for those of us in recovery who are at Virtue now or have spent time there.\n\nIt’s a place to stay in touch, plan get-togethers, and keep showing up for each other. We’d love to have you!';

type LinkSection = 'invites' | 'actions';
type AdminSectionName = LinkSection | 'users' | 'activity' | 'reports' | 'changelog' | 'developer';
type LinkDetails = { recipientName: string; memberId?: never } | { memberId: number; recipientName?: never };
type CreatedLink = { token: string; recipientName?: string };
type GeneratedLink = CreatedLink & { memberId: number | null };
type LinkRecord = {
  id: number;
  kind: 'invite' | 'reset';
  recipientName: string | null;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  status: 'active' | 'expired' | 'revoked' | 'used';
  usedBy: string | null;
};
type DatabaseScenario = { id: string; title: string; requiresDemoPassword: boolean };
type CleanupSummary = {
  removed: { members: number; meetups: number; windows: number; photos: number };
  retained: {
    members: { username: string; reasons: string[]; needsPasswordReset: boolean }[];
    meetups: { id: number; title: string; reason: string }[];
  };
};

export function Admin({ section }: { section: AdminSectionName }) {
  const { member } = useOutletContext<AppContext>();
  const tabs = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const activeTab = tabs.current?.querySelector<HTMLAnchorElement>('[aria-current="page"]');
    if (activeTab) revealNavigationLink(activeTab);
  }, [section, member.isAdmin]);
  if (!member.isAdmin) {
    return <Intro title="Admin access required" summary="Only crew admins can manage access." />;
  }
  return (
    <>
      <Intro title="Admin" summary="Manage access to your private crew." />
      <nav className="subnav" aria-label="Admin sections" ref={tabs}
        onFocus={({ target }) => { if (target instanceof HTMLElement) revealNavigationLink(target); }}>
        <NavLink to="/admin/invites">Invites</NavLink>
        <NavLink to="/admin/actions">Actions</NavLink>
        <NavLink to="/admin/users">Users</NavLink>
        <NavLink to="/admin/activity">Activity</NavLink>
        <NavLink to="/admin/reports">Reports</NavLink>
        <NavLink to="/admin/changelog">Changelog</NavLink>
        <NavLink to="/admin/developer">Developer</NavLink>
      </nav>
      {section === 'changelog' && <Changelog />}
      {section === 'developer' && <Developer />}
      {section === 'users' && <Users />}
      {section === 'activity' && <ActivityLog />}
      {section === 'reports' && <Reports />}
      {(section === 'invites' || section === 'actions') && <AdminSection key={section} section={section} />}
    </>
  );
}

type ReportSummary = {
  id: number; reporterName: string; senderName: string; isDirect: number; announcement: number;
  sentAt: number; submittedAt: number; resolvedAt: number | null;
  sourceType: 'message' | 'meetup_photo'; meetupTitle: string | null;
};
type ReportDetail = ReportSummary & {
  body: string; reason: string; hasPhoto: number; sourceId: number; meetupId: number | null; sourceRemoved: number;
  sharedMeetupPhoto?: { photoId: number; meetupId: number | null };
};

function reportSource(item: ReportSummary) {
  return item.sourceType === 'meetup_photo' ? 'Meetup photo'
    : item.isDirect ? 'Private Message' : item.announcement ? 'Announcement' : 'Crew Chat Message';
}

function Reports() {
  const { api, showSaveSuccess } = useOutletContext<AppContext>();
  const [status, setStatus] = useState<'open' | 'resolved'>('open');
  const [cursors, setCursors] = useState<number[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const before = cursors.at(-1);
  const reports = useResource<ReportSummary[]>(`/admin/reports?status=${status}${before ? `&before=${before}` : ''}`, api);
  const report = useResource<ReportDetail>(selected === null ? null : `/admin/reports/${selected}`, api);
  const action = useAction();
  const removal = useAction();
  const pending = action.pending || removal.pending;
  const lastReport = reports.data?.length === 50 ? reports.data.at(-1) : undefined;
  const current = report.error ? null : report.data;
  const meetupPhoto = current?.sourceType === 'meetup_photo';
  const reportPhoto = meetupPhoto ? {
    meetupId: current.meetupId, photoId: current.sourceId, removed: Boolean(current.sourceRemoved),
  } : current?.sharedMeetupPhoto && { ...current.sharedMeetupPhoto, removed: current.sharedMeetupPhoto.meetupId === null };
  return <section className="panel mt-4" aria-labelledby="reports-heading">
    <h2 id="reports-heading">Reports</h2>
    <div className="mt-2 flex gap-2" aria-label="Report status" role="group">
      {(['open', 'resolved'] as const).map(option => <Button key={option} variant="quiet" aria-pressed={status === option} disabled={pending}
        onClick={() => { setStatus(option); setCursors([]); setSelected(null); action.clear(); removal.clear(); }}>
        {option === 'open' ? 'Open' : 'Resolved'}
      </Button>)}
    </div>
    {reports.error ? <RequestError onRetry={reports.refresh}>{reports.error}</RequestError>
      : !reports.data ? <Loading />
      : reports.data.length ? <ul className="mt-2 space-y-1">
        {reports.data.map(item => <li key={item.id}>
          <Button variant="quiet" aria-pressed={selected === item.id} disabled={pending}
            onClick={() => { setSelected(item.id); action.clear(); removal.clear(); }}>
            {reportSource(item)} · {item.senderName} · {localTimestamp(new Date(item.submittedAt))}
          </Button>
        </li>)}
      </ul> : <p className="hint">No {status} reports on this page.</p>}
    <div className="flex gap-2">
      {before && <Button variant="quiet" disabled={pending} onClick={() => { setCursors(cursors.slice(0, -1)); setSelected(null); removal.clear(); }}>Newer Reports</Button>}
      {lastReport && <Button variant="quiet" disabled={pending} onClick={() => { setCursors([...cursors, lastReport.id]); setSelected(null); removal.clear(); }}>Older Reports</Button>}
    </div>
    {report.error && <RequestError onRetry={report.refresh}>{report.error}</RequestError>}
    {selected !== null && !current && !report.error && <Loading />}
    {current && <article className="mt-4 space-y-2 border-t border-border pt-4">
      {meetupPhoto && <p className="eyebrow">Meetup photo</p>}
      <h3>{meetupPhoto ? current.meetupTitle : reportSource(current)}</h3>
      <p>{meetupPhoto ? 'Uploaded' : 'Sent'} by {current.senderName} · {localTimestamp(new Date(current.sentAt))}</p>
      <p>Reported by {current.reporterName} · {localTimestamp(new Date(current.submittedAt))}</p>
      {current.body && <blockquote className="chat-message-excerpt" dir="auto">{current.body}</blockquote>}
      {current.hasPhoto ? <img className="max-h-80 max-w-full rounded" crossOrigin={isAndroid ? 'use-credentials' : undefined}
        src={urls.photo(`/api/admin/reports/${current.id}/photo`)}
        alt={reportPhoto ? 'Reported meetup photo' : 'Photo attached to the reported message'} /> : null}
      {current.reason && <div><h4>Reason</h4><p className="whitespace-pre-wrap break-words" dir="auto">{current.reason}</p></div>}
      {reportPhoto?.removed && <p>Photo removed</p>}
      <div className="flex flex-wrap items-center gap-2">
        {current.resolvedAt === null ? <Button variant="quiet" disabled={pending || report.refreshing} pending={action.pending}
          onClick={() => action.run(async () => {
            await api(`/admin/reports/${current.id}`, { method: 'PATCH' });
            setSelected(value => value === current.id ? null : value);
            reports.refresh();
            showSaveSuccess('Report resolved.');
          })}>{meetupPhoto ? 'Resolve report' : 'Resolve'}</Button> : <p>Resolved · {localTimestamp(new Date(current.resolvedAt))}</p>}
        {reportPhoto && !reportPhoto.removed && <ConfirmModeration title="Remove photo?" reasonLabel="Removal reason"
          action={removal} disabled={action.pending || report.refreshing} variant="danger-quiet" confirmVariant="danger" confirmLabel="Remove photo"
          description="Remove this photo from the meetup for everyone? The report and its evidence stay available until the original expiry."
          onConfirm={reason => removal.run(async () => {
            try {
              await api(`/meetups/${reportPhoto.meetupId}/photos/${reportPhoto.photoId}`, { method: 'DELETE', body: { reason } });
              showSaveSuccess('Photo removed.');
            } finally {
              report.refresh();
            }
          })}>Remove photo…</ConfirmModeration>}
      </div>
      {removal.error && <p className="text-error" role="alert">{removal.error}</p>}
    </article>}
    <Feedback action={action} />
  </section>;
}

function Changelog() {
  const { api } = useOutletContext<AppContext>();
  return (
    <section aria-labelledby="changelog-heading">
      <h2 id="changelog-heading">Changelog</h2>
      <ChangelogEntries path="/admin/changelog" api={api} />
    </section>
  );
}

function Developer() {
  const { member } = useOutletContext<AppContext>();
  const [cleanup, setCleanup] = useState<CleanupSummary | null>(null);
  const canManageDatabase = member.username.toLowerCase() === 'dylanh';

  return (
    <>
      <section aria-label="Database">
        <h2>Database</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <DatabaseAction disabled={!canManageDatabase} />
          {canManageDatabase && <DatabaseScenarios />}
          {canManageDatabase && <DatabaseAction onCleanup={setCleanup} />}
        </div>
        {!canManageDatabase && <p className="hint mt-2">Only the configured root admin dylanh can manage the database.</p>}
        {canManageDatabase && <CleanupResult result={cleanup} />}
      </section>
      <CreateUser />
    </>
  );
}

function DatabaseScenarios() {
  const { api } = useOutletContext<AppContext>();
  const { data, error, refresh } = useResource<DatabaseScenario[]>('/admin/database/scenarios', api);
  if (error) return <RequestError onRetry={refresh}>{error}</RequestError>;
  return data?.map(scenario => <DatabaseAction key={scenario.id} scenario={scenario} />);
}

function CleanupResult({ result }: { result: CleanupSummary | null }) {
  return (
    <div className="feedback" role="status">
      {result && (
        <>
          <p>{Object.values(result.removed).some(Boolean)
            ? `Removed ${result.removed.members} members and ${result.removed.meetups} meetups, plus ${result.removed.windows} dated windows and ${result.removed.photos} profile photos.`
            : 'No tracked demo data removed.'}</p>
          {(result.retained.members.length > 0 || result.retained.meetups.length > 0) && (
            <ul className="list-disc pl-5">
              {result.retained.members.map(({ username, reasons }) => (
                <li key={username}>Kept @{username} to preserve {reasons.join(', ')}.</li>
              ))}
              {result.retained.meetups.map(({ id, title, reason }) => (
                <li key={id}>Kept {title} ({reason}).</li>
              ))}
            </ul>
          )}
          {result.retained.members.some(member => member.needsPasswordReset) && (
            <p>Retained accounts that used the demo password need a password reset. Send a reset link from Actions.</p>
          )}
        </>
      )}
    </div>
  );
}

function DatabaseAction({ disabled, scenario, onCleanup }: { disabled?: boolean; scenario?: DatabaseScenario; onCleanup?: (result: CleanupSummary) => void }) {
  const { api, setMember, crew } = useOutletContext<AppContext>();
  const [open, setOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [demoPassword, setDemoPassword] = useState('');
  const action = useAction();
  const label = onCleanup ? 'Remove seeded data' : scenario ? `Load ${scenario.title}` : 'Reset database';
  const description = onCleanup
    ? 'This removes tracked Crew demo data and keeps other crew data. You’ll stay signed in. For older demos, use Reset database only if all crew data can be deleted.'
    : scenario
      ? `This permanently deletes all members except dylanh, clears all availability, meetups and shared photos, chat history, reports, links and sessions, and loads ${scenario.title}. Sign back in as dylanh or as a demo member.`
      : 'This permanently deletes all crew data and sessions. Sign back in as dylanh with your current password.';

  function changeOpen(next: boolean) {
    if (action.pending) return;
    setOpen(next);
    if (!next) {
      setCurrentPassword('');
      setDemoPassword('');
      action.clear();
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    action.run(async () => {
      if (onCleanup) {
        const result = requireJson(await api<CleanupSummary>('/admin/database/remove-seeded', {
          method: 'POST',
          body: { currentPassword },
        }));
        onCleanup(result);
        crew.refresh();
        setCurrentPassword('');
        setOpen(false);
        return;
      }
      await api('/admin/database/reset', {
        method: 'POST',
        body: { currentPassword, scenario: scenario?.id, demoPassword: scenario?.requiresDemoPassword ? demoPassword : undefined },
      });
      if (scenario?.requiresDemoPassword) window.location.replace('/login');
      else setMember(null);
    });
  }

  const viewportRef = useDialogViewport();
  return (
    <AlertDialog.Root open={open} onOpenChange={changeOpen}>
      <AlertDialog.Trigger asChild><Button variant={scenario || onCleanup ? 'quiet' : undefined} disabled={disabled}>{label}</Button></AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="dialog-overlay" />
        <AlertDialog.Content ref={viewportRef} className="dialog form-dialog" onEscapeKeyDown={(event) => action.pending && event.preventDefault()}>
          <AlertDialog.Title asChild><h2>{label}</h2></AlertDialog.Title>
          <AlertDialog.Description className="subtitle">{description}</AlertDialog.Description>
          <form onSubmit={submit} className="grid gap-3 mt-4">
            <Field label="Your current password" type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
            {scenario?.requiresDemoPassword && <Field label="Demo password" type="password" autoComplete="new-password"
              required minLength={8} maxLength={128} value={demoPassword} onChange={(event) => setDemoPassword(event.target.value)}
              hint="Choose a private password of 8–128 characters for demo01 through demo19. Use a different password from your own." />}
            <Feedback action={action} />
            <div className="dialog-actions">
              <AlertDialog.Cancel asChild><Button variant="quiet" disabled={action.pending}>Cancel</Button></AlertDialog.Cancel>
              <Button type="submit" disabled={action.pending} pending={action.pending}>{label}</Button>
            </div>
          </form>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function CreateUser() {
  const { api, crew, showSaveSuccess } = useOutletContext<AppContext>();
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const action = useAction();

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const login = username.trim();
    action.run(async () => {
      await api('/admin/members', { method: 'POST', body: { username: login, password, displayName: displayName.trim() } });
      setDisplayName('');
      setUsername('');
      setPassword('');
      crew.refresh();
      showSaveSuccess(`Created user ${login}.`);
    });
  }

  return (
    <section aria-label="Users" className="mt-6">
      <h2>Users</h2>
      <form onSubmit={create} className="grid gap-4 mt-3 max-w-md"
        data-release-editing={Boolean(displayName || username || password || action.pending) || undefined}>
        <Field label="Display name" name="displayName" autoComplete="off" required maxLength={80}
          hint="What should the crew call this member? A first name or nickname works great."
          value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
        <Field label="Username" name="username" autoComplete="off" autoCapitalize="none" spellCheck={false}
          required minLength={3} maxLength={32} pattern={'[A-Za-z0-9_\\-]{3,32}'}
          value={username} onChange={(event) => setUsername(event.target.value)} />
        <Field label="Password" name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={128}
          value={password} onChange={(event) => setPassword(event.target.value)} />
        <Button type="submit" disabled={action.pending} pending={action.pending}>Create user</Button>
      </form>
      <Feedback action={action} />
    </section>
  );
}

function UserStatusCell({ enabled, className }: { enabled: boolean; className?: string }) {
  const status = enabled ? 'Yes' : 'No';
  return <td className={className} title={status}>
    {enabled && <Check className="mx-auto size-4 text-success" aria-hidden="true" />}
    <span className="sr-only">{status}</span>
  </td>;
}

function Users() {
  const { api } = useOutletContext<AppContext>();
  const { data, error, refresh } = useResource<AdminMember[]>('/admin/members', api);
  const [sort, setSort] = useState<{ column: typeof adminUserColumns[number]; direction: SortDirection }>();
  const rows = data && sort ? sortAdminUsers(data, sort.column.value, sort.direction) : data;
  return (
    <section aria-label="Users">
      <h2>Users</h2>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {rows && (rows.length ? (
        <div className="admin-users-scroll" role="region" aria-label="Users table" tabIndex={0}>
          <table className="admin-users-table">
            <thead><tr>
              {adminUserColumns.map((column, index) => {
                const direction = sort?.column === column ? sort.direction : undefined;
                return <th key={column.label} scope="col" aria-sort={direction} title={column.title}
                  className={column.notification ? 'admin-users-notification' : undefined}>
                  <button type="button" onClick={() => setSort({ column, direction: direction === 'ascending' ? 'descending' : 'ascending' })}
                    onFocus={({ currentTarget }) => {
                      // Keep keyboard focus clear of the pinned first column.
                      if (index > 0 && currentTarget.matches(':focus-visible')) currentTarget.scrollIntoView({ block: 'nearest', inline: 'center' });
                    }}>
                    {column.label}
                    <ArrowUp aria-hidden="true" className={!direction ? 'invisible' : direction === 'descending' ? 'rotate-180' : undefined} />
                  </button>
                </th>;
              })}
            </tr></thead>
            <tbody>{rows.map(user => <tr key={user.id}>
              <th scope="row">
                <span className="block max-w-32 truncate sm:max-w-40" title={user.displayName}>{user.displayName}</span>
              </th>
              <td><span className="block max-w-32 truncate sm:max-w-40" title={user.username}>{user.username}</span></td>
              <td>{user.lastActiveAt ? localTimestamp(user.lastActiveAt) : 'No activity recorded'}</td>
              <td>{adminUserRole(user)}</td>
              <UserStatusCell enabled={!user.active} />
              <UserStatusCell enabled={user.acceptedTerms} />
              <td>{user.pushDeviceCount}</td>
              <UserStatusCell enabled={user.scheduleSet} />
              <UserStatusCell enabled={user.hasSobrietyDate} />
              <UserStatusCell enabled={user.hasPhone} />
              <UserStatusCell enabled={user.hasEmail} />
              {notificationColumns.map(([category]) => <UserStatusCell key={category} className="admin-users-notification"
                enabled={user.notificationCategories.some(enabled => enabled === category)} />)}
            </tr>)}</tbody>
          </table>
        </div>
      ) : <p className="note mt-3">No users yet.</p>)}
    </section>
  );
}

function AdminSection({ section }: { section: LinkSection }) {
  const { api, showSaveSuccess } = useOutletContext<AppContext>();
  const links = useResource<LinkRecord[]>('/admin/links', api);
  const generated = useHookstate<GeneratedLink | null>(null);
  const [recipientName, setRecipientName] = useState('');
  const action = useAction();
  const [pendingLink, setPendingLink] = useState<string>();
  const invites = section === 'invites';
  const kind = invites ? 'invite' : 'reset';

  function generate(details: LinkDetails) {
    action.run(async () => {
      setPendingLink(invites ? 'invite' : `reset:${details.memberId}`);
      const link = requireJson(await api<CreatedLink>('/admin/links', {
        method: 'POST',
        body: { kind, ...details },
      }));
      if (invites) setRecipientName('');
      generated.set({ ...link, memberId: details.memberId ?? null });
      links.refresh();
      showSaveSuccess(invites ? 'Invitation link generated.' : 'Password reset link generated.');
    });
  }

  function submitInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    generate({ recipientName: recipientName.trim() });
  }

  function revoke(id: number) {
    action.run(async () => {
      setPendingLink(`revoke:${id}`);
      await api(`/admin/links/${id}`, { method: 'DELETE' });
      generated.set(null);
      links.refresh();
      showSaveSuccess(invites ? 'Invitation revoked.' : 'Reset link revoked.');
    });
  }

  function refreshAfterDeletion(id: number) {
    if (generated.get()?.memberId === id) {
      generated.set(null);
      action.clear();
    }
    links.refresh();
  }

  const current = generated.get();
  const records = links.data?.filter((record) => record.kind === kind);
  const history = (
    <>
      <p className="hint mb-3">Any admin can revoke an active link.</p>
      {links.error && <RequestError onRetry={links.refresh}>{links.error}</RequestError>}
      {!records && !links.error && <Loading />}
      {records && (records.length ? (
        <ul className="grid gap-2.5">
          {records.map((record) => (
            <li key={record.id} className="panel">
              <div className="section-heading">
                <h3>{invites ? 'Invitation' : 'Password reset link'} #{record.id}</h3>
                <span className={`status-badge ${record.status === 'active' ? 'status-active' : ''}`}>{record.status}</span>
              </div>
              <dl className="invite-meta">
                {record.recipientName && <div><dt>Recipient</dt> <dd>{record.recipientName}</dd></div>}
                <div><dt>Created by</dt> <dd>{record.createdBy}</dd></div>
                <div><dt>Created</dt> <dd>{localTimestamp(record.createdAt)}</dd></div>
                <div><dt>Expires</dt> <dd>{localTimestamp(record.expiresAt)}</dd></div>
                {record.usedBy && <div><dt>Used by</dt> <dd>{record.usedBy}</dd></div>}
              </dl>
              {record.status === 'active' && (
                <div className="mt-3">
                  <ConfirmAction title={invites ? 'Revoke invitation' : 'Revoke reset link'} action={action}
                    pending={action.pending && pendingLink === `revoke:${record.id}`}
                    description="This link will stop working immediately." onConfirm={() => revoke(record.id)}>
                    {invites ? 'Revoke invite' : 'Revoke reset link'}
                  </ConfirmAction>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="note">{invites ? 'No invitations yet.' : 'No password reset links yet.'}</p>)}
    </>
  );
  return (
    <section aria-label={invites ? 'Invites' : 'Actions'}>
      {invites ? (
        <>
          <div className="facts mb-4 mt-0">
            <span className="fact">Single use</span>
            <span className="fact">Expires after seven days</span>
            <span className="fact">No email required</span>
          </div>
          <div className="invite-create">
            <div>
              <h2>Invite one person</h2>
              <p className="hint mt-1 max-w-[42ch]">Send the link through any channel. They’ll choose a username and password or continue with Google if it’s available.</p>
            </div>
            <form onSubmit={submitInvite} className="grid flex-1 gap-2"
              data-release-editing={Boolean(recipientName || action.pending) || undefined}>
              <Field label="Recipient name" name="recipientName" required maxLength={80} pattern={'.*\\S.*'}
                title="Enter a recipient name." value={recipientName} disabled={action.pending}
                onChange={(event) => setRecipientName(event.target.value)} />
              <Button type="submit" disabled={action.pending} pending={action.pending && pendingLink === 'invite'}>Generate invite</Button>
            </form>
          </div>
        </>
      ) : <MemberActions generate={generate} generating={action.pending} pendingLink={pendingLink} onDeleted={refreshAfterDeletion} />}
      {current && <NewLink key={current.token} current={current} invite={invites} />}
      <Feedback action={action} className="mb-5" />
      {invites ? (
        <>
          <div className="section-heading">
            <h2>All invites</h2>
            {records && <span className="hint">{records.length} total</span>}
          </div>
          {history}
        </>
      ) : (
        <details className="admin-disclosure">
          <summary>
            <span className="grow font-semibold">All password reset links</span>
            {records && <span className="hint">{records.length} total</span>}
            <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <div className="p-3 pt-0">{history}</div>
        </details>
      )}
    </section>
  );
}

function NewLink({ current, invite }: { current: GeneratedLink; invite: boolean }) {
  const { showSaveSuccess } = useOutletContext<AppContext>();
  const [includeMessage, setIncludeMessage] = useState(true);
  const route = invite ? 'join' : 'reset';
  const url = urls.share(`/${route}/${current.token}`);
  const withMessage = invite && includeMessage;
  const message = current.recipientName ? `Hey, ${current.recipientName}!\n\n${invitationMessage}` : invitationMessage;
  return (
    <section className="panel mt-4" aria-label={invite ? 'New invitation' : 'New password reset'}>
      <h2>{invite ? 'Your new invite link' : 'Your new password reset link'}</h2>
      <p className="hint mt-2">Expires after {invite ? 'seven days' : '24 hours'}. Copy the link before you leave this page.</p>
      {invite && (
        <label className="mt-3 inline-flex min-h-10 cursor-pointer items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={includeMessage} onChange={(event) => setIncludeMessage(event.target.checked)} />
          Include invitation message
        </label>
      )}
      <CopyLink label={withMessage ? 'Invitation message and link' : invite ? 'New invitation link' : 'New password reset link'}
        url={url} message={withMessage ? message : undefined} autoFocus onCopied={showSaveSuccess}
        rows={invite ? (withMessage ? 10 : 1) : undefined} />
      <p className="hint mt-1">Send this single-use link only to the person it’s for.</p>
    </section>
  );
}

function MemberReminderActions({ person, disabled, refresh }: { person: AdminMember; disabled: boolean; refresh: () => void }) {
  const { api, showSaveSuccess } = useOutletContext<AppContext>();
  const reminders = useAction();
  const notification = useAction();
  const [pendingReminder, setPendingReminder] = useState<ReminderKind>();

  function queue(kind: ReminderKind, label: string) {
    void reminders.run(async () => {
      setPendingReminder(kind);
      const { queued } = requireJson(await api<{ queued: boolean }>(`/admin/members/${person.id}/reminders`, {
        method: 'POST', body: { kind },
      }));
      showSaveSuccess(`${label} reminder ${queued ? 'queued' : 'already queued'}.`);
    });
  }

  function send() {
    notification.run(async () => {
      try {
        const { queued } = requireJson(await api<{ queued: number }>(`/admin/members/${person.id}/test-notification`, { method: 'POST' }));
        if (!queued) return `No eligible devices for ${person.displayName}.`;
        showSaveSuccess(`Test notification for ${person.displayName} queued on ${queued} ${queued === 1 ? 'device' : 'devices'}.`);
      } finally {
        refresh();
      }
    }, message => message ?? '');
  }

  return (
    <div className="mt-2">
      <div className="member-actions">
        {!person.hasSobrietyDate && <Button variant="quiet" disabled={disabled || reminders.pending} pending={reminders.pending && pendingReminder === 'sobriety'}
          onClick={() => queue('sobriety', 'Sober date')}>
          <CalendarClock size={16} aria-hidden="true" /> Sober date reminder
        </Button>}
        <Button variant="quiet" disabled={disabled || reminders.pending} pending={reminders.pending && pendingReminder === 'notifications'}
          onClick={() => queue('notifications', 'Notifications')}>
          <Bell size={16} aria-hidden="true" /> Notification reminder
        </Button>
        <Button variant="quiet" disabled={disabled || reminders.pending} pending={reminders.pending && pendingReminder === 'schedule'}
          onClick={() => queue('schedule', 'Schedule')}>
          <CalendarClock size={16} aria-hidden="true" /> Schedule reminder
        </Button>
        <Button variant="quiet" disabled={disabled || !person.notificationsEnabled || notification.pending} pending={notification.pending} onClick={send}>
          <Send size={16} aria-hidden="true" /> Test notification
        </Button>
      </div>
      <Feedback action={reminders} className="empty:mt-0 empty:min-h-0" />
      <Feedback action={notification} className="empty:mt-0 empty:min-h-0" />
    </div>
  );
}

const memberFilters = ['All', 'Active', 'Admins', 'Deactivated'] as const;

function MemberActions({ generate, generating, pendingLink, onDeleted }: {
  generate: (details: LinkDetails) => void; generating: boolean; pendingLink?: string; onDeleted: (id: number) => void;
}) {
  const { api, member, crew, showSaveSuccess } = useOutletContext<AppContext>();
  const { data, error, refresh, refreshing } = useResource<AdminMember[]>('/admin/members', api);
  const action = useAction();
  const [pendingMemberAction, setPendingMemberAction] = useState<string>();
  const canDelete = member.username.toLowerCase() === 'dylanh';
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<(typeof memberFilters)[number]>('All');
  const query = search.trim().replace(/^@/, '').toLowerCase();
  const matchingIds = new Set(data?.filter(person => {
    if (filter === 'Active' && !person.active) return false;
    if (filter === 'Admins' && !person.isAdmin) return false;
    if (filter === 'Deactivated' && person.active) return false;
    return person.displayName.toLowerCase().includes(query) || person.username.toLowerCase().includes(query);
  }).map(person => person.id));

  function update(id: number, body: { isAdmin: boolean } | { active: boolean; reason?: string }, message: string) {
    action.run(async () => {
      setPendingMemberAction(`${id}:${'active' in body ? 'status' : 'access'}`);
      await api(`/admin/members/${id}`, { method: 'PATCH', body });
      refresh();
      if ('active' in body) crew.refresh();
      showSaveSuccess(message);
    });
  }

  function scheduleSetup(person: AdminMember) {
    action.run(async () => {
      setPendingMemberAction(`${person.id}:setup`);
      await api(`/admin/members/${person.id}/setup`, { method: 'POST' });
      showSaveSuccess(`Setup will open for ${person.displayName} the next time they open the app.`);
    });
  }

  function remove(id: number, reason?: string) {
    action.run(async () => {
      setPendingMemberAction(`${id}:delete`);
      await api(`/admin/members/${id}`, { method: 'DELETE', body: { reason } });
      refresh();
      crew.refresh();
      onDeleted(id);
      showSaveSuccess('Member account permanently deleted.');
    });
  }

  return (
    <div className="border-b border-border pb-3">
      <h2 className="mb-3">Actions</h2>
      <Field label="Search members" type="search" placeholder="Display name or username" className="control"
        value={search} onChange={event => setSearch(event.target.value)} />
      <div className="my-3 flex flex-wrap gap-2" aria-label="Filter members" role="group">
        {memberFilters.map(option => <Button key={option} variant={filter === option ? 'primary' : 'quiet'}
          aria-pressed={filter === option} onClick={() => setFilter(option)}>{option}</Button>)}
      </div>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && <>
        <p className="hint mb-2" role="status">{matchingIds.size} of {data.length} members</p>
        {matchingIds.size === 0 && <p className="note">No members match your search or filter.</p>}
        <ul className="grid grid-cols-1 gap-2">
          {data.map(person => {
            const self = person.id === member.id;
            const canChangeStatus = !person.operatorManaged && (!person.active || !self);
            const canDeleteAccount = !person.operatorManaged && canDelete && !self;
            return (
              <li key={person.id} hidden={!matchingIds.has(person.id)}>
                <details className="admin-disclosure">
                  <summary>
                    <Avatar displayName={person.displayName} />
                    <span className="min-w-0 grow break-words">
                      <span className="block font-semibold">{person.displayName}
                        {self && <span className="hint ml-1.5">You</span>}
                      </span>
                      <span className="hint block break-all">@{person.username}</span>
                    </span>
                    <span className={`status-badge ${person.active && person.isAdmin ? 'status-active' : ''}`}>
                      {person.active ? (person.isAdmin ? 'Admin' : 'Member') : 'Deactivated'}
                    </span>
                    <ChevronDown size={16} aria-hidden="true" />
                  </summary>
                  <div className="space-y-3 px-3 pb-3">
                    {(person.active || person.operatorManaged) && <div className="border-t border-border pt-3">
                      <h3>Account &amp; access</h3>
                      {person.operatorManaged && <p className="hint mt-1">Account access is managed by the operator.</p>}
                      {person.active && <div className="member-actions mt-2">
                        <Button variant="quiet" title="Show setup the next time they open the app"
                          disabled={generating || action.pending} pending={action.pending && pendingMemberAction === `${person.id}:setup`}
                          onClick={() => scheduleSetup(person)}>
                          <ListRestart size={16} aria-hidden="true" /> Show setup
                        </Button>
                        {!person.operatorManaged && <>
                          <Button variant="quiet" title="Generate a password reset link" disabled={generating || action.pending}
                            pending={generating && pendingLink === `reset:${person.id}`}
                            onClick={() => generate({ memberId: person.id })}>
                            <KeyRound size={16} aria-hidden="true" /> Reset password
                          </Button>
                          {!self && <ConfirmAction title={person.isAdmin ? 'Remove admin access' : 'Grant admin access'} action={action}
                            pending={action.pending && pendingMemberAction === `${person.id}:access`}
                            description={person.isAdmin
                              ? `${person.displayName} will keep their member account but can no longer manage access.`
                              : `${person.displayName} will be able to manage crew access and issue password reset links.`}
                            onConfirm={() => update(person.id, { isAdmin: !person.isAdmin }, 'Member access updated.')}>
                            {person.isAdmin
                              ? <><ShieldMinus size={16} aria-hidden="true" /> Remove admin</>
                              : <><ShieldPlus size={16} aria-hidden="true" /> Make admin</>}
                          </ConfirmAction>}
                        </>}
                      </div>}
                    </div>}
                    <div className="border-t border-border pt-3">
                      <h3>Reminders &amp; notifications</h3>
                      <MemberReminderActions person={person} refresh={refresh}
                        disabled={refreshing || Boolean(error) || generating || action.pending} />
                    </div>
                    {(canChangeStatus || canDeleteAccount) && <div className="border-t border-border pt-3">
                      <h3 className="mb-2">Account status</h3>
                      <div className="member-actions">
                        {canChangeStatus && (person.active ? (
                          <ConfirmModeration title="Deactivate member" action={action} pending={action.pending && pendingMemberAction === `${person.id}:status`}
                            description={`${person.displayName} will lose access to Virtue Crew and their active sessions will end.`}
                            onConfirm={reason => update(person.id, { active: false, reason }, 'Member deactivated.')}>
                            <UserX size={16} aria-hidden="true" /> Deactivate
                          </ConfirmModeration>
                        ) : (
                          <ConfirmModeration title="Reactivate member" action={action} pending={action.pending && pendingMemberAction === `${person.id}:status`}
                            description={person.isAdmin
                              ? `${person.displayName} will be able to sign in again with their existing admin access.`
                              : `${person.displayName} will be able to sign in to Virtue Crew again.`}
                            onConfirm={reason => update(person.id, { active: true, reason }, 'Member reactivated.')}>
                            <UserCheck size={16} aria-hidden="true" /> Reactivate
                          </ConfirmModeration>
                        ))}
                        {canDeleteAccount && (
                          <ConfirmModeration title={`Permanently delete @${person.username}?`} action={action}
                            pending={action.pending && pendingMemberAction === `${person.id}:delete`}
                            variant="danger-quiet" confirmVariant="danger" confirmLabel="Permanently delete account" disabled={generating}
                            description={`This removes ${person.displayName}’s account, profile, group messages, direct conversations, availability, RSVPs, access links, and uploaded meetup photos. Meetups ${person.displayName} organized will also be deleted, including everyone’s responses and photos. Report evidence stays available for 90 days after submission. This cannot be undone.`}
                            onConfirm={reason => remove(person.id, reason)}>
                            <Trash2 size={16} aria-hidden="true" /> Delete account…
                          </ConfirmModeration>
                        )}
                      </div>
                    </div>}
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      </>}
      <Feedback action={action} />
    </div>
  );
}
