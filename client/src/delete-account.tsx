import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { useState, type ReactElement } from 'react';
import { request, useAction } from './api';
import { useDialogViewport } from './dialog-viewport';
import { clearDeviceNotifications } from './notifications';
import { Button, Feedback, Field } from './ui';

export function DeleteAccount({ action, trigger, memberId }: { action: ReturnType<typeof useAction>; trigger: ReactElement; memberId: number }) {
  const viewportRef = useDialogViewport();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  return <AlertDialog.Root open={deleteOpen} onOpenChange={(open) => {
    if (action.pending) return;
    setDeleteOpen(open);
    if (!open) { setCurrentPassword(''); action.clear(); }
  }}>
    <AlertDialog.Trigger asChild>{trigger}</AlertDialog.Trigger>
    <AlertDialog.Portal>
      <AlertDialog.Overlay className="dialog-overlay" />
      <AlertDialog.Content ref={viewportRef} className="dialog form-dialog" onEscapeKeyDown={(event) => { if (action.pending) event.preventDefault(); }}>
        <AlertDialog.Title asChild><h2>Delete my account?</h2></AlertDialog.Title>
        <AlertDialog.Description className="subtitle">This cannot be undone. Your profile, availability, RSVPs, access links, sessions, notifications, Crew Chat messages, announcements, and meetup photo uploads will be deleted. Meetups you organized will be deleted, including everyone’s RSVPs and photos. Your entire direct conversations, including the other person's messages, will be deleted for both people. Recent activity log entries and report evidence can remain for up to 90 days, and earlier backups may retain copies.</AlertDialog.Description>
        <form onSubmit={(event) => {
          event.preventDefault();
          void action.run(async () => {
            await request('/me', { method: 'DELETE', body: { currentPassword, memberId } });
            await clearDeviceNotifications().catch(() => {});
            window.location.replace('/login');
          });
        }}>
          <div className="mt-4"><Field label="Your current password" type="password" autoComplete="current-password" required maxLength={128} disabled={action.pending} value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} /></div>
          <Feedback action={action} />
          <div className="dialog-actions">
            <AlertDialog.Cancel asChild><Button variant="quiet" disabled={action.pending}>Cancel</Button></AlertDialog.Cancel>
            <Button type="submit" variant="danger" disabled={action.pending} pending={action.pending}>Delete my account</Button>
          </div>
        </form>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>;
}
