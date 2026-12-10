import { randomBytes, scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BUSY, hashPassword, needsRehash, verifyPassword, withVerifySlot } from '../src/modules/auth/password';
import { ipBlocked, recordIpFailure, resetIpLimiter } from '../src/modules/auth/ip-limiter';
import { keyMatches } from '../src/middleware/api-key';

/** A hash in the old format/parameters (N=2^14), as written before the upgrade. */
function legacyHash(pw: string) {
  const salt = randomBytes(16);
  const key = scryptSync(pw.normalize('NFKC'), salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}

describe('password hashing', () => {
  it('never stores the password and verifies only the right one', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h).not.toContain('correct horse battery');
    expect(h.startsWith('scrypt$131072$8$1$')).toBe(true);
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    expect(await verifyPassword('correct horse batterz', h)).toBe(false);
    expect(needsRehash(h)).toBe(false);
  });

  it('salts every hash', async () => {
    expect(await hashPassword('same-password-123')).not.toBe(await hashPassword('same-password-123'));
  });

  it('still verifies old-parameter hashes and flags them for rehash', async () => {
    const old = legacyHash('legacy-password-1');
    expect(await verifyPassword('legacy-password-1', old)).toBe(true);
    expect(needsRehash(old)).toBe(true);
  });

  it('rejects malformed or tampered hashes instead of throwing or burning memory', async () => {
    expect(await verifyPassword('x', 'plaintext')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$4294967296$8$1$AAAA$AAAA')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$16384$8$1$AAAA$')).toBe(false);
  });

  it('caps concurrent verifications', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    const a = withVerifySlot(() => gate), b = withVerifySlot(() => gate);
    expect(await withVerifySlot(async () => 'ran')).toBe(BUSY);
    release();
    await Promise.all([a, b]);
    expect(await withVerifySlot(async () => 'ran')).toBe('ran');
  });
});

describe('per-IP limiter', () => {
  it('blocks after 10 failures and forgets after the window', () => {
    resetIpLimiter();
    const t0 = 1_000_000;
    for (let i = 0; i < 9; i++) recordIpFailure('1.2.3.4', t0);
    expect(ipBlocked('1.2.3.4', t0)).toBe(false);
    recordIpFailure('1.2.3.4', t0);
    expect(ipBlocked('1.2.3.4', t0)).toBe(true);
    expect(ipBlocked('5.6.7.8', t0)).toBe(false);
    expect(ipBlocked('1.2.3.4', t0 + 16 * 60_000)).toBe(false);
  });
});

describe('API key comparison', () => {
  it('matches only the exact key', () => {
    expect(keyMatches('a'.repeat(40), 'a'.repeat(40))).toBe(true);
    expect(keyMatches('a'.repeat(39), 'a'.repeat(40))).toBe(false);
    expect(keyMatches('', 'a'.repeat(40))).toBe(false);
  });
});
