import { app } from './app';
import { env } from './config/env';
import { logger } from './utils/logger';

// Local-first: bind only to loopback by default; do not expose this unauthenticated on a network.
const server = app.listen(env.PORT, '127.0.0.1', () => {
  logger.info({ port: env.PORT, environment: env.NODE_ENV }, 'DigiMore Ads backend listening on localhost');
});

function shutdown(signal: string) {
  logger.info({ signal }, 'Shutting down');
  server.close(() => process.exit(0));
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
