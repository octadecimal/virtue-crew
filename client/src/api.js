import { useHookstate } from '@hookstate/core';
import { useEffect, useReducer, useState } from 'react';

export async function request(path, { body, headers, ...options } = {}) {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    const message = Array.isArray(data?.message) ? data.message.join(' ') : data?.message;
    throw Object.assign(new Error(message || 'Something went wrong. Try again.'), { status: response.status });
  }
  return data;
}

export function useResource(path, api = request, scope) {
  const [result, setResult] = useState(null);
  const [revision, refresh] = useReducer((value) => value + 1, 0);
  useEffect(() => {
    const controller = new AbortController();
    api(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ path, scope, revision, data, error: '' });
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setResult((previous) => ({
            path, scope, revision,
            data: previous?.path === path && previous.scope === scope ? previous.data : null,
            error: error.message,
          }));
        }
      });
    return () => controller.abort();
  }, [path, api, revision, scope]);

  const current = result?.path === path && result.scope === scope ? result : null;
  return { data: current?.data ?? null, error: current?.error ?? '', loading: current?.revision !== revision, refresh };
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
        await work();
        state.set({ pending: false, feedback, message: '' });
      } catch (error) {
        state.set({ pending: false, feedback: '', message: error.message });
      }
    },
  };
}
