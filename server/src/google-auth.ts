import { ForbiddenException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { OAuth2Client } from 'google-auth-library';
import type { EntityManager } from 'typeorm';
import { tokenHash, tokenPattern } from './credentials';

const google = new OAuth2Client();
export const googleCookie = 'virtue_google';
export const challengeLifetime = 5 * 60 * 1000;
export type GoogleAction = 'login' | 'register' | 'link' | 'delete';

export function googleClientId() {
  return process.env.GOOGLE_CLIENT_ID?.trim() || null;
}

export function requireGoogleRequest(request: Request) {
  // The app's origin middleware also checks writes. Cross-origin forms cannot set this header.
  if (request.get('x-virtue-google') !== '1') throw new ForbiddenException('This request must come from the app.');
  const clientId = googleClientId();
  if (!clientId) throw new ServiceUnavailableException('Google sign-in is currently unavailable.');
  return clientId;
}

export function invalidGoogleProof() {
  return new UnauthorizedException('Google verification failed or expired. Try again.');
}

export async function verifyGoogleProof(clientId: string, credential: unknown) {
  if (typeof credential !== 'string' || credential.length > 8192) throw invalidGoogleProof();
  try {
    const payload = (await google.verifyIdToken({ idToken: credential, audience: clientId })).getPayload();
    const nonce: unknown = payload && 'nonce' in payload ? payload.nonce : undefined;
    // The library allows clock skew for expiry. Virtue Crew requires a token that is still valid.
    if (!payload || !Number.isFinite(payload.exp) || payload.exp <= Date.now() / 1000 ||
        typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 255 ||
        typeof nonce !== 'string' || !tokenPattern.test(nonce)) throw invalidGoogleProof();
    return { sub: payload.sub, nonce };
  } catch {
    throw invalidGoogleProof();
  }
}

export async function consumeGoogleChallenge(db: EntityManager, nonce: string, browser: string | null,
  session: string | null, action: GoogleAction, target: string | null) {
  if (!browser) throw invalidGoogleProof();
  const [consumed] = await db.query(`
    DELETE FROM google_challenges WHERE nonce_hash = ? AND browser_hash = ? AND session_hash IS ?
      AND action = ? AND target IS ? AND expires_at > ? RETURNING nonce_hash
  `, [tokenHash(nonce), tokenHash(browser), session, action, target, Date.now()]);
  if (!consumed) throw invalidGoogleProof();
}
