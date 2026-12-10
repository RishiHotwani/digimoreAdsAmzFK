/**
 * Snapshot + change-detection CLI (the scheduler calls the same service).
 *   npm run sync:snapshots -- [campaigns,adGroups,targets,ads] [--profile <id>]
 */
import { env } from '../src/config/env';
import { getPool } from '../src/db/database';
import { SnapshotService, type ExportKind } from '../src/modules/ingestion/snapshot.service';

const args = process.argv.slice(2);
const kinds = (args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--profile') ?? 'campaigns,adGroups,targets,ads').split(',') as ExportKind[];
const pIdx = args.indexOf('--profile');
const profileId = pIdx >= 0 ? args[pIdx + 1] : env.AMAZON_ADS_PROFILE_DIGIMORE;

(async () => {
  if (!profileId) throw new Error('No profile configured');
  const svc = new SnapshotService(getPool());
  for (const kind of kinds) {
    const t0 = Date.now();
    const r = await svc.run(profileId, kind);
    console.log(`${kind}: ${r.entities} entities, ${r.changes} changes${r.baseline ? ' (baseline)' : ''} in ${Math.round((Date.now() - t0) / 1000)}s`);
  }
  await getPool().end();
})().catch(err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; });
