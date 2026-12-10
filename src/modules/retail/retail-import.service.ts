import { createHash } from 'node:crypto';
import type { Db } from '../../db/tx';
import { withTx } from '../../db/tx';
import { extractModelCode } from '../products/model-code';
import { parseRetailCsv, parseRetailRecords, type RetailIssue, type RetailParseResult } from './retail-parser';
import { xlsxToRecords } from './xlsx';
import { classifyGrain, liveConflicts, type Grain } from './retail-segments';

/**
 * Retail upload flow (brief §12): parse → validate → preview (staged, not yet counted) → commit (versioned).
 * Only uploads with status success/warning feed KPIs.
 *
 * Each upload is tagged with its report type (day/week/month/quarter/year/custom, see retail-segments.ts). Files of
 * different types live side by side (August monthly + Q3 + year to date); only a newer file of the same type for
 * overlapping dates replaces the old one, and that needs replace=true. Readers never add overlapping files together.
 */

type Overlap = { id: number; range_from: string; range_to: string; file_name: string; grain: Grain };

export class RetailUploadConflict extends Error {
  constructor(public readonly overlapping: Overlap[]) {
    super('A report of the same type is already imported for these dates. Confirm replacement to supersede it.');
  }
}

export type UploadPreview = {
  uploadId: number;
  status: 'preview' | 'failure';
  fileName: string;
  range: { from: string; to: string } | null;
  /** Report type this file will be stored as. */
  grain: Grain | null;
  /** Amazon's own label from the file ("Month", "Quarter", "Custom"…). */
  reportLabel: string | null;
  rowsAccepted: number;
  rowsRejected: number;
  totals: RetailParseResult['totals'];
  newAsins: string[];
  unmappedAsins: Array<{ asin: string; title: string | null }>;
  /** Same-type files this import replaces (needs confirmation). */
  overlappingUploads: Overlap[];
  /** Other report types covering some of these dates: kept, never added together. */
  keptAlongside: Overlap[];
  duplicateOfUploadId: number | null;
  issues: RetailIssue[];
};

async function parseFile(fileName: string, buffer: Buffer): Promise<RetailParseResult> {
  const isZip = buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b; // "PK" → xlsx
  if (isZip || /\.xlsx$/i.test(fileName)) return parseRetailRecords(await xlsxToRecords(buffer));
  return parseRetailCsv(buffer.toString('utf8'));
}

/** File-level errors (no row number) fail the whole upload; row-level errors only reject those rows. */
function fileLevelErrors(r: RetailParseResult): RetailIssue[] {
  return r.issues.filter(i => i.level === 'error' && i.row === undefined);
}

export async function previewRetailUpload(db: Db, input: { fileName: string; buffer: Buffer; userId: number | null }): Promise<UploadPreview> {
  const sha = createHash('sha256').update(input.buffer).digest('hex');
  const parsed = await parseFile(input.fileName, input.buffer);
  const fatal = fileLevelErrors(parsed);
  const rowsRejected = parsed.issues.filter(i => i.level === 'error' && i.row !== undefined).length;
  const range = parsed.meta.range;
  const reportLabel = parsed.meta.raw['Reporting Range'] ?? null;
  const grain = range ? classifyGrain(reportLabel, range.from, range.to) : null;

  if (fatal.length || !range || !parsed.rows.length) {
    const res = await db.query(
      `INSERT INTO retail_uploads (file_name, file_sha256, range_from, range_to, status, rows_rejected, issues, meta, uploaded_by)
       VALUES ($1,$2,$3,$4,'failure',$5,$6::jsonb,$7::jsonb,$8) RETURNING id`,
      [input.fileName, sha, range?.from ?? '1970-01-01', range?.to ?? '1970-01-01', rowsRejected, JSON.stringify(parsed.issues), JSON.stringify(parsed.meta), input.userId]);
    return { uploadId: Number(res.rows[0].id), status: 'failure', fileName: input.fileName, range, grain, reportLabel, rowsAccepted: 0, rowsRejected, totals: parsed.totals, newAsins: [], unmappedAsins: [], overlappingUploads: [], keptAlongside: [], duplicateOfUploadId: null, issues: parsed.issues };
  }

  return withTx(db, async client => {
    const dup = await client.query(`SELECT id FROM retail_uploads WHERE file_sha256=$1 AND status IN ('success','warning') LIMIT 1`, [sha]);
    const upload = await client.query(
      `INSERT INTO retail_uploads (file_name, file_sha256, range_from, range_to, grain, status, rows_accepted, rows_rejected, total_ordered_revenue, total_ordered_units, issues, meta, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,'preview',$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12) RETURNING id`,
      [input.fileName, sha, range.from, range.to, grain, parsed.rows.length, rowsRejected, parsed.totals.orderedRevenue, parsed.totals.orderedUnits, JSON.stringify(parsed.issues), JSON.stringify(parsed.meta), input.userId]);
    const uploadId = Number(upload.rows[0].id);

    // Bulk insert staged rows via unnest (one round trip regardless of row count).
    const rows = parsed.rows;
    await client.query(
      `INSERT INTO fact_retail_period (upload_id, asin, range_from, range_to, ordered_revenue, ordered_units, shipped_units, customer_returns, product_title, brand)
       SELECT $1, a, $2, $3, rev, units, ship, ret, ttl, br
       FROM unnest($4::text[], $5::numeric[], $6::int[], $7::int[], $8::int[], $9::text[], $10::text[]) AS t(a, rev, units, ship, ret, ttl, br)`,
      [uploadId, range.from, range.to, rows.map(r => r.asin), rows.map(r => r.orderedRevenue), rows.map(r => r.orderedUnits),
       rows.map(r => r.shippedUnits), rows.map(r => r.customerReturns), rows.map(r => r.title), rows.map(r => r.brand)]);

    const known = await client.query(`SELECT asin, model_code FROM product_master WHERE asin = ANY($1::text[])`, [rows.map(r => r.asin)]);
    const knownMap = new Map(known.rows.map(r => [r.asin as string, r.model_code as string | null]));
    const newAsins = rows.filter(r => !knownMap.has(r.asin)).map(r => r.asin);
    const unmappedAsins = rows
      .filter(r => (knownMap.has(r.asin) ? knownMap.get(r.asin) === null : extractModelCode(r.title) === null))
      .map(r => ({ asin: r.asin, title: r.title }));
    await client.query('UPDATE retail_uploads SET unmapped_asins=$1 WHERE id=$2', [unmappedAsins.length, uploadId]);

    const overlaps = await liveConflicts(client, { ...range, grain: grain! });
    return {
      uploadId, status: 'preview' as const, fileName: input.fileName, range, grain, reportLabel, rowsAccepted: rows.length, rowsRejected,
      totals: parsed.totals, newAsins, unmappedAsins,
      overlappingUploads: overlaps.replaced,
      keptAlongside: overlaps.alongside,
      duplicateOfUploadId: dup.rowCount ? Number(dup.rows[0].id) : null,
      issues: parsed.issues
    };
  });
}

export async function commitRetailUpload(db: Db, uploadId: number, opts: { replace: boolean; userId: number | null }) {
  return withTx(db, async client => {
    const found = await client.query(`SELECT * FROM retail_uploads WHERE id=$1 FOR UPDATE`, [uploadId]);
    if (!found.rowCount) throw new Error('Upload not found.');
    const u = found.rows[0];
    if (u.status !== 'preview') throw new Error(`Upload is ${u.status}; only previews can be committed.`);

    const from = String(u.range_from); // DATE is parsed as 'YYYY-MM-DD' (see db/database.ts)
    const to = String(u.range_to);
    const overlapping = (await liveConflicts(client, { from, to, grain: u.grain as Grain }, uploadId)).replaced;
    if (overlapping.length && !opts.replace) throw new RetailUploadConflict(overlapping);
    if (overlapping.length) {
      await client.query(`UPDATE retail_uploads SET status='superseded', superseded_by=$1 WHERE id = ANY($2::bigint[])`, [uploadId, overlapping.map(o => o.id)]);
    }

    // Product master: insert new ASINs with an auto-suggested model; refresh title/brand; never overwrite admin models.
    const staged = await client.query(`SELECT asin, product_title, brand FROM fact_retail_period WHERE upload_id=$1`, [uploadId]);
    const issues = (u.issues ?? []) as RetailIssue[];
    const rows = staged.rows as Array<{ asin: string; product_title: string | null; brand: string | null }>;
    await client.query(
      `INSERT INTO product_master (asin, title, brand, model_code, model_source)
       SELECT a, t, b, m, 'auto' FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS x(a, t, b, m)
       ON CONFLICT (asin) DO UPDATE SET title=COALESCE(EXCLUDED.title, product_master.title), brand=COALESCE(EXCLUDED.brand, product_master.brand),
         model_code = CASE WHEN product_master.model_source='admin' THEN product_master.model_code ELSE EXCLUDED.model_code END, updated_at=NOW()`,
      [rows.map(r => r.asin), rows.map(r => r.product_title), rows.map(r => r.brand), rows.map(r => extractModelCode(r.product_title))]);

    const hasWarnings = issues.some(i => i.level === 'warning') || u.rows_rejected > 0 || u.unmapped_asins > 0;
    const status = hasWarnings ? 'warning' : 'success';
    await client.query(`UPDATE retail_uploads SET status=$1, committed_at=NOW() WHERE id=$2`, [status, uploadId]);
    await client.query(`INSERT INTO audit_log (user_id, action, target, details) VALUES ($1,'retail_upload.commit',$2,$3::jsonb)`,
      [opts.userId, `retail_uploads:${uploadId}`, JSON.stringify({ range: { from, to }, grain: u.grain, superseded: overlapping.map(o => o.id) })]);
    return { uploadId, status, grain: u.grain as Grain, superseded: overlapping.map(o => o.id) };
  });
}

export async function discardRetailPreview(db: Db, uploadId: number): Promise<boolean> {
  const res = await db.query(`DELETE FROM retail_uploads WHERE id=$1 AND status='preview'`, [uploadId]);
  return (res.rowCount ?? 0) > 0;
}

export async function listRetailUploads(db: Db, limit = 50) {
  const res = await db.query(
    `SELECT id, file_name, range_from::text, range_to::text, grain, status, rows_accepted, rows_rejected, unmapped_asins,
            total_ordered_revenue::float8 AS total_ordered_revenue, total_ordered_units, superseded_by, created_at, committed_at
     FROM retail_uploads ORDER BY created_at DESC LIMIT $1`, [limit]);
  return res.rows;
}
