type Receipts = { lastTone?: number; messages: Record<string, { at: number; source: 'page' | 'push' }> };

const cooldownMs = 5000;
const receiptMs = 61 * 60 * 1000;

export function validChatSoundId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
}

export function inChatSoundCooldown(now: number, lastTone = -Infinity) {
  return now >= lastTone && now - lastTone < cooldownMs;
}

// The read and decision run in the same read/write transaction across tabs and the service worker.
export async function coordinateChatSound(memberId: number, soundId: string, play?: (cooldown: boolean) => boolean) {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('virtue-crew-chat-sounds', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('receipts');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const transaction = database.transaction('receipts', 'readwrite');
      const store = transaction.objectStore('receipts');
      const read = store.get('recent');
      let silent = false;
      transaction.oncomplete = () => resolve(silent);
      transaction.onabort = () => reject(transaction.error);
      read.onsuccess = () => {
        const state: Receipts = read.result ?? { messages: {} };
        const key = `${memberId}:${soundId}`;
        const now = Date.now();
        const previous = state.messages[key];
        const previousSource = previous && now - previous.at < receiptMs ? previous.source : undefined;
        if (previousSource) {
          silent = true;
          return;
        }
        if (play) {
          const coolingDown = inChatSoundCooldown(now, state.lastTone);
          if (!play(coolingDown)) return;
          if (!coolingDown) state.lastTone = now;
        } else {
          silent = inChatSoundCooldown(now, state.lastTone);
          if (!silent) state.lastTone = now;
        }
        // shortcut: retain the latest 1024 receipts for up to one push TTL, use indexed records if volume exceeds this.
        state.messages = Object.fromEntries(Object.entries(state.messages)
          .filter(([, receipt]) => now - receipt.at < receiptMs).slice(-1023));
        state.messages[key] = { at: now, source: play ? 'page' : 'push' };
        store.put(state, 'recent');
      };
    });
  } finally {
    database.close();
  }
}
