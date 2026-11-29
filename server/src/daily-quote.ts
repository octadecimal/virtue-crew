import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { EntityManager } from 'typeorm';
import { Accounts } from './auth';
import { Database } from './database';
import { day, minute, pacificDate, pacificTime } from './schedule';

const providerHost = 'quotable-wisdom.p.rapidapi.com';
const providerUrl = `https://${providerHost}/quotes-random?category=motivation`;
const retryInterval = 60 * minute;

type Quote = { text: string; author: string };

async function fetchQuote(key: string): Promise<Quote | null> {
  try {
    const response = await fetch(providerUrl, {
      headers: { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': providerHost },
      redirect: 'error',
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) return null;
    const raw = await response.json() as { text?: unknown; author?: unknown } | null;
    if (typeof raw?.text !== 'string' || typeof raw.author !== 'string') return null;
    const text = raw.text.replace(/\s+/g, ' ').trim();
    const author = raw.author.replace(/\s+/g, ' ').trim();
    return text && text.length < 100 && author && author.length <= 80 ? { text, author } : null;
  } catch {
    return null;
  }
}

@Controller('crew/quote')
export class DailyQuoteController {
  private cached?: { date: number; expiresAt: number; result: Promise<Quote | null> };

  constructor(private readonly accounts: Accounts, private readonly database: Database) {}

  @Get()
  async get(@Req() request: Request) {
    await this.accounts.asMember(request, async () => undefined);
    const now = Date.now();
    const date = pacificDate(now);
    const midnight = pacificTime(date + day);
    const key = process.env.QUOTABLE_WISDOM_API_KEY?.trim();
    if (!key) return { quote: null, refreshIn: midnight - now };

    let entry = this.cached;
    if (entry?.date !== date || now >= entry.expiresAt) {
      entry = { date, expiresAt: Math.min(midnight, now + retryInterval), result: this.load(date, key) };
      this.cached = entry;
    }
    const quote = await entry.result;
    if (quote) entry.expiresAt = midnight;
    return { quote, refreshIn: Math.max(1000, entry.expiresAt - Date.now()) };
  }

  private async load(date: number, key: string) {
    const lookup = (db: EntityManager) =>
      db.query<Quote[]>('SELECT text, author FROM daily_quotes WHERE date = ?', [date]);
    const [stored] = await this.database.run(lookup);
    if (stored) return stored;

    const quote = await fetchQuote(key);
    if (!quote) return null;
    return this.database.run(db => db.transaction(async tx => {
      await tx.query('INSERT INTO daily_quotes(date, text, author) VALUES (?, ?, ?) ON CONFLICT(date) DO NOTHING',
        [date, quote.text, quote.author]);
      const [saved] = await lookup(tx);
      // Keep yesterday while requests from both sides of Pacific midnight can overlap.
      await tx.query('DELETE FROM daily_quotes WHERE date < ?', [date - day]);
      return saved;
    }));
  }
}
