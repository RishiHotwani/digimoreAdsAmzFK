import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import pinoHttp from 'pino-http';
import { apiRouter } from './routes';
import { apiKeyGuard } from './middleware/api-key';
import { errorHandler } from './middleware/error-handler';
import { logger } from './utils/logger';
import { env } from './config/env';

export const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(cors({ origin: false })); // No browser frontend in this phase.
app.use(express.json({ limit: '1mb' }));
app.use(pinoHttp({ logger }));
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'digimore-ads-backend', databaseConfigured: Boolean(env.DATABASE_URL) }));
app.use('/api', apiKeyGuard, apiRouter);
app.use(errorHandler);
