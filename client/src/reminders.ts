import { useEffect, useRef, useState } from 'react';
import type { Member } from './app-types';

const day = 24 * 60 * 60 * 1000;

export function useRandomReminder<Reminder extends string>(eligible: readonly Reminder[]) {
  const selected = useRef<Reminder | undefined>(undefined);
  if (!selected.current || !eligible.includes(selected.current)) {
    selected.current = eligible[Math.floor(Math.random() * eligible.length)];
  }
  return selected.current;
}

export function useReminderDismissal(reminder: string, member: Pick<Member, 'id' | 'username'>, days: number): [boolean, () => void] {
  const key = `virtue-crew:reminder:${reminder}:${member.id}:${member.username}`;
  const [until, setUntil] = useState(() => {
    try {
      return Number(localStorage.getItem(key));
    } catch {
      return 0;
    }
  });
  const dismissed = until > Date.now();

  useEffect(() => {
    if (!dismissed) return;
    const timeout = setTimeout(() => setUntil(0), Math.max(0, until - Date.now()));
    return () => clearTimeout(timeout);
  }, [dismissed, until]);

  useEffect(() => {
    function syncDismissal(event: StorageEvent) {
      if (event.key === key || event.key === null) setUntil(Number(event.newValue));
    }
    window.addEventListener('storage', syncDismissal);
    return () => window.removeEventListener('storage', syncDismissal);
  }, [key]);

  function dismiss() {
    const expiry = Date.now() + days * day;
    setUntil(expiry);
    try {
      localStorage.setItem(key, String(expiry));
    } catch {
      // Keep the reminder dismissed for this visit when storage is blocked.
    }
  }

  return [dismissed, dismiss];
}
