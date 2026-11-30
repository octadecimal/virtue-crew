import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useMatch, useOutletContext, useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import { sessionChangeKey, useResource } from './api.js';
import { CrewProfileDetails, PrivateMessage, useCrewProfile } from './crew-profile.jsx';
import { pacificTimestamp } from './time.js';
import { Avatar, Button, Loading, RequestError } from './ui.jsx';

const pageSize = 50;
const maxMessageLength = 2000;

export function Chat() {
  const { api, crew, member: { id: memberId, username }, setMember } = useOutletContext();
  const peerId = useMatch('/chat/dm/:memberId')?.params.memberId;
  const { data: crewMembers, refresh: refreshCrew } = crew;
  const photos = useMemo(() => new Map(crewMembers?.map(({ id, photoUrl }) => [id, photoUrl])), [crewMembers]);
  const [updates] = useState(() => new EventTarget());
  const [connected, setConnected] = useState(false);
  const [verified, setVerified] = useState(false);
  const [historyRevision, setHistoryRevision] = useState(null);
  const recheck = useRef(null);
  const focusedPeer = useRef(peerId);
  const updateFocus = useRef(null);
  const chooser = useRef(null);
  const chatApi = useCallback(async (path, options) => {
    try {
      return await api(path, { ...options, headers: { 'X-Chat-Member-Id': String(memberId) } });
    } catch (error) {
      if (!options?.signal?.aborted && error.code === 'CHAT_ACCOUNT_CHANGED') recheck.current?.();
      throw error;
    }
  }, [api, memberId]);
  const { data: threads, error, refresh } = useResource(verified ? '/chat/threads' : null, chatApi);
  const existingThread = threads?.find(thread => String(thread.memberId) === peerId);
  const peer = verified && peerId !== String(memberId) && crewMembers?.find(person => String(person.id) === peerId);
  const conversations = [...(threads ?? [])];
  if (peer && !existingThread) conversations.push({ memberId: peer.id, displayName: peer.displayName });
  const hasPeerLink = Boolean(peer || existingThread);
  const title = !verified ? 'Chat' : peerId ? existingThread?.displayName ?? peer?.displayName ?? 'Direct message' : 'Crew Chat';

  useEffect(() => {
    document.title = `${title} · Virtue Crew`;
  }, [title]);

  useLayoutEffect(() => {
    chooser.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [peerId, hasPeerLink]);

  useLayoutEffect(() => {
    focusedPeer.current = peerId;
    updateFocus.current?.();
  }, [peerId]);

  useEffect(() => {
    if (verified && peerId && !existingThread && !peer) refreshCrew();
  }, [verified, peerId, existingThread, peer, refreshCrew]);

  useEffect(() => {
    const socket = io({ path: '/api/chat/socket.io', autoConnect: false, auth: { memberId } });
    let check;
    let identityVerified = false;
    const reportFocus = () => {
      if (!socket.connected) return;
      const active = identityVerified && document.visibilityState === 'visible' && document.hasFocus();
      socket.emit('chat:focused-dm', (active && Number(focusedPeer.current)) || null);
    };
    updateFocus.current = reportFocus;
    const setIdentityVerified = value => {
      identityVerified = value;
      setVerified(value);
      reportFocus();
    };
    const notify = () => {
      if (identityVerified) updates.dispatchEvent(new Event('change'));
    };
    const reviseHistory = revision => {
      setHistoryRevision(revision);
      refresh();
      refreshCrew();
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
    socket.on('chat:history-revision', reviseHistory);
    window.addEventListener('offline', suspend);
    window.addEventListener('online', online);
    window.addEventListener('storage', sessionChanged);
    window.addEventListener('focus', reportFocus);
    window.addEventListener('blur', reportFocus);
    document.addEventListener('visibilitychange', reportFocus);
    updates.addEventListener('change', refresh);
    socket.connect();
    verify();
    return () => {
      recheck.current = null;
      updateFocus.current = null;
      check?.abort();
      socket.removeAllListeners();
      socket.disconnect();
      updates.removeEventListener('change', refresh);
      window.removeEventListener('offline', suspend);
      window.removeEventListener('online', online);
      window.removeEventListener('storage', sessionChanged);
      window.removeEventListener('focus', reportFocus);
      window.removeEventListener('blur', reportFocus);
      document.removeEventListener('visibilitychange', reportFocus);
    };
  }, [api, memberId, username, refresh, refreshCrew, setMember, updates]);

  return (
    <div className="chat-layout">
      <div className="chat-sidebar">
        <nav className="chat-conversations" aria-label="Conversations" ref={chooser}>
          <NavLink to="/chat" end><span>Crew Chat</span></NavLink>
          {conversations.map(({ memberId, displayName }) => (
            <NavLink key={memberId} to={`/chat/dm/${memberId}`} title={displayName}><span>{displayName}</span></NavLink>
          ))}
        </nav>
        {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      </div>
      <div className="panel chat-surface">
        {!connected && <p className="hint" role="status">Reconnecting to chat…</p>}
        <Outlet context={{ api: chatApi, photos, refreshCrew, historyRevision, updates, verified, viewerId: memberId }} />
      </div>
    </div>
  );
}

export function ChatConversation() {
  const { memberId } = useParams();
  const { api, photos, refreshCrew, historyRevision, updates, verified, viewerId } = useOutletContext();
  const path = memberId ? `/chat/dm/${encodeURIComponent(memberId)}/messages` : '/chat/crew/messages';
  return <ChatThread key={path} path={path} api={api} photos={photos} refreshCrew={refreshCrew} updates={updates}
    historyRevision={historyRevision} verified={verified} viewerId={viewerId} peerId={memberId} />;
}

function useChatScroll(messages, hasOlder, visible) {
  const history = useRef(null);
  const oldest = useRef(null);
  const anchor = useRef(null);
  const lastScroll = useRef(null);
  const previousMessages = useRef(null);
  const smoothTarget = useRef(null);
  const follow = useRef(true);
  const [following, setFollowing] = useState(true);

  function followLatest(value) {
    follow.current = value;
    setFollowing(value);
  }

  const restorePosition = useCallback((node, smooth = false) => {
    const previous = lastScroll.current;
    smoothTarget.current = null;
    if (anchor.current) {
      const { element, top } = anchor.current;
      node.scrollTop += element.offsetTop - top;
      anchor.current = null;
    } else if (follow.current) {
      const bottom = node.scrollHeight - node.clientHeight;
      if (smooth && bottom - node.scrollTop > 2 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        smoothTarget.current = bottom;
        node.scrollTo({ top: bottom, behavior: 'smooth' });
      } else {
        node.scrollTop = node.scrollHeight;
      }
    } else if (previous && previous.node !== node) {
      node.scrollTop = previous.top;
    }
    lastScroll.current = { node, top: node.scrollTop, height: node.scrollHeight, viewport: node.clientHeight };
  }, []);

  useLayoutEffect(() => {
    const node = history.current;
    const previous = previousMessages.current;
    const smooth = previous && messages?.length === previous.length + 1
      && messages.at(-1).id !== previous.at(-1)?.id
      && lastScroll.current?.node === node;
    previousMessages.current = messages;
    if (node) restorePosition(node, smooth);
  }, [messages, hasOlder, visible, restorePosition]);

  useLayoutEffect(() => {
    const node = history.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      const previous = lastScroll.current;
      if (node.scrollHeight !== previous?.height || node.clientHeight !== previous?.viewport) restorePosition(node);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible, restorePosition]);

  function onScroll({ currentTarget: node }) {
    const { scrollTop: top, scrollHeight: height, clientHeight: viewport } = node;
    const previous = lastScroll.current;
    // A reflow or a scroll we just restored is not a change in reading intent.
    if (!previous || height !== previous.height || viewport !== previous.viewport) {
      restorePosition(node);
    } else if (top !== previous.top) {
      lastScroll.current = { node, top, height, viewport };
      if (smoothTarget.current === null) {
        followLatest(height - viewport - top <= 2);
      } else if (top < previous.top) {
        interruptSmooth(node);
      } else if (top >= smoothTarget.current - 2) {
        smoothTarget.current = null;
      }
    }
  }

  function interruptSmooth(node) {
    if (smoothTarget.current === null) return;
    smoothTarget.current = null;
    node.scrollTo({ top: node.scrollTop, behavior: 'instant' });
    followLatest(false);
  }

  function onWheel(event) {
    if (event.deltaY < 0) interruptSmooth(event.currentTarget);
  }

  function rememberOldest() {
    const element = oldest.current;
    if (!follow.current && element) anchor.current = { element, top: element.offsetTop };
  }

  function jump() {
    followLatest(true);
    restorePosition(history.current);
    history.current.focus({ preventScroll: true });
  }

  function onHistoryKey(event) {
    const node = event.currentTarget;
    if (event.target !== node) return;
    if (event.key === 'ArrowUp' || event.key === 'PageUp') interruptSmooth(node);
    if (event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    if (event.key === 'End') {
      jump();
    } else {
      followLatest(node.scrollHeight <= node.clientHeight);
      node.scrollTop = 0;
      restorePosition(node);
    }
  }

  return { history, oldest, following, onScroll, onWheel, onHistoryKey, rememberOldest, jump, pause: () => followLatest(false) };
}

function ChatThread({ path, api, photos, refreshCrew, historyRevision, updates, verified, viewerId, peerId }) {
  const [messages, setMessages] = useState(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [olderError, setOlderError] = useState('');
  const [sendError, setSendError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [author, setAuthor] = useState(null);
  const controller = useRef(null);
  const attempt = useRef(null);
  const newestId = useRef(null);
  const loadedRevision = useRef(historyRevision);
  const { history, oldest, following, onScroll, onWheel, onHistoryKey, rememberOldest, jump, pause } =
    useChatScroll(messages, hasOlder, verified);
  const notify = useCallback(() => updates.dispatchEvent(new Event('change')), [updates]);
  const makeUnavailable = useCallback(() => {
    controller.current.abort();
    newestId.current = null;
    attempt.current = null;
    setUnavailable(true);
    setMessages(null);
    setDraft('');
    refreshCrew();
    notify();
  }, [refreshCrew, notify]);

  useEffect(() => {
    if (!verified) return;
    if (loadedRevision.current !== historyRevision) {
      loadedRevision.current = historyRevision;
      newestId.current = null;
      setMessages(null);
      setHasOlder(false);
      setSyncError('');
      setOlderError('');
    }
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
  }, [api, historyRevision, makeUnavailable, path, updates, verified]);

  async function loadOlder() {
    const { signal } = controller.current;
    pause();
    setLoadingOlder(true);
    setOlderError('');
    try {
      const page = await api(`${path}?before=${messages[0].id}`, { signal });
      if (signal.aborted) return;
      rememberOldest();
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

  if (!verified) return null;

  return (
    <>
      <div className="chat-timeline">
        <div ref={history} className="chat-history" role={messages ? 'log' : undefined}
          aria-label={messages ? 'Message history' : undefined} tabIndex={0}
          onScroll={onScroll} onWheel={onWheel} onKeyDown={onHistoryKey}>
          {unavailable && <RequestError>This conversation is unavailable.</RequestError>}
          {!unavailable && syncError && <RequestError onRetry={notify}>{syncError}</RequestError>}
          {!unavailable && !messages && !syncError && <ChatLoading />}
          {messages && hasOlder && <Button variant="quiet" disabled={loadingOlder} onClick={loadOlder}>
            {loadingOlder ? 'Loading…' : 'Load older messages'}
          </Button>}
          {messages && olderError && <p className="mt-2 text-error" role="alert">{olderError}</p>}
          {messages?.length > 0 && (
            <ul className="chat-messages">
              {messages.map(({ id, kind, senderId, displayName, createdAt, body }, index) => kind === 'member-joined' ? (
                <li key={id} ref={index === 0 ? oldest : null} className="chat-join-notice">
                  {displayName} joined the crew.
                </li>
              ) : (
                <li key={id} ref={index === 0 ? oldest : null} className={`chat-message${senderId === viewerId ? ' own-message' : ''}`}>
                  <button type="button" className="chat-sender" aria-haspopup="dialog"
                    onClick={event => setAuthor({ id: senderId, displayName, trigger: event.currentTarget })}>
                    <Avatar displayName={displayName} photoUrl={photos.get(senderId)} lazy />
                    <strong>{displayName}</strong>
                  </button>
                  <p className="whitespace-pre-wrap">{body}</p>
                  <time dateTime={new Date(createdAt).toISOString()}>{pacificTimestamp(createdAt, { showZone: false })}</time>
                </li>
              ))}
            </ul>
          )}
          {messages?.length === 0 && <p className="py-3 text-muted">No messages yet.</p>}
        </div>
        {messages && !following && <Button className="chat-jump" variant="quiet" onClick={jump}>Jump to bottom</Button>}
      </div>
      {messages && <ChatComposer draft={draft} setDraft={setDraft} send={send} sending={sending} error={sendError} />}
      {author && <ChatAuthorProfile author={author} api={api} viewerId={viewerId} peerId={peerId}
        onClose={() => {
          setAuthor(null);
          const trigger = author.trigger.isConnected ? author.trigger : history.current;
          trigger?.focus({ preventScroll: true });
        }} />}
    </>
  );
}

function ChatLoading() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 1000);
    return () => clearTimeout(timer);
  }, []);

  return visible ? <Loading /> : null;
}

function ChatAuthorProfile({ author, api, viewerId, peerId, onClose }) {
  const dialog = useRef(null);
  const title = useId();
  const { data, error, errorStatus, refresh } = useCrewProfile(author.id, api);
  const profile = error ? null : data;

  useLayoutEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  return (
    <dialog className="dialog overscroll-contain" ref={dialog} aria-labelledby={title} onClose={onClose}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
          event.currentTarget.close();
        }
      }}>
      <div className="flex items-start justify-between gap-2">
        <div className="member-heading min-h-11">
          <Avatar displayName={profile?.displayName ?? author.displayName} photoUrl={profile?.photoUrl} className="profile-avatar" />
          <h2 id={title} className="min-w-0 break-words text-lg">{profile?.displayName ?? author.displayName}</h2>
        </div>
        <Button variant="quiet" className="shrink-0" onClick={() => dialog.current.close()}>Close</Button>
      </div>
      {error && <RequestError onRetry={errorStatus === 404 ? undefined : refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {profile && (
        <>
          <PrivateMessage person={profile} viewerId={viewerId} onClick={event => {
            if (String(profile.id) === peerId) event.preventDefault();
            dialog.current.close();
          }} />
          <CrewProfileDetails person={profile} heading="h3" />
        </>
      )}
    </dialog>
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
