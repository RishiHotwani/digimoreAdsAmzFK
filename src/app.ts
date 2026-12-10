import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import pinoHttp from 'pino-http';
import { apiRouter } from './routes';
import { v1Router } from './routes/v1';
import { sameOriginOnly } from './modules/auth/auth.middleware';
import { apiKeyGuard } from './middleware/api-key';
import { errorHandler } from './middleware/error-handler';
import { logger } from './utils/logger';
import { env } from './config/env';

export const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(cors({ origin: false })); // The SPA is served from the same origin (Vite proxies /api in development).
// On Vercel the visitor's address arrives from its proxy (one hop); locally only a proxy on this machine is trusted.
app.set('trust proxy', process.env.VERCEL ? 1 : 'loopback');
app.use(express.json({ limit: '1mb' }));
app.use(pinoHttp({ logger }));
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'digimore-ads-backend', databaseConfigured: Boolean(env.DATABASE_URL) }));
app.use('/api/v1', sameOriginOnly(env.APP_ORIGINS), v1Router);
app.use('/api', apiKeyGuard, apiRouter); // service/legacy routes (internal API key)
app.use(errorHandler);
