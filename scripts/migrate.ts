/**
 * Applies migrations/*.sql in filename order, each in its own transaction, recording them in schema_migrations.
 * Refuses to continue if an already-applied file has been edited (checksum mismatch).
 *
 * Usage: npm run migrate            apply pending migrations
 *        npm run migrate -- --dry   list pending migrations without applying
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getPool } from '../src/db/database';

const dir = join(__dirname, '..', 'migrations');
const dry = process.argv.includes('--dry');

async function main() {
  const pool = getPool();
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename TEXT PRIMARY KEY, sha256 TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  const applied = new Map((await pool.query('SELECT filename, sha256 FROM schema_migrations')).rows.map(r => [r.filename as string, r.sha256 as string]));
  const files = readdirSync(dir).filter(f => /^\d+_.+\.sql$/.test(f)).sort();

  for (const file of files) {
    const sql = readFileSync(join(dir, file), 'utf8');
    const sha = createHash('sha256').update(sql).digest('hex');
    const prev = applied.get(file);
    if (prev) {
      if (prev !== sha) throw new Error(`${file} was edited after being applied. Add a new migration instead.`);
      continue;
    }
    if (dry) { console.log(`pending: ${file}`); continue; }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (filename, sha256) VALUES ($1, $2)', [file, sha]);
      await client.query('COMMIT');
      console.log(`applied: ${file}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`${file} failed and was rolled back: ${err instanceof Error ? err.message : err}`);
    } finally {
      client.release();
    }
  }
  console.log('migrations up to date');
  await pool.end();
}

main().catch(err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; });
