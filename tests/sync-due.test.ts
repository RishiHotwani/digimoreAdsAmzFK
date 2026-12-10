import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { Scheduler, type JobSpec } from '../src/modules/scheduler/scheduler';

const now = new Date('2026-12-07T10:00:00Z');
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

/** Just enough of pg.Pool for the scheduler: job state, the advisory lock, and status writes. */
function fakePool(state: Array<{ source: string; last_success_at: Date | null }> = []): Pool {
  const query = vi.fn(async (sql: string) => {
    if (sql.startsWith('SELECT source')) return { rows: state.map(s => ({ last_attempt_at: s.last_success_at, last_error: null, ...s })) };
    if (sql.includes('pg_try_advisory_lock')) return { rows: [{ ok: true }] };
    return { rows: [] };
  });
  return { query, connect: async () => ({ query, release: () => undefined }) } as unknown as Pool;
}

describe('runDue (one pass, for an external cron)', () => {
  it('runs due jobs one at a time, in listed order, and waits for each', async () => {
    const events: string[] = [];
    const job = (name: string): JobSpec => ({ name, everyMinutes: 60, run: async () => {
      events.push(`start ${name}`); await new Promise(r => setTimeout(r, 5)); events.push(`end ${name}`);
    } });
    const result = await new Scheduler(fakePool(), 'p', [job('a'), job('b'), job('c')]).runDue(now);
    expect(events).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    expect(result).toEqual({ ran: ['a', 'b', 'c'], failed: [] });
  });

  it('carries on after a failing job and reports it', async () => {
    const jobs: JobSpec[] = [
      { name: 'bad', everyMinutes: 60, run: async () => { throw new Error('boom'); } },
      { name: 'good', everyMinutes: 60, run: async () => 'ok' }
    ];
    expect(await new Scheduler(fakePool(), 'p', jobs).runDue(now)).toEqual({ ran: ['bad', 'good'], failed: ['bad'] });
  });

  it('counts an hourly job as due when the cron fires a few minutes early, but not a recent one', async () => {
    const hourly = (name: string): JobSpec => ({ name, everyMinutes: 60, run: async () => 'ok' });
    const pool = fakePool([{ source: 'job:nearly', last_success_at: minutesAgo(52) }, { source: 'job:recent', last_success_at: minutesAgo(20) }]);
    expect((await new Scheduler(pool, 'p', [hourly('nearly'), hourly('recent')]).runDue(now)).ran).toEqual(['nearly']);
  });
});
