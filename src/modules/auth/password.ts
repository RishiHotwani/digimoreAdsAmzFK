import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/**
 * scrypt (built into Node; memory-hard). Stored as scrypt$N$r$p$saltB64$hashB64 so parameters can be raised later:
 * old hashes still verify, and needsRehash() tells the login route to upgrade them.
 * N=2^17, r=8, p=1 is the OWASP baseline (~128 MiB per hash), which makes offline cracking of a leaked hash expensive.
 */
const N = 2 ** 17, R = 8, P = 1, KEYLEN = 64;
const MAXMEM = 256 * 1024 * 1024;
const MAX_STORED_N = 2 ** 20; // refuse absurd parameters from a tampered row rather than burning memory

function scrypt(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => scryptCb(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key))));
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 12) throw new Error('Password must be at least 12 characters');
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

function parse(stored: string) {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  if (![n, r, p].every(Number.isInteger) || n < 2 || n > MAX_STORED_N || r < 1 || r > 32 || p < 1 || p > 16) return null;
  return { n, r, p, salt: Buffer.from(parts[4], 'base64'), expected: Buffer.from(parts[5], 'base64') };
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const h = parse(stored);
  if (!h || h.expected.length === 0) return false;
  const key = await scrypt(password.normalize('NFKC'), h.salt, h.expected.length, { N: h.n, r: h.r, p: h.p, maxmem: MAXMEM });
  return key.length === h.expected.length && timingSafeEqual(key, h.expected);
}

/** True when the stored hash uses weaker parameters than today's, so a successful login should re-hash it. */
export function needsRehash(stored: string): boolean {
  const h = parse(stored);
  return !h || h.n < N || h.r < R || h.p < P || h.expected.length < KEYLEN;
}

/** Hash used to equalise timing when the email doesn't exist (no user enumeration via response time). */
let dummy: Promise<string> | null = null;
export const dummyHash = () => (dummy ??= hashPassword('not-a-real-password-000'));

/**
 * Caps concurrent password verifications. Each costs ~128 MiB and real CPU time, so a swarm firing logins in
 * parallel could otherwise exhaust the server. Callers that can't get a slot are told to retry (HTTP 429).
 */
const MAX_CONCURRENT_VERIFY = 2;
let inFlight = 0;
export async function withVerifySlot<T>(fn: () => Promise<T>): Promise<T | typeof BUSY> {
  if (inFlight >= MAX_CONCURRENT_VERIFY) return BUSY;
  inFlight++;
  try { return await fn(); } finally { inFlight--; }
}
export const BUSY = Symbol('busy');
