import type { Pool, PoolClient } from 'pg';
import { createHash } from 'node:crypto';
import { logger } from '../../utils/logger';

/**
 * Minimal Postgres-backed scheduler (no extra infrastructure).
 * - "Last success" per job is persisted in sync_status(source='job:<name>'), so restarts don't re-run or skip work.
 * - A session advisory lock per job prevents overlap across processes (two servers, or server + CLI).
 * - Interval jobs run when `now - lastSuccess >= everyMinutes`; daily jobs run once per IST day after `atIstHour`.
 * - A failing job is retried on the next tick after a short back-off, never in a tight loop.
 */

export type JobSpec = {
  name: string;
  everyMinutes?: number;
  daily?: { atIstHour: number };
  run: () => Promise<unknown>;
};

const IST_OFFSET_MS = 330 * 60_000;
export const istDate = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
const istHour = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).getUTCHours();
const FAILURE_BACKOFF_MS = 10 * 60_000;
const CRON_SLACK_MS = 15 * 60_000; // an external cron fires late or early by minutes, not seconds

export function isDue(job: Pick<JobSpec, 'everyMinutes' | 'daily'>, lastSuccess: Date | null, lastAttempt: Date | null, lastFailed: boolean, now: Date, slackMs = 30_000): boolean {
  if (lastFailed && lastAttempt && now.getTime() - lastAttempt.getTime() < FAILURE_BACKOFF_MS) return false;
  if (job.daily) {
    if (istHour(now) < job.daily.atIstHour) return false;
    return !lastSuccess || istDate(lastSuccess) < istDate(now);
  }
  if (job.everyMinutes) return !lastSuccess || now.getTime() - lastSuccess.getTime() >= job.everyMinutes * 60_000 - slackMs; // slack for tick jitter
  return false;
}

const lockKey = (name: string) => createHash('sha1').update(`digimore-job:${name}`).digest().readInt32BE(0);

export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = new Set<string>();
  private stopped = false;

  constructor(private readonly pool: Pool, private readonly profileId: string, private readonly jobs: JobSpec[],
    private readonly opts: { tickMs?: number; maxConcurrent?: number } = {}) {}

  private get tickMs() { return this.opts.tickMs ?? 60_000; }
  /** Each running job holds one connection for its lock and needs more for its own work; cap concurrency well below pool size. */
  private get maxConcurrent() { return this.opts.maxConcurrent ?? 2; }

  start() {
    logger.info({ jobs: this.jobs.map(j => j.name) }, 'scheduler started');
    const loop = async () => {
      if (this.stopped) return;
      await this.tick().catch(err => logger.error({ err }, 'scheduler tick failed'));
      if (!this.stopped) this.timer = setTimeout(loop, this.tickMs);
    };
    this.timer = setTimeout(loop, 5_000);
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    while (this.running.size) await new Promise(r => setTimeout(r, 500)); // let in-flight jobs finish
  }

  async tick(now = new Date()) {
    for (const job of await this.dueJobs(now)) {
      if (this.running.size >= this.maxConcurrent) break; // remaining due jobs run on a later tick (listed in priority order)
      if (this.running.has(job.name)) continue;
      void this.execute(job).catch(err => logger.error({ job: job.name, err }, 'job crashed')); // never an unhandled rejection
    }
  }

  /** One pass for an external cron (npm run sync:due): every due job, one after another, then return. */
  async runDue(now = new Date()): Promise<{ ran: string[]; failed: string[] }> {
    const ran: string[] = [], failed: string[] = [];
    for (const job of await this.dueJobs(now, CRON_SLACK_MS)) {
      ran.push(job.name);
      if (!(await this.execute(job))) failed.push(job.name);
    }
    return { ran, failed };
  }

  private async dueJobs(now: Date, slackMs?: number): Promise<JobSpec[]> {
    const r = await this.pool.query(`SELECT source, last_success_at, last_attempt_at, last_error FROM sync_status WHERE profile_id=$1 AND source LIKE 'job:%'`, [this.profileId]);
    const state = new Map(r.rows.map(x => [x.source as string, x]));
    return this.jobs.filter(job => {
      const s = state.get(`job:${job.name}`);
      return isDue(job, s?.last_success_at ?? null, s?.last_attempt_at ?? null, Boolean(s?.last_error), now, slackMs);
    });
  }

  /** Returns false when the job failed (the failure is also recorded in sync_status). */
  async execute(job: JobSpec): Promise<boolean> {
    this.running.add(job.name);
    const source = `job:${job.name}`;
    let client: PoolClient | null = null;
    let locked = false;
    const t0 = Date.now();
    try {
      client = await this.pool.connect();
      locked = (await client.query('SELECT pg_try_advisory_lock($1) AS ok', [lockKey(job.name)])).rows[0].ok;
      if (!locked) return true; // another process is running it
      await this.pool.query(
        `INSERT INTO sync_status (profile_id, source, last_attempt_at) VALUES ($1,$2,NOW())
         ON CONFLICT (profile_id, source) DO UPDATE SET last_attempt_at=NOW()`, [this.profileId, source]);
      const result = await job.run();
      await this.pool.query(
        `UPDATE sync_status SET last_success_at=NOW(), last_error=NULL, details=$3::jsonb WHERE profile_id=$1 AND source=$2`,
        [this.profileId, source, JSON.stringify({ ms: Date.now() - t0, result: result ?? null })]);
      logger.info({ job: job.name, ms: Date.now() - t0, result }, 'job succeeded');
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error({ job: job.name, err: msg }, 'job failed');
      await this.pool.query(
        `INSERT INTO sync_status (profile_id, source, last_attempt_at, last_error) VALUES ($1,$2,NOW(),$3)
         ON CONFLICT (profile_id, source) DO UPDATE SET last_attempt_at=NOW(), last_error=EXCLUDED.last_error`,
        [this.profileId, source, msg.slice(0, 2000)]).catch(e => logger.error({ err: e }, 'could not record job failure'));
      return false;
    } finally {
      if (client) {
        if (locked) await client.query('SELECT pg_advisory_unlock($1)', [lockKey(job.name)]).catch(() => undefined);
        client.release();
      }
      this.running.delete(job.name);
    }
  }
}
