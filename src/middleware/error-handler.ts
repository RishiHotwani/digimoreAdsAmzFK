import type { Request, Response, NextFunction } from 'express';
import { AmazonAdsError } from '../integrations/amazon-ads/errors';
import { logger } from '../utils/logger';

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof AmazonAdsError) {
    logger.warn({ statusCode: err.statusCode, message: err.message }, 'Amazon Ads request error');
    res.status(err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? 502 : 502).json({
      error: err.message,
      upstreamStatus: err.statusCode
    });
    return;
  }
  logger.error({ err }, 'Unhandled request error');
  res.status(500).json({ error: 'Internal server error' });
}
