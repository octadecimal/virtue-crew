import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { requireJson, type ApiRequest } from './api';
import { isAndroid } from './native';
import { notificationPlatform } from './notifications';
import { Button } from './ui';

function installed() {
  return navigator.standalone === true || ['standalone', 'fullscreen', 'minimal-ui'].some(mode => matchMedia(`(display-mode: ${mode})`).matches);
}

export function useInstallReminder(api: ApiRequest, memberId: number) {
  const [result, setResult] = useState<{ memberId: number; eligible: boolean } | null>(null);
  useEffect(() => {
    if (isAndroid) return;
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
  return isAndroid ? false : result?.memberId === memberId ? result.eligible : null;
}

export function InstallReminder({ onDismiss }: { onDismiss: () => void }) {
  const platform = notificationPlatform();
  const safari = /Safari/i.test(navigator.userAgent) && !/Chrome|Chromium|CriOS|Edg/i.test(navigator.userAgent);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  return <>
    <section className="contextual-reminder" aria-label="Install Virtue Crew">
      <button type="button" className="text-link cursor-pointer text-left" onClick={() => dialog.current?.showModal()}>
        You can install <strong>Virtue Crew</strong> on your device.
      </button>
      <Button variant="quiet icon" aria-label="Dismiss installation tip" onClick={onDismiss}><X size={17} aria-hidden="true" /></Button>
    </section>
    <dialog className="dialog" ref={dialog} aria-labelledby={heading}>
      <h2 id={heading} className="text-lg font-semibold">Install Virtue Crew</h2>
      {platform === 'ios' ? <ol className="mt-4 list-decimal space-y-3 pl-5 text-muted marker:font-semibold marker:text-primary">
        <li>Open this page in <strong className="font-semibold text-primary">Safari</strong> and tap <strong className="font-semibold text-primary">Share</strong> (the square with an up arrow; look under the <strong className="font-semibold text-primary">More (…) menu</strong> if needed).</li>
        <li>Tap <strong className="font-semibold text-primary">Add to Home Screen</strong>. Leave <strong className="font-semibold text-primary">Open as Web App</strong> on if offered, then tap <strong className="font-semibold text-primary">Add</strong>.</li>
        <li>Open Virtue Crew from the new Home Screen icon.</li>
      </ol> : platform === 'android' ? <ol className="mt-4 list-decimal space-y-3 pl-5 text-muted marker:font-semibold marker:text-primary">
        <li>Open this page in <strong className="font-semibold text-primary">Chrome</strong> and tap the <strong className="font-semibold text-primary">three-dot menu (⋮)</strong>.</li>
        <li>Tap <strong className="font-semibold text-primary">Install and create shortcut</strong>, then <strong className="font-semibold text-primary">Install</strong> (on older versions, tap <strong className="font-semibold text-primary">Add to Home Screen</strong>).</li>
        <li>Open Virtue Crew from the new icon.</li>
      </ol> : safari && /Mac/i.test(navigator.platform) ? <ol className="mt-4 list-decimal space-y-3 pl-5 text-muted marker:font-semibold marker:text-primary">
        <li>In <strong className="font-semibold text-primary">Safari</strong> on macOS Sonoma or later, choose <strong className="font-semibold text-primary">File</strong> &gt; <strong className="font-semibold text-primary">Add to Dock</strong>.</li>
        <li>Open Virtue Crew from the new Dock icon.</li>
      </ol> : <ol className="mt-4 list-decimal space-y-3 pl-5 text-muted marker:font-semibold marker:text-primary">
        <li>Open this page in <strong className="font-semibold text-primary">Chrome</strong>.</li>
        <li>Choose the <strong className="font-semibold text-primary">three-dot menu (⋮)</strong> &gt; <strong className="font-semibold text-primary">Cast, save, and share</strong> &gt; <strong className="font-semibold text-primary">Install page as app</strong>, or use the <strong className="font-semibold text-primary">Install</strong> icon in the address bar.</li>
        <li>Open Virtue Crew from the new app icon.</li>
      </ol>}
      <p className="mt-4 text-sm text-muted">Turn on notifications separately in <Link to="/profile#notifications" className="text-link font-medium text-primary" onClick={() => dialog.current?.close()}>Notification settings</Link>.</p>
      <form method="dialog" className="dialog-actions"><Button type="submit" variant="quiet">Close</Button></form>
    </dialog>
  </>;
}
