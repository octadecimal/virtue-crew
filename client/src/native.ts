import { Capacitor, registerPlugin } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { appUrls, debugBackend } from './native-urls.ts';

export const isAndroid = Capacitor.getPlatform() === 'android';
export const urls = appUrls(window.location.origin, isAndroid,
  import.meta.env.MODE === 'android-debug' ? debugBackend : undefined);
export const nativeResume = 'virtue-crew:android-resume';
export const NativeSession = registerPlugin<{ flush(): Promise<void> }>('NativeSession');
export const NativeGoogle = registerPlugin<{
  getCredential(options: { clientId: string; nonce: string }): Promise<{ credential: string }>;
  clearState(): Promise<void>;
}>('NativeGoogle');

export async function openExternal(url: string) {
  if (isAndroid) {
    if (!['http:', 'https:'].includes(new URL(url).protocol)) throw new Error('This link must use HTTP or HTTPS.');
    await Browser.open({ url });
  } else {
    window.location.assign(url);
  }
}

export function openExternalAnchor(event: MouseEvent) {
  if (event.defaultPrevented || !(event.target instanceof Element)) return;
  const link = event.target.closest('a[href]');
  if (!(link instanceof HTMLAnchorElement) || link.hasAttribute('download') ||
    !['http:', 'https:'].includes(link.protocol) || link.origin === window.location.origin) return;
  event.preventDefault();
  void openExternal(link.href).catch(() => {
    // Capacitor hands cross-origin navigation to Android's default handler.
    window.location.assign(link.href);
  });
}
