import type { Pool } from 'pg';
import { BudgetService } from '../ingestion/budget.service';
import { ReportIngestion, enqueueReports } from '../ingestion/report-ingestion.service';
import { SnapshotService } from '../ingestion/snapshot.service';
import { evaluateAlerts } from '../alerts/engine';
import { purgeExpiredSessions } from '../auth/session';
import { istDate, type JobSpec } from './scheduler';

export const RESTATEMENT_DAYS = 14; // attribution keeps restating for ~14 days

export function restatementWindow(now: Date, days = RESTATEMENT_DAYS) {
  const today = istDate(now);
  const end = new Date(`${today}T00:00:00Z`); end.setUTCDate(end.getUTCDate() - 1); // yesterday (IST, the account timezone)
  const start = new Date(end); start.setUTCDate(start.getUTCDate() - (days - 1));
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

export function buildJobs(pool: Pool, profileId: string): JobSpec[] {
  const reports = new ReportIngestion(pool);
  const snapshots = new SnapshotService(pool);
  const budget = new BudgetService(pool);
  return [
    // Requests queued reports and imports finished ones. Cheap when there's nothing to do.
    { name: 'reports:tick', everyMinutes: 2, run: async () => ({ requested: await reports.requestQueued(25), ...(await reports.pollAndImport(100)) }) },
    // Nightly: re-pull the trailing 14 days so late-attributed orders overwrite earlier numbers.
    { name: 'reports:restate', daily: { atIstHour: 3 }, run: async () => {
      const w = restatementWindow(new Date());
      return { ...w, ...(await enqueueReports(pool, { profileId, ...w, reason: 'restatement' })) };
    } },
    { name: 'budget:usage', everyMinutes: 30, run: () => budget.pollUsage(profileId) },
    { name: 'budget:recommendations', daily: { atIstHour: 10 }, run: async () => ({ saved: await budget.syncRecommendations(profileId, istDate(new Date())) }) },
    { name: 'snapshot:campaigns', everyMinutes: 60, run: async () => ({ campaigns: await snapshots.run(profileId, 'campaigns'), adGroups: await snapshots.run(profileId, 'adGroups') }) },
    // After snapshots/budget polls so delivery checks see fresh state; payment failures surface within the hour.
    { name: 'alerts:evaluate', everyMinutes: 60, run: async () => {
      const outcomes = await evaluateAlerts(pool, profileId, istDate(new Date()));
      const failed = outcomes.filter(o => o.error);
      if (failed.length) throw new Error(`rules failed: ${failed.map(f => `${f.rule}: ${f.error}`).join('; ')}`);
      return outcomes.map(o => `${o.rule}:${o.detected}/+${o.opened}/-${o.autoClosed}`).join(' ');
    } },
    { name: 'sessions:purge', daily: { atIstHour: 4 }, run: async () => ({ purged: await purgeExpiredSessions(pool) }) },
    { name: 'snapshot:targets', everyMinutes: 240, run: async () => ({ targets: await snapshots.run(profileId, 'targets'), ads: await snapshots.run(profileId, 'ads') }) }
  ];
}
