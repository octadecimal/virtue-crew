import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useOutletContext, useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import { sessionChangeKey, useResource } from './api.js';
import { pacificTimestamp } from './time.js';
import { Button, Intro, Loading, RequestError } from './ui.jsx';

const pageSize = 50;
const maxMessageLength = 2000;

export function Chat() {
  const { api, crew, member: { id: memberId, username }, setMember } = useOutletContext();
  const [updates] = useState(() => new EventTarget());
  const [connected, setConnected] = useState(false);
  const [verified, setVerified] = useState(false);
  const recheck = useRef(null);
  const chatApi = useCallback(async (path, options) => {
    try {
      return await api(path, { ...options, headers: { 'X-Chat-Member-Id': String(memberId) } });
    } catch (error) {
      if (!options?.signal?.aborted && error.code === 'CHAT_ACCOUNT_CHANGED') recheck.current?.();
      throw error;
    }
  }, [api, memberId]);
  const { data: threads, error, refresh } = useResource(verified ? '/chat/threads' : null, chatApi);

  useEffect(() => {
    const socket = io({ path: '/api/chat/socket.io', autoConnect: false, auth: { memberId } });
    let check;
    let identityVerified = false;
    const setIdentityVerified = value => {
      identityVerified = value;
      setVerified(value);
    };
    const notify = () => {
      if (identityVerified) updates.dispatchEvent(new Event('change'));
    };
    const suspend = () => {
      check?.abort();
      check = undefined;
      setIdentityVerified(false);
      setConnected(false);
    };
    async function verify(reconnect = false) {
      if (check || !navigator.onLine) return;
      setIdentityVerified(false);
      const verification = check = new AbortController();
      const { signal } = verification;
      try {
        const current = await api('/me', { signal });
        if (signal.aborted) return;
        if (current.id !== memberId || current.username !== username) {
          setMember(current);
          return;
        }
        setIdentityVerified(true);
        setConnected(socket.connected);
        if (reconnect && !socket.active) socket.connect();
        notify();
      } catch {
        // The authenticated API handles an expired session.
      } finally {
        if (check === verification) check = undefined;
      }
    }
    recheck.current = verify;
    const disconnect = reason => {
      suspend();
      if (reason === 'io server disconnect') verify(true);
    };
    const connectError = () => {
      setConnected(false);
      verify();
    };
    const connect = () => verify();
    const online = () => verify(true);
    const sessionChanged = event => {
      if (event.key !== sessionChangeKey) return;
      suspend();
      window.location.reload();
    };
    socket.on('connect', connect);
    socket.on('disconnect', disconnect);
    socket.on('connect_error', connectError);
    socket.on('chat:changed', notify);
    window.addEventListener('offline', suspend);
    window.addEventListener('online', online);
    window.addEventListener('storage', sessionChanged);
    updates.addEventListener('change', refresh);
    socket.connect();
    verify();
    return () => {
      recheck.current = null;
      check?.abort();
      socket.removeAllListeners();
      socket.disconnect();
      updates.removeEventListener('change', refresh);
      window.removeEventListener('offline', suspend);
      window.removeEventListener('online', online);
      window.removeEventListener('storage', sessionChanged);
    };
  }, [api, memberId, username, refresh, setMember, updates]);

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
        <Outlet context={{ api: chatApi, crew, updates, verified }} />
      </div>
    </div>
  );
}

export function ChatConversation() {
  const { memberId } = useParams();
  const { api, crew, updates, verified } = useOutletContext();
  const participant = crew.data?.find(person => String(person.id) === memberId);
  const title = memberId ? participant?.displayName ?? 'Direct message' : 'Crew Chat';
  const path = memberId ? `/chat/dm/${encodeURIComponent(memberId)}/messages` : '/chat/crew/messages';
  return <ChatThread key={path} title={title} path={path} api={api} updates={updates} verified={verified} />;
}

function ChatThread({ title, path, api, updates, verified }) {
  const [messages, setMessages] = useState(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [olderError, setOlderError] = useState('');
  const [sendError, setSendError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const controller = useRef(null);
  const attempt = useRef(null);
  const newestId = useRef(null);
  const history = useRef(null);
  const followLatest = useRef(true);
  const latestId = messages?.at(-1)?.id;
  const notify = useCallback(() => updates.dispatchEvent(new Event('change')), [updates]);
  const makeUnavailable = useCallback(() => {
    controller.current.abort();
    newestId.current = null;
    attempt.current = null;
    setUnavailable(true);
    setMessages(null);
    setDraft('');
    notify();
  }, [notify]);

  useEffect(() => {
    if (!verified) return;
    const lifetime = new AbortController();
    controller.current = lifetime;
    const { signal } = lifetime;
    setLoadingOlder(false);
    setSending(false);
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
          const cursor = newestId.current;
          const page = await api(cursor === null ? path : `${path}?after=${cursor}`, { signal });
          if (signal.aborted) break;
          if (cursor === null) {
            setMessages(page);
            setHasOlder(page.length === pageSize);
            setUnavailable(false);
          } else if (page.length) {
            setMessages(previous => [...previous, ...page]);
            if (page.length === pageSize) requested = true;
          }
          newestId.current = page.at(-1)?.id ?? cursor ?? 0;
          setSyncError('');
        } catch (error) {
          if (signal.aborted) break;
          if (error.status === 404) makeUnavailable();
          else setSyncError(error.message);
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
  }, [api, makeUnavailable, path, updates, verified]);

  useLayoutEffect(() => {
    if (followLatest.current && history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [latestId, verified]);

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
      if (!signal.aborted) {
        if (error.status === 404) makeUnavailable();
        else setOlderError(error.message);
      }
    } finally {
      if (!signal.aborted) setLoadingOlder(false);
    }
  }

  async function send(event) {
    event.preventDefault();
    const body = draft.trim();
    if (!verified || !body || sending) return;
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
      if (!signal.aborted) {
        if (error.status === 404) makeUnavailable();
        else setSendError(error.message);
      }
    } finally {
      if (!signal.aborted) setSending(false);
    }
  }

  if (!verified) return <Intro title="Chat" />;
  if (unavailable) return <><Intro title={title} /><RequestError>This conversation is unavailable.</RequestError></>;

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
          <ChatComposer draft={draft} setDraft={setDraft} send={send} sending={sending} error={sendError} />
        </div>
      )}
    </>
  );
}

function editorText(editor) {
  // Browsers leave an extra final line break to display the caret on an empty last line.
  return editor.innerText.replace(/\n\n$/, '\n');
}

function writeEditor(editor, text) {
  editor.innerText = text.endsWith('\n') ? `${text}\n` : text;
}

function remainingCharacters(editor) {
  return maxMessageLength - editorText(editor).length + (document.getSelection()?.toString().length ?? 0);
}

function limitText(text, length) {
  return text.slice(0, Math.max(0, length)).replace(/[\uD800-\uDBFF]$/, '');
}

function ChatComposer({ draft, setDraft, send, sending, error }) {
  const label = useId();
  const editor = useRef(null);
  const composing = useRef(false);

  useLayoutEffect(() => {
    if (editorText(editor.current) !== draft) writeEditor(editor.current, draft);
  }, [draft]);

  useEffect(() => {
    const node = editor.current;
    function beforeInput(event) {
      if (event.isComposing || composing.current) return;
      if (event.inputType === 'insertParagraph') {
        event.preventDefault();
        node.closest('form').requestSubmit();
      } else {
        const length = event.data?.length ?? Number(event.inputType === 'insertLineBreak');
        if (length > remainingCharacters(node)) event.preventDefault();
      }
    }
    node.addEventListener('beforeinput', beforeInput);
    return () => node.removeEventListener('beforeinput', beforeInput);
  }, []);

  function readDraft(node) {
    const text = editorText(node);
    const limited = limitText(text, maxMessageLength);
    if (limited !== text) {
      writeEditor(node, limited);
      document.getSelection()?.collapse(node, node.childNodes.length);
    }
    setDraft(limited);
  }

  return (
    <form className="chat-composer" onSubmit={event => composing.current ? event.preventDefault() : send(event)}>
      <div className="field">
        <span id={label} onClick={() => editor.current.focus()}>Message</span>
        <span id={`${label}-help`} className="sr-only">Enter sends. Shift+Enter adds a line break.</span>
        <div ref={editor} className="control chat-editor" role="textbox" aria-labelledby={label}
          aria-describedby={`${label}-help`} aria-multiline="true" aria-readonly={sending}
          contentEditable={sending ? 'false' : 'plaintext-only'}
          tabIndex={0} enterKeyHint="send"
          onInput={event => {
            if (!composing.current) readDraft(event.currentTarget);
          }}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={event => {
            composing.current = false;
            readDraft(event.currentTarget);
          }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            event.currentTarget.closest('form').requestSubmit();
          }}
          onPaste={event => {
            event.preventDefault();
            const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
            const inserted = limitText(text, remainingCharacters(event.currentTarget));
            // Use the editing command to retain the browser's undo history.
            if (inserted) document.execCommand('insertText', false, inserted);
          }}
          onDrop={event => event.preventDefault()} />
      </div>
      <Button type="submit" disabled={!draft.trim() || sending}>{sending ? 'Sending…' : 'Send'}</Button>
      {error && <p className="col-span-full text-error" role="alert">{error}</p>}
    </form>
  );
}
