import { useHookstate } from '@hookstate/core';
import { useEffect, useReducer, useState } from 'react';

export const sessionChangeKey = 'virtue-crew:session-change';
const sessionWrites = new Set(['/auth/login', '/auth/register', '/auth/reset', '/auth/logout', '/admin/database/reset']);

export async function request(path, { body, headers, ...options } = {}) {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    const message = Array.isArray(data?.message) ? data.message.join(' ') : data?.message;
    throw Object.assign(new Error(message || 'Something went wrong. Try again.'), { status: response.status, code: data?.code });
  }
  if (options.method === 'POST' && sessionWrites.has(path)) {
    try {
      localStorage.setItem(sessionChangeKey, String(performance.timeOrigin + performance.now()));
    } catch {
      // Session requests also verify identity when cross-tab storage is unavailable.
    }
  }
  return data;
}

export function useResource(path, api = request) {
  const [result, setResult] = useState({ path, data: null, error: '', revision: -1 });
  const [revision, refresh] = useReducer((value) => value + 1, 0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ path, data, error: '', revision });
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setResult((previous) => ({
            path, data: previous.path === path ? previous.data : null,
            error: error.message, errorStatus: error.status, revision,
          }));
        }
      });
    return () => controller.abort();
  }, [path, api, revision]);

  const current = result.path === path ? result : { data: null, error: '' };
  return { data: current.data, error: current.error, errorStatus: current.errorStatus, refresh, refreshing: current.revision !== revision };
}

export function useAction() {
  const state = useHookstate({ pending: false, feedback: '', message: '' });
  return {
    pending: state.pending.get(),
    feedback: state.feedback.get(),
    error: state.message.get(),
    clear() { state.set({ pending: false, feedback: '', message: '' }); },
    async run(work, feedback = '') {
      if (state.pending.get()) return;
      state.set({ pending: true, feedback: '', message: '' });
      try {
        const result = await work();
        state.set({ pending: false, feedback: typeof feedback === 'function' ? feedback(result) : feedback, message: '' });
      } catch (error) {
        state.set({ pending: false, feedback: '', message: error.message });
      }
    },
  };
}
