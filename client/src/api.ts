import { useHookstate } from '@hookstate/core';
import { useEffect, useReducer, useState } from 'react';

export type RequestOptions = Omit<RequestInit, 'body' | 'headers'> & {
  body?: unknown;
  headers?: Record<string, string>;
};

export type ResourceRequest<T> = (path: string, options: RequestOptions) => Promise<T | null>;

type ResourceResult<T> = {
  path: string | null | undefined;
  data: T | null;
  error: string;
  errorStatus?: number;
  revision: number;
};

type RequestError = Error & { status?: number };

export const sessionChangeKey = 'virtue-crew:session-change';
const sessionWrites = new Set(['/auth/login', '/auth/register', '/auth/reset', '/auth/logout', '/admin/database/reset']);

export async function request<T = unknown>(path: string, { body, headers, ...options }: RequestOptions = {}): Promise<T | null> {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data: unknown = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    const failure = data as { message?: string | string[]; code?: string } | null;
    const message = Array.isArray(failure?.message) ? failure.message.join(' ') : failure?.message;
    throw Object.assign(new Error(message || 'Something went wrong. Try again.'), { status: response.status, code: failure?.code });
  }
  if (options.method === 'POST' && sessionWrites.has(path)) {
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
      .catch((error: RequestError) => {
        if (!controller.signal.aborted) {
          setResult((previous) => ({
            path, data: previous.path === path ? previous.data : null,
            error: error.message, errorStatus: error.status, revision,
          }));
        }
      });
    return () => controller.abort();
  }, [path, api, revision]);

  const current = result.path === path ? result : { data: null, error: '', errorStatus: undefined, revision: undefined };
  return { data: current.data, error: current.error, errorStatus: current.errorStatus, refresh, refreshing: current.revision !== revision };
}

export function useAction() {
  const state = useHookstate({ pending: false, feedback: '', message: '' });
  return {
    pending: state.pending.get(),
    feedback: state.feedback.get(),
    error: state.message.get(),
    clear() { state.set({ pending: false, feedback: '', message: '' }); },
    async run<T>(work: () => T | PromiseLike<T>, feedback: string | ((result: Awaited<T>) => string) = '') {
      if (state.pending.get()) return;
      state.set({ pending: true, feedback: '', message: '' });
      try {
        const result = await work();
        state.set({ pending: false, feedback: typeof feedback === 'function' ? feedback(result) : feedback, message: '' });
      } catch (error) {
        state.set({ pending: false, feedback: '', message: (error as Error).message });
      }
    },
  };
}
