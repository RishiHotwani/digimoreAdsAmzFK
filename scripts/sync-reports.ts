/**
 * Report sync CLI (the scheduler calls the same service functions).
 *
 *   npm run sync:reports -- enqueue --from 2026-09-08 --to 2026-12-06 [--reason backfill] [--keys spCampaigns,sbCampaigns]
 *   npm run sync:reports -- run [--minutes 60]     request queued jobs and poll until nothing is pending
 *   npm run sync:reports -- status
 */
import { env } from '../src/config/env';
import { getPool } from '../src/db/database';
import { ReportIngestion, enqueueReports } from '../src/modules/ingestion/report-ingestion.service';

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const profileId = opt('profile') ?? env.AMAZON_ADS_PROFILE_DIGIMORE;

async function status() {
  const r = await getPool().query(`SELECT status, COUNT(*)::int n FROM report_jobs WHERE profile_id=$1 GROUP BY status ORDER BY status`, [profileId]);
  console.log(Object.fromEntries(r.rows.map(x => [x.status, x.n])));
  const f = await getPool().query(`SELECT report_key, start_date, end_date, error FROM report_jobs WHERE profile_id=$1 AND status='failed' ORDER BY id DESC LIMIT 5`, [profileId]);
  for (const x of f.rows) console.log('failed', x.report_key, x.start_date, x.end_date, String(x.error).slice(0, 200));
}

async function main() {
  if (!profileId) throw new Error('No profile: set AMAZON_ADS_PROFILE_DIGIMORE or pass --profile');
  const db = getPool();
  if (cmd === 'enqueue') {
    const from = opt('from'), to = opt('to');
    if (!from || !to) throw new Error('--from and --to are required');
    const r = await enqueueReports(db, { profileId, start: from, end: to, reason: opt('reason') ?? 'manual', reportKeys: opt('keys')?.split(',') });
    console.log(`queued ${r.created} job(s)`);
  } else if (cmd === 'run') {
    const ing = new ReportIngestion(db);
    const deadline = Date.now() + Number(opt('minutes') ?? 60) * 60_000;
    for (;;) {
      const requested = await ing.requestQueued(25);
      const r = await ing.pollAndImport(100);
      const left = (await db.query(`SELECT COUNT(*)::int n FROM report_jobs WHERE profile_id=$1 AND status IN ('queued','requested','completed')`, [profileId])).rows[0].n;
      console.log(new Date().toISOString().slice(11, 19), `requested=${requested} imported=${r.imported} pending=${r.pending} failed=${r.failed} remaining=${left}`);
      if (!left || Date.now() > deadline) break;
      await new Promise(res => setTimeout(res, 30_000));
    }
  } else if (cmd !== 'status') {
    throw new Error(`Unknown command ${cmd}`);
  }
  await status();
  await db.end();
}

main().catch(err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; });
