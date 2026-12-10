import { Router, type Response } from 'express';
import { z } from 'zod';
import { env } from '../../config/env';
import { getPool } from '../../db/database';
import { logger } from '../../utils/logger';
import { lockIfExhausted, recordLoginSuccess, reserveLoginAttempt } from './account';
import { requireAuth } from './auth.middleware';
import { clearIpFailures, ipBlocked, recordIpFailure } from './ip-limiter';
import { BUSY, dummyHash, hashPassword, needsRehash, verifyPassword, withVerifySlot } from './password';
import { createSession, destroySession, SESSION_COOKIE, SESSION_TTL_MS } from './session';

export const authRouter = Router();

const loginSchema = z.object({ email: z.string().trim().toLowerCase().email().max(200), password: z.string().min(1).max(200) });

/**
 * One body for every failed sign-in (wrong password, unknown email, deactivated or locked account), so a caller
 * can't learn whether an account exists or is locked.
 */
export const LOGIN_FAILED_MESSAGE = 'Sign-in failed. After 5 failed attempts the account is locked until the administrator unlocks it.';

function setSessionCookie(res: Response, token: string) {
  res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: env.NODE_ENV === 'production', path: '/', maxAge: SESSION_TTL_MS });
}

authRouter.post('/login', async (req, res, next) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Email and password are required' }); return; }
    const { email, password } = parsed.data;
    const ip = req.ip ?? 'unknown';
    if (ipBlocked(ip)) { res.status(429).json({ error: 'Too many failed attempts from this network. Try again in 15 minutes.' }); return; }

    const db = getPool();
    // Take a verification slot first, so a busy server never spends an account attempt it then can't check.
    const result = await withVerifySlot(async () => {
      const u = await reserveLoginAttempt(db, email); // null: unknown, inactive, locked or out of attempts
      const ok = await verifyPassword(password, u?.passwordHash ?? (await dummyHash())); // same work either way
      return { u, ok: Boolean(u) && ok };
    });
    if (result === BUSY) { res.status(429).json({ error: 'Sign-in is busy. Please try again in a moment.' }); return; }
    const { u, ok } = result;

    if (!u || !ok) {
      recordIpFailure(ip);
      if (u) await lockIfExhausted(db, u, req.ip);
      await db.query(`INSERT INTO audit_log (user_id, action, target, details) VALUES ($1,'login_failed',$2,$3::jsonb)`, [u?.id ?? null, email, JSON.stringify({ ip: req.ip })]);
      res.status(401).json({ error: LOGIN_FAILED_MESSAGE });
      return;
    }
    clearIpFailures(ip);
    await recordLoginSuccess(db, u.id);
    if (needsRehash(u.passwordHash)) {
      // Upgrade old scrypt parameters while we briefly hold the plain password. Never block sign-in on this.
      try { await db.query('UPDATE users SET password_hash=$2 WHERE id=$1', [u.id, await hashPassword(password)]); }
      catch (err) { logger.warn({ err, userId: u.id }, 'Password rehash skipped'); }
    }
    const token = await createSession(db, u.id, { userAgent: req.get('user-agent'), ip: req.ip });
    await db.query(`INSERT INTO audit_log (user_id, action, details) VALUES ($1,'login',$2::jsonb)`, [u.id, JSON.stringify({ ip: req.ip })]);
    setSessionCookie(res, token);
    res.json({ user: { id: u.id, email: u.email, displayName: u.displayName, role: u.role } });
  } catch (err) { next(err); }
});

authRouter.post('/logout', async (req, res, next) => {
  try {
    if (req.sessionToken) await destroySession(getPool(), req.sessionToken);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.status(204).end();
  } catch (err) { next(err); }
});

authRouter.get('/me', requireAuth, (req, res) => { res.json({ user: req.user }); });
