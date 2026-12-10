import pino from 'pino';
import { env } from '../config/env';

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: ['req.headers.authorization', 'req.headers["x-internal-api-key"]', 'req.headers.cookie', 'res.headers["set-cookie"]', '*.password','*.client_secret', '*.refresh_token', '*.access_token'],
    censor: '[REDACTED]'
  }
});
