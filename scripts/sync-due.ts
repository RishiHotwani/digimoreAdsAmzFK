/**
 * Runs every due ingestion job once, then exits.  npm run sync:due
 * For hosts with no always-on process: .github/workflows/sync.yml runs this hourly. Locally, `npm run worker` is enough.
 */
import { env } from '../src/config/env';
import { getPool } from '../src/db/database';
import { buildJobs } from '../src/modules/scheduler/jobs';
import { Scheduler } from '../src/modules/scheduler/scheduler';
import { logger } from '../src/utils/logger';

async function main() {
  const profileId = env.AMAZON_ADS_PROFILE_DIGIMORE;
  if (!profileId) throw new Error('AMAZON_ADS_PROFILE_DIGIMORE is not set');
  const pool = getPool({ max: 10 });
  try {
    const { ran, failed } = await new Scheduler(pool, profileId, buildJobs(pool, profileId)).runDue();
    logger.info({ ran, failed }, 'sync pass finished');
    if (failed.length) process.exitCode = 1; // shows the run as failed, so GitHub emails about it
  } finally {
    await pool.end();
  }
}

main().catch(err => { logger.error({ err: err instanceof Error ? err.message : err }, 'sync pass failed'); process.exitCode = 1; });
