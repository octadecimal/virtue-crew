import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { requireJson, type ApiRequest } from './api';
import { notificationPlatform } from './notifications';
import { Button } from './ui';

function installed() {
  return navigator.standalone === true || ['standalone', 'fullscreen', 'minimal-ui'].some(mode => matchMedia(`(display-mode: ${mode})`).matches);
}

export function useInstallReminder(api: ApiRequest, memberId: number) {
  const [result, setResult] = useState<{ memberId: number; eligible: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    let revision = 0;
    let appInstalled = false;
    const refresh = async () => {
      const current = ++revision;
      const timeout = window.setTimeout(() => {
        if (active && current === revision) setResult({ memberId, eligible: false });
      }, 5000);
      try {
        let off = false;
        if (appInstalled || installed()) off = false;
        else if (!window.isSecureContext || !navigator.serviceWorker || !window.PushManager || !window.Notification || Notification.permission !== 'granted') off = true;
        else {
          const registration = await navigator.serviceWorker.getRegistration('/notification-worker.js');
          const subscription = await registration?.pushManager.getSubscription();
          if (!subscription) off = true;
          else {
            const status = requireJson(await api<{ categories: string[]; occupied?: boolean }>('/notifications/status', {
              method: 'POST', body: { endpoint: subscription.endpoint },
            }));
            if (!Array.isArray(status.categories)) throw new Error('Invalid notification status');
            off = Boolean(status.occupied || status.categories.length === 0);
          }
        }
        if (active && current === revision) setResult({ memberId, eligible: off });
      } catch {
        if (active && current === revision) setResult({ memberId, eligible: false });
      } finally {
        window.clearTimeout(timeout);
      }
    };
    const onInstalled = () => { appInstalled = true; void refresh(); };
    void refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [api, memberId]);
  return result?.memberId === memberId ? result.eligible : null;
}

export function InstallReminder({ onDismiss }: { onDismiss: () => void }) {
  const platform = notificationPlatform();
  const safari = /Safari/i.test(navigator.userAgent) && !/Chrome|Chromium|CriOS|Edg/i.test(navigator.userAgent);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  return <>
    <section className="contextual-reminder" aria-label="Install Virtue Crew">
      <div>
        <p>Tip: Install Virtue Crew on your device for quick access.</p>
        <Button variant="quiet" className="mt-3" onClick={() => dialog.current?.showModal()}>Show me how</Button>
      </div>
      <Button variant="quiet icon" aria-label="Dismiss installation tip" onClick={onDismiss}><X size={17} aria-hidden="true" /></Button>
    </section>
    <dialog className="dialog" ref={dialog} aria-labelledby={heading}>
      <h2 id={heading} className="text-lg font-semibold">Install Virtue Crew</h2>
      {platform === 'ios' ? <ol className="mt-4 list-decimal space-y-3 pl-5">
        <li>Open this page in Safari and tap Share (the square with an up arrow; look under … if needed).</li>
        <li>Tap Add to Home Screen. Leave Open as Web App on if offered, then tap Add.</li>
        <li>Open Virtue Crew from the new Home Screen icon.</li>
      </ol> : platform === 'android' ? <ol className="mt-4 list-decimal space-y-3 pl-5">
        <li>Open this page in Chrome and tap ….</li>
        <li>Tap Install and create shortcut, then Install (on older versions, tap Add to Home Screen).</li>
        <li>Open Virtue Crew from the new icon.</li>
      </ol> : safari && /Mac/i.test(navigator.platform) ? <ol className="mt-4 list-decimal space-y-3 pl-5">
        <li>In Safari on macOS Sonoma or later, choose File &gt; Add to Dock.</li>
        <li>Open Virtue Crew from the new Dock icon.</li>
      </ol> : <ol className="mt-4 list-decimal space-y-3 pl-5">
        <li>Open this page in Chrome.</li>
        <li>Choose … &gt; Cast, save, and share &gt; Install page as app, or use the Install icon in the address bar.</li>
        <li>Open Virtue Crew from the new app icon.</li>
      </ol>}
      <p className="mt-4">Turn on notifications separately in <Link to="/profile#notifications" className="text-link" onClick={() => dialog.current?.close()}>Notification settings</Link>.</p>
      <form method="dialog" className="dialog-actions"><Button type="submit" variant="quiet">Close</Button></form>
    </dialog>
  </>;
}
