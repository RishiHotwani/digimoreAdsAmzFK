import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { ipBlocked, recordIpFailure } from '../modules/auth/ip-limiter';

const sha256 = (s: string) => createHash('sha256').update(s).digest();
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** Compares fixed-length digests so the check takes the same time however much of the key a guess gets right. */
export function keyMatches(supplied: string, expected: string): boolean {
  return timingSafeEqual(sha256(supplied), sha256(expected));
}

/** Fail closed: without a configured key, only a development server reached from this machine is let through. */
export function apiKeyGuard(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip ?? 'unknown';
  if (!env.INTERNAL_API_KEY) {
    const local = env.NODE_ENV === 'development' && LOOPBACK.has(req.socket.remoteAddress ?? '');
    if (local) { next(); return; }
    res.status(503).json({ error: 'API key protection is not configured.' });
    return;
  }
  if (ipBlocked(ip)) { res.status(429).json({ error: 'Too many failed attempts. Try again later.' }); return; }
  const supplied = req.header('x-internal-api-key');
  if (!supplied || !keyMatches(supplied, env.INTERNAL_API_KEY)) {
    recordIpFailure(ip);
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}
