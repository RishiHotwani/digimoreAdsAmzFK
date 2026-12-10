import { Pool, type PoolClient } from 'pg';

export type Db = Pool | PoolClient;

/**
 * Runs fn in a transaction. Given a Pool, it checks out a client and uses BEGIN/COMMIT.
 * Given a client (e.g. a test that already opened a transaction), it nests with a SAVEPOINT.
 */
export async function withTx<T>(db: Db, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  if (db instanceof Pool) {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
  await db.query('SAVEPOINT with_tx');
  try {
    const result = await fn(db);
    await db.query('RELEASE SAVEPOINT with_tx');
    return result;
  } catch (err) {
    await db.query('ROLLBACK TO SAVEPOINT with_tx');
    throw err;
  }
}
