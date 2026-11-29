import { useHookstate } from '@hookstate/core';
import { NavLink, useOutletContext } from 'react-router-dom';
import { useAction, useResource } from './api.js';
import { pacificTimestamp } from './time.js';
import { Button, ConfirmAction, CopyLink, Feedback, Intro, Loading, RequestError } from './ui.jsx';

export function Admin({ section }) {
  const { member } = useOutletContext();
  if (!member.isAdmin) {
    return <Intro title="Admin access required" summary="Only crew admins can manage access." />;
  }
  return (
    <>
      <Intro eyebrow="Crew management" title="Admin" summary="Manage access to your private crew." />
      <nav className="subnav" aria-label="Admin sections">
        <NavLink to="/admin/invites">Invites</NavLink>
        <NavLink to="/admin/members">Members</NavLink>
      </nav>
      <AdminSection key={section} section={section} />
    </>
  );
}

function AdminSection({ section }) {
  const { api } = useOutletContext();
  const links = useResource('/admin/links', api);
  const generated = useHookstate(null);
  const action = useAction();
  const invites = section === 'invites';
  const kind = invites ? 'invite' : 'reset';

  function generate(memberId) {
    action.run(async () => {
      const link = await api('/admin/links', {
        method: 'POST',
        body: invites ? { kind } : { kind, memberId },
      });
      generated.set(link);
      links.refresh();
    }, invites ? 'Invitation link generated.' : 'Password reset link generated.');
  }

  function revoke(id) {
    action.run(async () => {
      await api(`/admin/links/${id}`, { method: 'DELETE' });
      generated.set(null);
      links.refresh();
    }, invites ? 'Invitation revoked.' : 'Reset link revoked.');
  }

  const current = generated.get();
  const records = links.data?.filter((record) => record.kind === kind);
  return (
    <section aria-label={invites ? 'Invites' : 'Members'}>
      {invites ? (
        <>
          <div className="facts mb-4 mt-0">
            <span className="fact">Single use</span>
            <span className="fact">Expires after 24 hours</span>
            <span className="fact">No email required</span>
          </div>
          <div className="invite-create">
            <div>
              <h2>Invite one person</h2>
              <p className="hint mt-1 max-w-[42ch]">Send the link through any channel. They’ll choose a username and password to join.</p>
            </div>
            <Button disabled={action.pending} onClick={() => generate()}>Generate invite</Button>
          </div>
        </>
      ) : <Members generate={generate} generating={action.pending} />}
      {current && <NewLink key={current.token} current={current} invite={invites} />}
      <Feedback action={action} className="mb-5" />
      <div className="section-heading">
        <h2>{invites ? 'All invites' : 'All password reset links'}</h2>
        {records && <span className="hint">{records.length} total</span>}
      </div>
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
                <div><dt>Created by</dt> <dd>{record.createdBy}</dd></div>
                <div><dt>Created</dt> <dd>{pacificTimestamp(record.createdAt)}</dd></div>
                <div><dt>Expires</dt> <dd>{pacificTimestamp(record.expiresAt)}</dd></div>
                {record.usedBy && <div><dt>Used by</dt> <dd>{record.usedBy}</dd></div>}
              </dl>
              {record.status === 'active' && (
                <div className="mt-3">
                  <ConfirmAction title={invites ? 'Revoke invitation' : 'Revoke reset link'} action={action}
                    description="This link will stop working immediately." onConfirm={() => revoke(record.id)}>
                    {invites ? 'Revoke invite' : 'Revoke reset link'}
                  </ConfirmAction>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="note">{invites ? 'No invitations yet.' : 'No password reset links yet.'}</p>)}
    </section>
  );
}

function NewLink({ current, invite }) {
  const route = invite ? 'join' : 'reset';
  return (
    <section className="panel mt-4" aria-label={invite ? 'New invitation' : 'New password reset'}>
      <h2>{invite ? 'Your new invite link' : 'Your new password reset link'}</h2>
      <p className="hint mt-2">Expires after 24 hours. Copy the link before you leave this page.</p>
      <CopyLink label={invite ? 'New invitation link' : 'New password reset link'} autoFocus
        url={new URL(`/${route}/${current.token}`, window.location.origin).href} />
      <p className="hint mt-1">Send this single-use link only to the person it’s for.</p>
    </section>
  );
}

function Members({ generate, generating }) {
  const { api, member, crew } = useOutletContext();
  const { data, error, refresh } = useResource('/admin/members', api);
  const action = useAction();

  function update(id, body, feedback) {
    action.run(async () => {
      await api(`/admin/members/${id}`, { method: 'PATCH', body });
      refresh();
      if (body.active === false) crew.refresh();
    }, feedback);
  }

  return (
    <div className="border-b border-border pb-5">
      <h2 className="mb-3">Crew members</h2>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && (
        <ul className="grid gap-2.5">
          {data.map((person) => (
            <li key={person.id} className="panel">
              <div className="section-heading">
                <h3 className="min-w-0 break-words">{person.displayName}
                  {person.id === member.id && <span className="hint ml-1.5 font-normal">You</span>}
                </h3>
                <span className={`status-badge ${person.active && person.isAdmin ? 'status-active' : ''}`}>
                  {person.active ? (person.isAdmin ? 'Admin' : 'Member') : 'Deactivated'}
                </span>
              </div>
              <p className="hint break-all">@{person.username}</p>
              {person.operatorManaged && <p className="hint">Account access is managed by the operator.</p>}
              {person.active && !person.operatorManaged && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button variant="quiet" disabled={generating || action.pending} onClick={() => generate(person.id)}>
                    Generate reset link
                  </Button>
                  {person.id !== member.id && (
                    <>
                      <ConfirmAction title={person.isAdmin ? 'Remove admin access' : 'Grant admin access'} action={action}
                        description={person.isAdmin
                          ? `${person.displayName} will keep their member account but can no longer manage access.`
                          : `${person.displayName} will be able to manage crew access and issue password reset links.`}
                        onConfirm={() => update(person.id, { isAdmin: !person.isAdmin }, 'Member access updated.')}>
                        {person.isAdmin ? 'Remove admin access' : 'Grant admin access'}
                      </ConfirmAction>
                      <ConfirmAction title="Deactivate member" action={action}
                        description={`${person.displayName} will lose access to Virtue Crew and their active sessions will end.`}
                        onConfirm={() => update(person.id, { active: false }, 'Member deactivated.')}>
                        Deactivate member
                      </ConfirmAction>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <Feedback action={action} />
    </div>
  );
}
