import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useOutletContext, useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import { useResource } from './api.js';
import { pacificTimestamp } from './time.js';
import { Button, Field, Intro, Loading, RequestError } from './ui.jsx';

const pageSize = 50;
const maxMessageLength = 2000;

export function Chat() {
  const { api, member, setMember } = useOutletContext();
  const { data: threads, error, refresh } = useResource('/chat/threads', api);
  const [updates] = useState(() => new EventTarget());
  const [connected, setConnected] = useState(navigator.onLine);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const socket = io({ path: '/api/chat/socket.io', autoConnect: false });
    const notify = () => updates.dispatchEvent(new Event('change'));
    const disconnected = () => setConnected(false);
    const revalidateSession = async () => {
      try {
        const current = await api('/me', { signal });
        if (signal.aborted) return;
        if (current.id === member.id) socket.connect();
        else setMember(current);
      } catch {
        // The authenticated API handles an expired session.
      }
    };
    const disconnect = reason => {
      disconnected();
      if (reason === 'io server disconnect') revalidateSession();
    };
    const connectedAgain = () => {
      setConnected(navigator.onLine);
      notify();
    };
    const online = () => {
      setConnected(socket.connected);
      if (socket.active) notify();
      else revalidateSession();
    };
    socket.on('connect', connectedAgain);
    socket.on('disconnect', disconnect);
    socket.on('connect_error', disconnected);
    socket.on('chat:changed', notify);
    window.addEventListener('offline', disconnected);
    window.addEventListener('online', online);
    updates.addEventListener('change', refresh);
    socket.connect();
    return () => {
      controller.abort();
      socket.removeAllListeners();
      socket.disconnect();
      updates.removeEventListener('change', refresh);
      window.removeEventListener('offline', disconnected);
      window.removeEventListener('online', online);
    };
  }, [api, member.id, refresh, setMember, updates]);

  return (
    <div className="chat-layout">
      <div>
        <nav className="chat-conversations" aria-label="Conversations">
          <NavLink to="/chat" end>Crew Chat</NavLink>
          {threads?.map(({ memberId, displayName }) => (
            <NavLink key={memberId} to={`/chat/dm/${memberId}`}>{displayName}</NavLink>
          ))}
        </nav>
        {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      </div>
      <div className="min-w-0">
        {!connected && <p className="hint mb-2" role="status">Reconnecting to chat…</p>}
        <Outlet context={{ api, updates }} />
      </div>
    </div>
  );
}

export function ChatConversation() {
  const { memberId } = useParams();
  const { api, updates } = useOutletContext();
  const participant = useResource(memberId ? `/crew/${encodeURIComponent(memberId)}` : null, api);
  const title = memberId ? participant.data?.displayName ?? 'Direct message' : 'Crew Chat';
  const path = memberId ? `/chat/dm/${encodeURIComponent(memberId)}/messages` : '/chat/crew/messages';
  return <ChatThread key={path} title={title} path={path} api={api} updates={updates} />;
}

function ChatThread({ title, path, api, updates }) {
  const [messages, setMessages] = useState(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [olderError, setOlderError] = useState('');
  const [sendError, setSendError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const controller = useRef(null);
  const attempt = useRef(null);
  const history = useRef(null);
  const followLatest = useRef(true);
  const latestId = messages?.at(-1)?.id;
  const notify = () => updates.dispatchEvent(new Event('change'));

  useEffect(() => {
    const lifetime = new AbortController();
    controller.current = lifetime;
    const { signal } = lifetime;
    let newestId = null;
    let pending = false;
    let requested = false;

    async function sync() {
      requested = true;
      if (pending) return;
      pending = true;
      // A notice during a fetch requires another read even if that page is short.
      while (requested && !signal.aborted) {
        requested = false;
        try {
          const page = await api(newestId === null ? path : `${path}?after=${newestId}`, { signal });
          if (signal.aborted) break;
          if (newestId === null) {
            setMessages(page);
            setHasOlder(page.length === pageSize);
          } else if (page.length) {
            setMessages(previous => [...previous, ...page]);
            if (page.length === pageSize) requested = true;
          }
          newestId = page.at(-1)?.id ?? newestId ?? 0;
          setSyncError('');
        } catch (error) {
          if (!signal.aborted) setSyncError(error.message);
        }
      }
      pending = false;
    }

    updates.addEventListener('change', sync);
    sync();
    return () => {
      lifetime.abort();
      updates.removeEventListener('change', sync);
    };
  }, [api, path, updates]);

  useLayoutEffect(() => {
    if (followLatest.current && history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [latestId]);

  async function loadOlder() {
    const { signal } = controller.current;
    setLoadingOlder(true);
    setOlderError('');
    try {
      const page = await api(`${path}?before=${messages[0].id}`, { signal });
      if (signal.aborted) return;
      setMessages(previous => [...page, ...previous]);
      setHasOlder(page.length === pageSize);
    } catch (error) {
      if (!signal.aborted) setOlderError(error.message);
    } finally {
      if (!signal.aborted) setLoadingOlder(false);
    }
  }

  async function send(event) {
    event.preventDefault();
    const body = draft.trim();
    if (!body || sending) return;
    const { signal } = controller.current;
    if (attempt.current?.body !== body) {
      const clientId = crypto.randomUUID?.() ?? Array.from(
        crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0'),
      ).join('');
      attempt.current = { body, clientId };
    }
    setSending(true);
    setSendError('');
    try {
      await api(path, { method: 'POST', body: attempt.current, signal });
      if (signal.aborted) return;
      attempt.current = null;
      setDraft('');
      followLatest.current = true;
      notify();
    } catch (error) {
      if (!signal.aborted) setSendError(error.message);
    } finally {
      if (!signal.aborted) setSending(false);
    }
  }

  return (
    <>
      <Intro title={title} />
      {syncError && <RequestError onRetry={notify}>{syncError}</RequestError>}
      {!messages && !syncError && <Loading />}
      {messages && (
        <div className="panel">
          {hasOlder && <Button variant="quiet" disabled={loadingOlder} onClick={loadOlder}>
            {loadingOlder ? 'Loading…' : 'Load older messages'}
          </Button>}
          {olderError && <p className="mt-2 text-error" role="alert">{olderError}</p>}
          <div ref={history} className="chat-history" role="log" aria-label="Message history" tabIndex={0}
            onScroll={event => {
              const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
              followLatest.current = scrollHeight - scrollTop - clientHeight < 32;
            }}>
            {messages.length ? (
              <ul className="divide-y divide-border">
                {messages.map(({ id, displayName, createdAt, body }) => (
                  <li key={id} className="chat-message">
                    <div className="chat-message-meta">
                      <strong>{displayName}</strong>
                      <time dateTime={new Date(createdAt).toISOString()}>{pacificTimestamp(createdAt)}</time>
                    </div>
                    <p className="whitespace-pre-wrap">{body}</p>
                  </li>
                ))}
              </ul>
            ) : <p className="py-3 text-muted">No messages yet.</p>}
          </div>
          <form className="chat-composer" onSubmit={send}>
            <Field label="Message" as="textarea" maxLength={maxMessageLength} rows={2}
              value={draft} readOnly={sending} onChange={event => setDraft(event.target.value)} />
            <Button type="submit" disabled={!draft.trim() || sending}>{sending ? 'Sending…' : 'Send'}</Button>
            {sendError && <p className="col-span-full text-error" role="alert">{sendError}</p>}
          </form>
        </div>
      )}
    </>
  );
}
