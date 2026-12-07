import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { useState, type ReactElement } from 'react';
import { request, useAction } from './api';
import type { Member } from './app-types';
import { useDialogViewport } from './dialog-viewport';
import { GoogleButton, googleHeaders, googleUnavailable, useGoogleConfig } from './google-auth';
import { clearDeviceNotifications } from './notifications';
import { Button, Feedback, Field, RequestError } from './ui';

export function DeleteAccount({ action, trigger, member }: { action: ReturnType<typeof useAction>; trigger: ReactElement; member: Member }) {
  const viewportRef = useDialogViewport();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [credential, setCredential] = useState('');
  const googleOnly = member.googleLinked && !member.hasPassword;
  const config = useGoogleConfig(googleOnly && deleteOpen);
  return <AlertDialog.Root open={deleteOpen} onOpenChange={(open) => {
    if (action.pending) return;
    setDeleteOpen(open);
    if (!open) { setCurrentPassword(''); setCredential(''); action.clear(); }
  }}>
    <AlertDialog.Trigger asChild>{trigger}</AlertDialog.Trigger>
    <AlertDialog.Portal>
      <AlertDialog.Overlay className="dialog-overlay" />
      <AlertDialog.Content ref={viewportRef} className="dialog form-dialog" onEscapeKeyDown={(event) => { if (action.pending) event.preventDefault(); }}>
        <AlertDialog.Title asChild><h2>Delete my account?</h2></AlertDialog.Title>
        <AlertDialog.Description className="subtitle">This cannot be undone. Your profile, availability, RSVPs, access links, sessions, notifications, Crew Chat messages, announcements, and meetup photo uploads will be deleted. Meetups you organized will be deleted, including everyone’s RSVPs and photos. Your entire direct conversations, including the other person's messages, will be deleted for both people. Recent activity log entries and report evidence can remain for up to 90 days, and earlier backups may retain copies.</AlertDialog.Description>
        <form onSubmit={(event) => {
          event.preventDefault();
          if (googleOnly && !credential) return;
          void action.run(async () => {
            try {
              await request('/me', { method: 'DELETE', headers: googleOnly ? googleHeaders : undefined,
                body: { memberId: member.id, ...(googleOnly ? { credential } : { currentPassword }) } });
            } finally {
              setCredential('');
            }
            await clearDeviceNotifications().catch(() => {});
            window.location.replace('/login');
          });
        }}>
          <div className="mt-4">
            {googleOnly
              ? credential ? <p role="status">Google account selected. Choose Delete my account to confirm.</p>
                : config.error ? <RequestError onRetry={config.refresh}>{config.error}</RequestError>
                  : config.data?.clientId ? <>
                    <p className="mb-2 text-sm text-muted">Choose the Google account connected to Virtue Crew.</p>
                    <GoogleButton clientId={config.data.clientId} intent={{ action: 'delete', memberId: member.id }}
                      disabled={action.pending} onCredential={setCredential} />
                  </> : config.data && <p className="text-sm text-muted">{googleUnavailable} Ask a crew admin for a password reset link.</p>
              : <Field label="Your current password" type="password" autoComplete="current-password" required maxLength={128}
                disabled={action.pending} value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />}
          </div>
          <Feedback action={action} />
          <div className="dialog-actions">
            <AlertDialog.Cancel asChild><Button variant="quiet" disabled={action.pending}>Cancel</Button></AlertDialog.Cancel>
            <Button type="submit" variant="danger" disabled={action.pending || (googleOnly && !credential)} pending={action.pending}>Delete my account</Button>
          </div>
        </form>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>;
}
