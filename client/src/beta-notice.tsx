import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Button } from './ui';

type BetaNoticeProps = {
  member: { id: number; username: string };
  onClose: () => void;
};

export function BetaNotice({ member, onClose }: BetaNoticeProps) {
  const storageKey = `virtue-crew:beta-notice:${member.id}:${member.username}`;
  const dialog = useRef<HTMLDialogElement>(null);
  const [optedOut] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === '1';
    } catch {
      return false;
    }
  });

  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);

  if (optedOut) return null;

  function rememberChoice(event: FormEvent<HTMLFormElement>) {
    if (!new FormData(event.currentTarget).has('skip')) return;
    try {
      localStorage.setItem(storageKey, '1');
    } catch {
      // The notice can still be dismissed for this visit.
    }
  }

  return (
    <dialog className="dialog" ref={dialog} aria-labelledby="beta-notice-title" aria-describedby="beta-notice-copy" onClose={onClose}>
      <h2 id="beta-notice-title" className="text-lg font-semibold">Virtue Crew is in beta</h2>
      <div id="beta-notice-copy" className="mt-2 space-y-3">
        <p>The app is ready to use but still in active development.</p>
        <p>If you run into an issue, spot a bug, or have general feedback or ideas for new features, please don’t hesitate to send{' '}
          <Link to="/crew/feedback" className="text-link font-bold text-primary" onClick={() => dialog.current?.close()}>Dylan</Link>{' '}
          a private message.</p>
      </div>
      <form method="dialog" className="mt-5 flex items-center justify-between gap-3" onSubmit={rememberChoice}>
        <label className="flex items-center gap-2 text-sm font-bold">
          <input type="checkbox" name="skip" />Don’t show again
        </label>
        <Button type="submit">OK</Button>
      </form>
    </dialog>
  );
}
