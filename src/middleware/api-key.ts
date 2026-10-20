import type { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';

export function apiKeyGuard(req: Request, res: Response, next: NextFunction): void {
  if (!env.INTERNAL_API_KEY) {
    if (env.NODE_ENV === 'production') {
      res.status(503).json({ error: 'API key protection is not configured.' });
      return;
    }
    // Local-only development is allowed without a key. Bind the server to localhost.
    next();
    return;
  }
  const supplied = req.header('x-internal-api-key');
  if (!supplied || supplied !== env.INTERNAL_API_KEY) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}
