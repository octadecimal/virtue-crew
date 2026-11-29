import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const scryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const saltBytes = 16;
const keyBytes = 32;
export const passwordHashPattern = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{64})$/;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyBytes, scryptOptions, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(saltBytes);
  const key = await derive(password, salt);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, hash?: string) {
  const match = hash?.match(passwordHashPattern);
  const salt = match ? Buffer.from(match[1], 'hex') : Buffer.alloc(saltBytes);
  const key = await derive(password, salt);
  return timingSafeEqual(key, match ? Buffer.from(match[2], 'hex') : Buffer.alloc(keyBytes)) && Boolean(match);
}

export function newToken() {
  return randomBytes(32).toString('base64url');
}

export function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
