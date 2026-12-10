import type { Db } from '../../db/tx';
import { logger } from '../../utils/logger';
import type { Role } from './session';

/**
 * Durable account lockout. After MAX_FAILED_LOGINS consecutive wrong passwords the account is locked until an
 * administrator runs `npm run user -- unlock --email ...` on the server. State lives in the users row, so it
 * survives restarts and applies no matter which IP (or how many IPs) the attempts come from.
 */
export const MAX_FAILED_LOGINS = 5;

export type LoginCandidate = { id: number; email: string; displayName: string; role: Role; passwordHash: string; failedCount: number };

/**
 * Atomically spends one of the account's remaining attempts *before* the password is checked, and returns the row
 * only if an attempt was available. Because the check and the increment are one UPDATE, any number of parallel
 * requests can get at most MAX_FAILED_LOGINS password checks against an account between successful logins.
 * Returns null for unknown, inactive or locked accounts alike.
 */
export async function reserveLoginAttempt(db: Db, email: string): Promise<LoginCandidate | null> {
  const r = await db.query(
    `UPDATE users SET failed_login_count = failed_login_count + 1
      WHERE email = $1 AND is_active AND locked_at IS NULL AND failed_login_count < $2
      RETURNING id, email, display_name, role, password_hash, failed_login_count`, [email, MAX_FAILED_LOGINS]);
  const u = r.rows[0];
  return u ? { id: Number(u.id), email: u.email, displayName: u.display_name, role: u.role, passwordHash: u.password_hash, failedCount: Number(u.failed_login_count) } : null;
}

export async function recordLoginSuccess(db: Db, userId: number): Promise<void> {
  await db.query('UPDATE users SET failed_login_count = 0, last_login_at = NOW() WHERE id = $1', [userId]);
}

/** After a wrong password: locks the account once its attempts are spent, and signs it out everywhere. */
export async function lockIfExhausted(db: Db, user: LoginCandidate, ip: string | undefined): Promise<boolean> {
  if (user.failedCount < MAX_FAILED_LOGINS) return false;
  const r = await db.query('UPDATE users SET locked_at = NOW() WHERE id = $1 AND locked_at IS NULL RETURNING id', [user.id]);
  if (!r.rowCount) return true; // a parallel request already locked it
  await db.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
  await db.query(`INSERT INTO audit_log (user_id, action, details) VALUES ($1,'account_locked',$2::jsonb)`,
    [user.id, JSON.stringify({ ip: ip ?? null, failedAttempts: user.failedCount })]);
  logger.warn({ userId: user.id, ip }, 'Account locked after repeated failed sign-ins');
  return true;
}

/** Admin-only (CLI): clears the lock and the failure count. Returns false when no such user exists. */
export async function unlockUser(db: Db, email: string, via = 'cli'): Promise<boolean> {
  const r = await db.query('UPDATE users SET failed_login_count = 0, locked_at = NULL WHERE email = $1 RETURNING id', [email]);
  if (!r.rowCount) return false;
  await db.query(`INSERT INTO audit_log (user_id, action, details) VALUES ($1,'account_unlocked',$2::jsonb)`, [r.rows[0].id, JSON.stringify({ via })]);
  return true;
}
