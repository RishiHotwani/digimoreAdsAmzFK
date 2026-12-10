/**
 * Background worker: runs all scheduled ingestion jobs.  npm run worker
 * Runs separately from the HTTP server so a slow export never blocks API requests.
 */
import { env } from '../src/config/env';
import { getPool } from '../src/db/database';
import { buildJobs } from '../src/modules/scheduler/jobs';
import { Scheduler } from '../src/modules/scheduler/scheduler';
import { logger } from '../src/utils/logger';

const profileId = env.AMAZON_ADS_PROFILE_DIGIMORE;
if (!profileId) throw new Error('AMAZON_ADS_PROFILE_DIGIMORE is not set');

const pool = getPool({ max: Math.max(env.DB_POOL_MAX, 10) }); // 2 concurrent jobs × (lock + work connections)
const scheduler = new Scheduler(pool, profileId, buildJobs(pool, profileId));
scheduler.start();

async function shutdown(signal: string) {
  logger.info({ signal }, 'worker stopping');
  await scheduler.stop();
  await pool.end();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
