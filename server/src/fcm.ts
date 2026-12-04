import { setTimeout as delay } from 'node:timers/promises';
import { GoogleAuth } from 'google-auth-library';

export const pushRequestTimeout = 8_000;

export interface PushResult {
  status: number;
  retryAfter: string | null;
  unregistered?: boolean;
}

export function configuredFcm() {
  const project = process.env.FCM_PROJECT_ID;
  if (!project) return undefined;
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)) throw new Error('FCM_PROJECT_ID must be a Firebase project ID.');
  return new FcmTransport(project);
}

class FcmTransport {
  private readonly auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/firebase.messaging'] });

  constructor(private readonly project: string) {}

  async accessToken() {
    const deadline = new AbortController();
    return Promise.race([
      this.auth.getAccessToken(),
      delay(pushRequestTimeout, null, { ref: false, signal: deadline.signal }),
    ]).catch(() => null).finally(() => deadline.abort());
  }

  async send(accessToken: string, token: string, data: Record<string, string>, ttl: number): Promise<PushResult> {
    try {
      const response = await fetch(`https://fcm.googleapis.com/v1/projects/${this.project}/messages:send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: { token, data, android: { priority: 'HIGH', ttl: `${ttl}s` } } }),
        redirect: 'error',
        signal: AbortSignal.timeout(pushRequestTimeout),
      });
      const result: PushResult = { status: response.status, retryAfter: response.headers.get('retry-after') };
      if (response.status === 404) {
        const body = await response.json().catch(() => null) as { error?: { details?: unknown } } | null;
        const details = body?.error?.details;
        result.unregistered = Array.isArray(details) && details.some(detail =>
          detail?.['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError' && detail.errorCode === 'UNREGISTERED');
      } else {
        await response.body?.cancel();
      }
      return result;
    } catch {
      return { status: 0, retryAfter: null };
    }
  }
}
