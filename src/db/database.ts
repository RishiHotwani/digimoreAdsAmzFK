import { Pool } from 'pg';
import { env } from '../config/env';

let pool: Pool | undefined;
export function getPool(): Pool {
  if (!env.DATABASE_URL) throw new Error('PostgreSQL is not configured. Set DATABASE_URL in .env.');
  if (!pool) pool = new Pool({ connectionString: env.DATABASE_URL, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 });
  return pool;
}
export async function checkDatabase(): Promise<void> { await getPool().query('SELECT 1'); }
