import { useEffect, useRef, useState } from 'react';
import { request, requireJson, useResource, requestError } from './api';
import { isAndroid, NativeGoogle } from './native';
import { Spinner } from './ui';
import googleLogo from './google-logo.png';

export const googleHeaders = { 'X-Virtue-Google': '1' };
export const googleUnavailable = 'Google sign-in is currently unavailable.';

type Intent =
  | { action: 'login' }
  | { action: 'register'; token: string }
  | { action: 'link' | 'delete'; memberId: number };

interface GoogleIdentity {
  initialize(options: { client_id: string; nonce: string; callback: (response: {
    credential: string; state?: string;
  }) => void }): void;
  renderButton(element: HTMLElement, options: {
    theme: 'outline_dark'; size: 'large'; text: 'continue_with'; width: number; state: string;
  }): void;
}

let googleScript: Promise<GoogleIdentity> | undefined;

function loadGoogle() {
  googleScript ??= new Promise<GoogleIdentity>((resolve, reject) => {
    // GIS needs the page origin. Keep invitation and reset paths out of referrers.
    document.querySelector('meta[name="referrer"]')?.setAttribute('content', 'strict-origin');
    const script = document.createElement('script');
    const failed = () => {
      window.clearTimeout(timeout);
      script.remove();
      googleScript = undefined;
      reject(new Error('Could not load Google sign-in.'));
    };
    const timeout = window.setTimeout(failed, 15000);
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.referrerPolicy = 'origin';
    script.onerror = failed;
    script.onload = () => {
      const identity = (window as Window & { google?: { accounts?: { id?: GoogleIdentity } } }).google?.accounts?.id;
      if (!identity) { failed(); return; }
      window.clearTimeout(timeout);
      resolve(identity);
    };
    document.head.appendChild(script);
  });
  return googleScript;
}

export function useGoogleConfig(enabled: boolean) {
  return useResource<{ clientId: string | null }>(enabled ? '/auth/google/config' : null);
}

async function challenge(intent: Intent, signal?: AbortSignal) {
  return requireJson(await request<{ nonce: string }>('/auth/google/challenge', {
    method: 'POST', body: intent, headers: googleHeaders, signal,
  }));
}

const googleStyle = 'inline-flex h-10 w-full max-w-[400px] items-center justify-center gap-2.5 rounded border border-[#8e918f] bg-[#131314] px-3 text-sm font-medium text-white disabled:opacity-60';

export function GoogleButton({ clientId, intent, enabled = true, disabled = false, onCredential }: {
  clientId: string;
  intent: Intent;
  enabled?: boolean;
  disabled?: boolean;
  onCredential: (credential: string) => void | Promise<void>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const action = intent.action;
  const token = intent.action === 'register' ? intent.token : undefined;
  const memberId = 'memberId' in intent ? intent.memberId : undefined;
  const callback = useRef(onCredential);
  const blocked = useRef(false);
  const active = useRef(false);
  const pending = useRef(false);
  const [working, setWorking] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  callback.current = onCredential;
  blocked.current = !enabled || disabled;

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    if (host.current) host.current.inert = !enabled || disabled || working;
  }, [enabled, disabled, working, ready]);

  async function run(getCredential: () => Promise<string>) {
    if (blocked.current || pending.current) return;
    pending.current = true;
    setWorking(true);
    setError('');
    try {
      const credential = await getCredential();
      if (active.current && !blocked.current) await callback.current(credential);
    } catch (failure) {
      if (active.current && !(failure instanceof Error && 'code' in failure && failure.code === 'CANCELED')) {
        setError(requestError(failure).message);
      }
    } finally {
      pending.current = false;
      if (active.current) {
        setWorking(false);
        if (!isAndroid) setAttempt(value => value + 1);
      }
    }
  }

  useEffect(() => {
    if (isAndroid || !enabled) return;
    const controller = new AbortController();
    const element = host.current!;
    setReady(false);
    const payload = { action, token, memberId } as Intent;
    void loadGoogle().then(async (google) => {
      if (controller.signal.aborted) return;
      const { nonce } = await challenge(payload, controller.signal);
      if (controller.signal.aborted) return;
      google.initialize({ client_id: clientId, nonce, callback: response => {
        if (!controller.signal.aborted && response.state === nonce) void run(async () => response.credential);
      } });
      google.renderButton(element, {
        theme: 'outline_dark', size: 'large', text: 'continue_with', width: Math.min(element.clientWidth, 400), state: nonce,
      });
      setReady(true);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(requestError(failure).message);
    });
    return () => {
      controller.abort();
      element.replaceChildren();
    };
  }, [action, token, memberId, clientId, enabled, attempt]);

  const label = <><img src={googleLogo} alt="" className="size-[18px]" />Continue with Google</>;
  return <div>
    <div className="mx-auto grid min-h-10 w-full max-w-[448px] grid-cols-[16px_minmax(0,400px)_16px] items-center gap-2" aria-busy={working || undefined}>
      {isAndroid
        ? <button type="button" className={`col-start-2 ${googleStyle}`} disabled={!enabled || disabled || working}
          onClick={() => void run(async () => {
            const { nonce } = await challenge(intent);
            return (await NativeGoogle.getCredential({ clientId, nonce })).credential;
          })}>{label}</button>
        : <div className="relative col-start-2 min-h-10">
          <div ref={host} className="w-full" style={{ colorScheme: 'light' }} />
          {(!ready || !enabled) && <button type="button" className={googleStyle} disabled>{label}</button>}
        </div>}
      {(working || (!isAndroid && enabled && !ready && !error)) && <Spinner className="col-start-3" />}
    </div>
    {error && <p className="mt-2 text-sm text-error" role="alert">
      {error}{!isAndroid && !ready && <> <button type="button" className="text-link" onClick={() => {
        setError('');
        setAttempt(value => value + 1);
      }}>Retry Google sign-in</button></>}
    </p>}
  </div>;
}
