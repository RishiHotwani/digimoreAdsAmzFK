import { Pool, types } from 'pg';
import { env } from '../config/env';
import { logger } from '../utils/logger';

// Return DATE columns as 'YYYY-MM-DD' strings. The default parses them as local-midnight JS Dates, which shifts
// them a day back when serialised with toISOString() in IST (UTC+05:30).
types.setTypeParser(1082, (v: string) => v);

let pool: Pool | undefined;
/** The first caller may size the pool (the worker needs more connections than the API). */
export function getPool(opts: { max?: number } = {}): Pool {
  if (!env.DATABASE_URL) throw new Error('PostgreSQL is not configured. Set DATABASE_URL in .env.');
  if (!pool) {
    pool = new Pool({ connectionString: env.DATABASE_URL, max: opts.max ?? env.DB_POOL_MAX, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 });
    // Hosted databases close idle connections; without a listener that error would crash the process.
    pool.on('error', err => logger.warn({ err: err.message }, 'idle database connection closed'));
  }
  return pool;
}
export async function checkDatabase(): Promise<void> { await getPool().query('SELECT 1'); }
