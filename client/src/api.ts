import { useHookstate, type State } from '@hookstate/core';
import { useEffect, useReducer, useState } from 'react';
import { isAndroid, NativeGoogle, NativeSession, urls } from './native';
import { clearNativeNotifications } from './native-notifications';

export type RequestOptions = Omit<RequestInit, 'body' | 'headers'> & {
  body?: unknown;
  headers?: Record<string, string>;
};

export type ResourceRequest<T> = (path: string, options: RequestOptions) => Promise<T | null>;
export type ApiRequest = <T = unknown>(path: string, options?: RequestOptions) => Promise<T | null>;

type ResourceResult<T> = {
  path: string | null | undefined;
  data: T | null;
  error: string;
  errorStatus?: number;
  revision: number;
};

export function requireJson<T>(data: T | null): T {
  if (data === null) throw new Error('The server returned an empty response. Try again.');
  return data;
}

export function newClientId() {
  return crypto.randomUUID?.() ?? Array.from(
    crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0'),
  ).join('');
}

export function requestError(error: unknown) {
  return {
    message: error instanceof Error ? error.message : 'Something went wrong. Try again.',
    status: error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : undefined,
    code: error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined,
  };
}

export const sessionChangeKey = 'virtue-crew:session-change';
const sessionWrites = new Set(['/auth/login', '/auth/register', '/auth/reset', '/auth/logout',
  '/auth/google/login', '/auth/google/register', '/admin/database/reset']);

export async function request<T = unknown>(path: string, options: RequestOptions = {}): Promise<T | null> {
  const changesSession = (options.method === 'POST' && sessionWrites.has(path)) || (options.method === 'DELETE' && path === '/me');
  if (isAndroid && changesSession) {
    return await clearNativeNotifications(() => sendRequest<T>(path, options, changesSession)) ?? null;
  }
  return sendRequest<T>(path, options, changesSession);
}

async function sendRequest<T>(path: string, { body, headers, ...options }: RequestOptions, changesSession: boolean): Promise<T | null> {
  const response = await fetch(urls.api(`/api${path}`), {
    ...options,
    ...(isAndroid && { credentials: 'include' }),
    headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data: unknown = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    const failure = data as { message?: string | string[]; code?: string } | null;
    const message = Array.isArray(failure?.message) ? failure.message.join(' ') : failure?.message;
    throw Object.assign(new Error(message || 'Something went wrong. Try again.'), { status: response.status, code: failure?.code });
  }
  if (changesSession) {
    if (isAndroid && (path === '/auth/logout' || path === '/me')) {
      void NativeGoogle.clearState().catch(() => {});
    }
    if (isAndroid) await NativeSession.flush().catch(() => {
      // Authentication still works in the current WebView if its cookie store cannot be flushed.
    });
    try {
      localStorage.setItem(sessionChangeKey, String(performance.timeOrigin + performance.now()));
    } catch {
      // Session requests also verify identity when cross-tab storage is unavailable.
    }
  }
  return data as T | null;
}

export function useResource<T = unknown>(path: string | null | undefined, api: ResourceRequest<T> = request<T>) {
  const [result, setResult] = useState<ResourceResult<T>>({ path, data: null, error: '', revision: -1 });
  const [revision, refresh] = useReducer((value) => value + 1, 0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ path, data, error: '', revision });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          const { message, status } = requestError(error);
          setResult((previous) => ({
            path, data: previous.path === path ? previous.data : null,
            error: message, errorStatus: status, revision,
          }));
        }
      });
    return () => controller.abort();
  }, [path, api, revision]);

  const current = result.path === path ? result : { data: null, error: '', errorStatus: undefined, revision: undefined };
  return { data: current.data, error: current.error, errorStatus: current.errorStatus, refresh, refreshing: current.revision !== revision };
}

export type ActionStatus = { pending: boolean; feedback: string; message: string };
const idleAction: ActionStatus = { pending: false, feedback: '', message: '' };

export function useAction(shared?: State<ActionStatus | undefined>) {
  const local = useHookstate<ActionStatus | undefined>(idleAction);
  const state = shared ?? local;
  const { pending, feedback, message } = state.get({ noproxy: true }) ?? idleAction;
  return {
    pending,
    feedback,
    error: message,
    clear() { state.set(idleAction); },
    async run<T>(work: () => T | PromiseLike<T>, feedback: string | ((result: Awaited<T>) => string) = '') {
      const previous = state.get({ noproxy: true }) ?? idleAction;
      if (previous.pending) return;
      state.set({ ...previous, pending: true });
      try {
        const result = await work();
        state.set({ pending: false, feedback: typeof feedback === 'function' ? feedback(result) : feedback, message: '' });
      } catch (error) {
        state.set({ pending: false, feedback: '', message: requestError(error).message });
      }
    },
  };
}
