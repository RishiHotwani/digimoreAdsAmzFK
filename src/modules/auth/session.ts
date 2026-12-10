import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../../db/tx';

export type Role = 'director' | 'ads_manager';
export type SessionUser = { id: number; email: string; displayName: string; role: Role };

export const SESSION_COOKIE = 'dm_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60_000;   // absolute lifetime
export const SESSION_IDLE_MS = 12 * 60 * 60_000;      // expires after 12h without activity

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createSession(db: Db, userId: number, meta: { userAgent?: string; ip?: string }): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, user_agent, ip) VALUES ($1,$2,NOW() + ($3 || ' milliseconds')::interval,$4,$5)`,
    [sha256(token), userId, String(SESSION_TTL_MS), meta.userAgent?.slice(0, 300) ?? null, meta.ip ?? null]);
  return token;
}

/** Returns the user for a valid, unexpired, non-idle session on an active account, and refreshes last_seen_at. */
export async function resolveSession(db: Db, token: string): Promise<SessionUser | null> {
  const r = await db.query(
    `UPDATE sessions s SET last_seen_at = NOW()
       FROM users u
      WHERE s.token_hash = $1 AND u.id = s.user_id AND u.is_active
        AND s.expires_at > NOW() AND s.last_seen_at > NOW() - ($2 || ' milliseconds')::interval
      RETURNING u.id, u.email, u.display_name, u.role`, [sha256(token), String(SESSION_IDLE_MS)]);
  const u = r.rows[0];
  return u ? { id: Number(u.id), email: u.email, displayName: u.display_name, role: u.role } : null;
}

export async function destroySession(db: Db, token: string) {
  await db.query('DELETE FROM sessions WHERE token_hash=$1', [sha256(token)]);
}

export async function purgeExpiredSessions(db: Db) {
  const r = await db.query(`DELETE FROM sessions WHERE expires_at < NOW() OR last_seen_at < NOW() - ($1 || ' milliseconds')::interval`, [String(SESSION_IDLE_MS)]);
  return r.rowCount ?? 0;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed */ }
  }
  return out;
}
