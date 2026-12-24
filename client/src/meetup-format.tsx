import { Check } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useOutletContext } from 'react-router-dom';
import { virtualMeetupWindow, type MeetupType } from '../../server/src/meetup-limits.ts';
import { AddToCalendar } from './add-to-calendar';
import { requireJson, useAction, type ApiRequest } from './api';
import type { AppContext } from './app-types';
import type { CalendarEvent } from './calendar';
import { meetupStatusChip, type MeetupStatusSource } from './meetup-status.ts';
import { openExternal } from './native';
import { Button, Feedback } from './ui';

export const meetupTypeLabels: Record<MeetupType, string> = { inPerson: 'In Person', virtual: 'Virtual' };

export function MeetupStatusChip({ meetup, now, viewerId }: { meetup: MeetupStatusSource; now: number; viewerId: number }) {
  const { label, tone } = meetupStatusChip(meetup, now, viewerId);
  return <span className={`meetup-chip ${tone}`}>
    {label === 'Going' && <Check size={12} strokeWidth={2.6} aria-hidden="true" />}{label}
  </span>;
}

const monthName = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short' });

/** `day` is a calendar date, such as 2026-01-02. */
export function MeetupDateBlock({ day }: { day: string }) {
  return <time className="meetup-date" dateTime={day}>
    <span className="meetup-date-month">{monthName.format(new Date(`${day}T00:00:00Z`))}</span>{' '}
    <span className="meetup-date-day">{Number(day.slice(8))}</span>
  </time>;
}

export function MeetupTools({ calendar, calendarNote, shareActions, shareFeedback }: {
  calendar?: CalendarEvent; calendarNote?: ReactNode; shareActions: ReactNode; shareFeedback?: ReactNode;
}) {
  const calendarLabel = useId();
  const shareLabel = useId();
  return <footer className="meetup-tools">
    {calendar && <div role="group" aria-labelledby={calendarLabel} className="min-w-0">
      <p id={calendarLabel} className="meetup-tools-label">Calendar</p>
      <div className="meetup-tool-actions"><AddToCalendar {...calendar} /></div>
      {calendarNote}
    </div>}
    <div role="group" aria-labelledby={shareLabel} className="min-w-0">
      <p id={shareLabel} className="meetup-tools-label">Share</p>
      <div className="meetup-tool-actions">{shareActions}</div>
      {shareFeedback}
    </div>
  </footer>;
}

export function MeetupTypeSelector({ value, onChange, disabled, label = 'Meetup Type' }: {
  value: MeetupType; onChange: (type: MeetupType) => void; disabled?: boolean; label?: string;
}) {
  return <fieldset disabled={disabled} className="min-w-0">
    <legend className="mb-1.5 text-xs font-semibold">{label}</legend>
    <div className="grid w-full grid-cols-2 rounded-lg border border-input bg-card p-0.5">
      {(['inPerson', 'virtual'] as const).map(type => <label key={type} className="min-w-0">
        <input className="peer sr-only" type="radio" name="meetupType" value={type}
          checked={value === type} onChange={() => onChange(type)} />
        <span className="button w-full cursor-pointer text-muted peer-[:not(:checked)]:hover:text-foreground peer-checked:bg-primary
          peer-checked:text-primary-foreground peer-focus-visible:outline peer-focus-visible:outline-2
          peer-focus-visible:outline-ring peer-disabled:cursor-not-allowed peer-disabled:opacity-60">
          {meetupTypeLabels[type]}
        </span>
      </label>)}
    </div>
  </fieldset>;
}

export function JoinVideoCall({ api, path, start, durationMinutes, disabled, hint, compact, label, onlyWhenOpen }: {
  api: ApiRequest; path: string; start: number; durationMinutes: number; disabled?: boolean; hint?: string; compact?: boolean;
  // Names the button where several calls can be listed together. Start it with the visible text.
  label?: string;
  // Leave the button out until the call can be joined, and say when that is.
  onlyWhenOpen?: boolean;
}) {
  const { member } = useOutletContext<AppContext>();
  const action = useAction();
  const hintId = useId();
  const [now, setNow] = useState(Date.now);
  const { opensAt, closesAt } = virtualMeetupWindow(start, durationMinutes);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function update() {
      const time = Date.now();
      setNow(time);
      if (time >= closesAt) return;
      const next = time < opensAt ? opensAt : closesAt;
      timer = setTimeout(update, Math.min(next - time, 2_147_483_647));
    }
    update();
    return () => clearTimeout(timer);
  }, [opensAt, closesAt]);

  const canJoin = now >= opensAt && now < closesAt;
  if (compact && !canJoin) return null;
  return <div className="mt-4">
    {(!onlyWhenOpen || canJoin) && <Button className={compact ? 'z-10 w-full whitespace-nowrap' : 'w-full'} disabled={disabled || action.pending || !canJoin}
      pending={action.pending} aria-label={label} aria-describedby={compact ? undefined : hintId} onClick={() => action.run(async () => {
        const { url } = requireJson(await api<{ url: string }>(`${path}/join`, {
          method: 'POST', headers: { 'X-Chat-Member-Id': String(member.id) },
        }));
        await openExternal(url);
      })}>{compact ? 'Join call' : 'Join video call'}</Button>}
    {!compact && <p id={hintId} className="hint mt-2">
      {now >= closesAt ? 'The video call has ended.' : (hint ?? 'The call opens 15 minutes before the meetup and closes one hour after it ends.')}
    </p>}
    <Feedback action={action} className={compact ? 'empty:m-0 empty:min-h-0' : ''} />
  </div>;
}
