import { CalendarDays, ChevronRight, Share2 } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useOutletContext } from 'react-router-dom';
import { virtualMeetupWindow, type MeetupType } from '../../server/src/meetup-limits.ts';
import { requireJson, useAction, type ApiRequest } from './api';
import type { AppContext } from './app-types';
import { openExternal } from './native';
import { Button, Feedback } from './ui';

export const meetupTypeLabels: Record<MeetupType, string> = { inPerson: 'In Person', virtual: 'Virtual' };

export function MeetupTools({ calendar, shareActions }: { calendar?: ReactNode; shareActions: ReactNode }) {
  return <footer className="meetup-tools">
    {calendar && <details className="group min-w-0">
      <summary>
        <CalendarDays size={14} aria-hidden="true" className="shrink-0" />
        Add to calendar
        <ChevronRight size={14} aria-hidden="true" className="ml-auto shrink-0 group-open:rotate-90" />
      </summary>
      {calendar}
    </details>}
    <details className="group min-w-0">
      <summary>
        <Share2 size={14} aria-hidden="true" className="shrink-0" />
        Share
        <ChevronRight size={14} aria-hidden="true" className="ml-auto shrink-0 group-open:rotate-90" />
      </summary>
      {shareActions}
    </details>
  </footer>;
}

export function MeetupTypeSelector({ value, onChange, disabled }: {
  value: MeetupType; onChange: (type: MeetupType) => void; disabled?: boolean;
}) {
  return <fieldset disabled={disabled} className="min-w-0">
    <legend className="mb-1.5 text-xs font-semibold">Meetup Type</legend>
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

export function JoinVideoCall({ api, path, start, durationMinutes, disabled, hint }: {
  api: ApiRequest; path: string; start: number; durationMinutes: number; disabled?: boolean; hint?: string;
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

  return <div className="mt-4">
    <Button className="w-full" disabled={disabled || action.pending || now < opensAt || now >= closesAt}
      pending={action.pending} aria-describedby={hintId} onClick={() => action.run(async () => {
        const { url } = requireJson(await api<{ url: string }>(`${path}/join`, {
          method: 'POST', headers: { 'X-Chat-Member-Id': String(member.id) },
        }));
        await openExternal(url);
      })}>Join video call</Button>
    <p id={hintId} className="hint mt-2">
      {now >= closesAt ? 'The video call has ended.' : (hint ?? 'The call opens 15 minutes before the meetup and closes one hour after it ends.')}
    </p>
    <Feedback action={action} />
  </div>;
}
