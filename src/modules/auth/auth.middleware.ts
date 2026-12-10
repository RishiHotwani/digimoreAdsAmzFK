import type { NextFunction, Request, Response } from 'express';
import { getPool } from '../../db/database';
import { parseCookies, resolveSession, SESSION_COOKIE, type Role, type SessionUser } from './session';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { user?: SessionUser; sessionToken?: string } }
}

/** Loads the session user when a valid cookie is present; never rejects. */
export async function loadSession(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (token) {
      const user = await resolveSession(getPool(), token);
      if (user) { req.user = user; req.sessionToken = token; }
    }
    next();
  } catch (err) { next(err); }
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.user) { res.status(401).json({ error: 'Not signed in' }); return; }
  next();
}

export const requireRole = (...roles: Role[]) => (req: Request, res: Response, next: NextFunction) => {
  if (!req.user) { res.status(401).json({ error: 'Not signed in' }); return; }
  if (!roles.includes(req.user.role)) { res.status(403).json({ error: 'Not allowed for your role' }); return; }
  next();
};

/**
 * CSRF defence in depth (the cookie is already SameSite=Strict): state-changing requests must come from our own origin.
 * Browsers always send Origin on cross-site POST/PUT/PATCH/DELETE.
 */
export const sameOriginOnly = (allowedOrigins: string[]) => (req: Request, res: Response, next: NextFunction) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin) {
    const host = req.headers.host;
    const ok = allowedOrigins.includes(origin) || (host !== undefined && (origin === `http://${host}` || origin === `https://${host}`));
    if (!ok) { res.status(403).json({ error: 'Cross-origin request rejected' }); return; }
  }
  next();
};
