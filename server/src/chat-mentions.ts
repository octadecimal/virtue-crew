import { createHash } from 'node:crypto';
import type { ChatMention } from './chat-markdown.mjs' with { 'resolution-mode': 'import' };

type StoredMentions = { hash: string; spans: ChatMention[] };

export function bodyHash(body: string) {
  return createHash('sha256').update(body).digest('hex');
}

export function serializeMentions(body: string, spans: ChatMention[]) {
  return spans.length ? JSON.stringify({ hash: bodyHash(body), spans } satisfies StoredMentions) : '[]';
}

export function readMentions(body: string, stored: string) {
  if (stored === '[]') return [];
  try {
    const { hash, spans } = JSON.parse(stored) as StoredMentions;
    // A rolled-back app can edit the body without replacing these spans.
    return hash === bodyHash(body) && Array.isArray(spans) ? spans : [];
  } catch {
    return [];
  }
}
