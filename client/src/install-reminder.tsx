import { useEffect, useState } from 'react';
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
  return <section className="contextual-reminder" aria-label="Install Virtue Crew">
    <div>
      <h2>Keep Virtue Crew Handy</h2>
      <p className="mt-1 text-muted">Add an app icon for quick access to your crew.</p>
      {platform === 'ios' ? <ol className="mt-1 text-muted list-decimal pl-5">
          <li>In Safari, tap Share (the square with an up arrow; look under … if needed), then Add to Home Screen.</li>
          <li>Leave Open as Web App on if offered, then tap Add.</li>
          <li>Open the new Home Screen icon, then choose Notification settings and allow notifications.</li>
        </ol>
        : platform === 'android' ? <p className="mt-1 text-muted">In Chrome, tap … &gt; Install and create shortcut &gt; Install (older versions: Add to Home Screen). Open the new icon, then choose your notification settings. Installation is optional; turn on notifications separately.</p>
        : safari && /Mac/i.test(navigator.platform) ? <p className="mt-1 text-muted">In Safari on macOS Sonoma or later, choose File &gt; Add to Dock, then open the new icon and choose your notification settings.</p>
        : <p className="mt-1 text-muted">In Chrome, choose … &gt; Cast, save, and share &gt; Install page as app, or use the Install icon in the address bar. Open the new icon, then choose your notification settings. If using another browser, open this page in Chrome for these steps.</p>}
      <Link to="/profile#notifications" className="text-link">Notification settings</Link>
    </div>
    <Button variant="quiet icon" aria-label="Dismiss installation tip" onClick={onDismiss}><X size={17} aria-hidden="true" /></Button>
  </section>;
}
