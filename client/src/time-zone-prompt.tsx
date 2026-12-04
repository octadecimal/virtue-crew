import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { requireJson, useAction } from './api';
import type { AppContext, Member } from './app-types';
import { canonicalTimeZone, deviceTimeZone } from './time.ts';
import { automaticDialogBlockers, Button } from './ui';

type ZonePair = { saved: string; detected: string };
type TimeZoneMember = Pick<Member, 'id' | 'username' | 'homeTimeZone'>;
const remembered = new Map<string, string>();
const choiceKey = ({ id, username }: TimeZoneMember) => `virtue-crew:time-zone:${id}:${username}`;
const zonePair = (saved: string, detected: string): ZonePair => ({ saved: canonicalTimeZone(saved), detected: canonicalTimeZone(detected) });
const choice = ({ saved, detected }: ZonePair) => `${saved}|${detected}`;

function wasHandled(member: TimeZoneMember, pair: ZonePair) {
  const key = choiceKey(member);
  const value = choice(pair);
  if (remembered.has(key)) return remembered.get(key) === value;
  try {
    return localStorage.getItem(key) === value;
  } catch {
    return false;
  }
}

export function rememberTimeZoneChoice(member: TimeZoneMember, pair = zonePair(member.homeTimeZone, deviceTimeZone())) {
  const key = choiceKey(member);
  const value = choice(pair);
  try {
    localStorage.setItem(key, value);
    remembered.delete(key);
  } catch {
    remembered.set(key, value);
  }
}

type TimeZonePromptProps = Pick<AppContext, 'api' | 'member' | 'setMember' | 'crew' | 'showSaveSuccess'> & { paused: boolean };

export function TimeZonePrompt({ api, member, setMember, crew, showSaveSuccess, paused }: TimeZonePromptProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [offered, setOffered] = useState<ZonePair | null>(null);
  const action = useAction();

  useEffect(() => {
    if (paused || offered) return;
    const controller = new AbortController();
    const { signal } = controller;
    let candidate: ZonePair | null = null;
    const show = () => {
      if (signal.aborted || !candidate || document.visibilityState !== 'visible'
        || document.querySelector(automaticDialogBlockers)) return;
      const pair = candidate;
      observer.disconnect();
      flushSync(() => setOffered(pair));
      dialog.current?.showModal();
    };
    const observer = new MutationObserver(show);
    const check = () => {
      observer.disconnect();
      if (signal.aborted || document.visibilityState !== 'visible') return;
      const pair = zonePair(member.homeTimeZone, deviceTimeZone());
      candidate = pair.saved === pair.detected || wasHandled(member, pair) ? null : pair;
      if (!candidate) return;
      observer.observe(document.body, {
        subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-state', 'data-release-editing'],
      });
      show();
    };
    window.addEventListener('focus', check, { signal });
    window.addEventListener('pageshow', check, { signal });
    document.addEventListener('visibilitychange', check, { signal });
    queueMicrotask(check);
    return () => {
      controller.abort();
      observer.disconnect();
    };
  }, [member, offered, paused]);

  if (!offered || paused) return null;

  function dismiss() {
    dialog.current?.close();
    setOffered(null);
    action.clear();
  }

  function keep() {
    if (!offered || action.pending) return;
    rememberTimeZoneChoice(member, offered);
    dismiss();
  }

  function update() {
    if (!offered) return;
    void action.run(async () => {
      const updated = requireJson(await api<Member>('/me', { method: 'PATCH', body: { homeTimeZone: offered.detected } }));
      rememberTimeZoneChoice(updated);
      setMember(updated);
      crew.refresh();
      dismiss();
      showSaveSuccess('Time zone updated.');
    });
  }

  return <dialog className="dialog" ref={dialog} aria-labelledby="time-zone-prompt-title" aria-describedby="time-zone-prompt-copy"
    onCancel={event => { event.preventDefault(); keep(); }}>
    <h2 id="time-zone-prompt-title" className="text-lg font-semibold">Update your time zone?</h2>
    <p id="time-zone-prompt-copy" className="mt-2">
      Your saved time zone is <strong>{offered.saved}</strong>. This device uses <strong>{offered.detected}</strong>.
      Weekly hours keep the same clock times in the new zone. Existing one-time windows and meetups keep their scheduled times.
    </p>
    {action.error && <p role="alert" className="mt-3 text-error">{action.error}</p>}
    <div className="dialog-actions">
      <Button variant="quiet" disabled={action.pending} onClick={keep}>Keep my time zone</Button>
      <Button disabled={action.pending} pending={action.pending} onClick={update}>Update time zone</Button>
    </div>
  </dialog>;
}
