import { gunzipSync } from 'node:zlib';
import type { Db } from '../../db/tx';
import { withTx } from '../../db/tx';
import { AmazonAdsClient } from '../../integrations/amazon-ads/ads-client';
import { AmazonAdsError } from '../../integrations/amazon-ads/errors';
import { parseJsonSafeIds } from '../../integrations/amazon-ads/safe-json';
import { logger } from '../../utils/logger';
import { REPORT_DEFS, TABLES_WITH_AD_PRODUCT, buildCreateReportBody, dedupeByKey, type FactTable, type ReportDef } from './report-definitions';

/**
 * Async v3 report pipeline backed by the report_jobs table:
 *   enqueue (≤31-day chunks) → request (POST /reporting/reports) → poll → download → replace-import.
 * Import replaces the job's whole date range for that ad product in one transaction, so restated days overwrite
 * cleanly and rows that disappear on restatement are removed. Safe to run repeatedly (cron-driven).
 */

const MAX_DAYS_PER_REPORT = 31;
const INSERT_CHUNK = 2000;

const PRIMARY_KEYS: Record<FactTable, string[]> = {
  fact_campaign_daily: ['profile_id', 'date', 'ad_product', 'campaign_id'],
  fact_placement_daily: ['profile_id', 'date', 'campaign_id', 'placement'],
  fact_target_daily: ['profile_id', 'date', 'ad_product', 'campaign_id', 'ad_group_id', 'target_id'],
  fact_search_term_daily: ['profile_id', 'date', 'ad_product', 'campaign_id', 'ad_group_id', 'target_id', 'search_term'],
  fact_adv_product_daily: ['profile_id', 'date', 'ad_product', 'campaign_id', 'ad_group_id', 'ad_id'],
  fact_purchased_product_daily: ['profile_id', 'date', 'campaign_id', 'ad_group_id', 'target_id', 'advertised_asin', 'purchased_asin']
};
const SUM_COLS = ['impressions', 'clicks', 'cost', 'purchases', 'sales', 'units', 'purchases_same_sku', 'sales_same_sku', 'units_same_sku', 'purchases_incl_views', 'sales_incl_views', 'ntb_purchases', 'ntb_sales'];

export function splitRange(start: string, end: string, maxDays = MAX_DAYS_PER_REPORT): Array<{ start: string; end: string }> {
  const out: Array<{ start: string; end: string }> = [];
  let cur = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (cur <= last) {
    const chunkEnd = new Date(Math.min(last.getTime(), cur.getTime() + (maxDays - 1) * 86400_000));
    out.push({ start: cur.toISOString().slice(0, 10), end: chunkEnd.toISOString().slice(0, 10) });
    cur = new Date(chunkEnd.getTime() + 86400_000);
  }
  return out;
}

/**
 * Amazon's report retention differs by ad product (observed 2026-12-07: SP ≥90 days, SD 65, SB 60).
 * One day of margin keeps us clear of the UTC/IST boundary. The 400 handler in fail() self-corrects if Amazon changes these.
 */
export const RETENTION_DAYS: Record<'SP' | 'SB' | 'SD', number> = { SP: 95, SB: 60, SD: 65 };

export function clampToRetention(start: string, adProduct: 'SP' | 'SB' | 'SD', now = new Date()): string {
  const earliest = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (RETENTION_DAYS[adProduct] - 1) * 86400_000);
  const e = earliest.toISOString().slice(0, 10);
  return start < e ? e : start;
}

export async function enqueueReports(db: Db, opts: { profileId: string; start: string; end: string; reportKeys?: string[]; reason: string; maxDays?: number; now?: Date }) {
  const keys = opts.reportKeys ?? Object.keys(REPORT_DEFS);
  let created = 0;
  for (const key of keys) {
    if (!REPORT_DEFS[key]) throw new Error(`Unknown report key ${key}`);
    const start = clampToRetention(opts.start, REPORT_DEFS[key].adProduct, opts.now);
    if (start > opts.end) continue; // whole range is beyond Amazon's retention for this ad product
    for (const chunk of splitRange(start, opts.end, opts.maxDays)) {
      const res = await db.query(
        `INSERT INTO report_jobs (profile_id, report_key, start_date, end_date, reason) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (profile_id, report_key, start_date, end_date) WHERE status IN ('queued','requested','completed') DO NOTHING`,
        [opts.profileId, key, chunk.start, chunk.end, opts.reason]);
      created += res.rowCount ?? 0;
    }
  }
  return { created };
}

type StatusResponse = { reportId?: string; status?: string; url?: string; failureReason?: string };

const MAX_REQUEST_ATTEMPTS = 3;
const STUCK_AFTER_MS = 3 * 60 * 60_000; // Amazon normally finishes within minutes; hours means stuck

export class ReportIngestion {
  constructor(private readonly db: Db, private readonly client = new AmazonAdsClient()) {}

  /** Requests queued jobs from Amazon (bounded per run to respect rate limits). */
  async requestQueued(limit = 20): Promise<number> {
    const jobs = (await this.db.query(`SELECT * FROM report_jobs WHERE status='queued' ORDER BY start_date DESC, id LIMIT $1`, [limit])).rows;
    let requested = 0;
    for (const job of jobs) {
      const def = REPORT_DEFS[job.report_key];
      try {
        const created = await this.client.request<StatusResponse>('/reporting/reports', {
          method: 'POST', profileId: job.profile_id, body: buildCreateReportBody(def, iso(job.start_date), iso(job.end_date)),
          headers: { 'Content-Type': 'application/vnd.createasyncreportrequest.v3+json', Accept: 'application/vnd.createasyncreportresponse.v3+json' }
        });
        await this.mark(job.id, { status: 'requested', amazon_report_id: created.reportId ?? null });
        requested++;
      } catch (err) {
        // 425 = identical request already in progress; Amazon returns its id in the message.
        const dupId = err instanceof AmazonAdsError && err.statusCode === 425 ? JSON.stringify(err.responseBody).match(/[0-9a-f]{8}-[0-9a-f-]{27}/)?.[0] : undefined;
        if (dupId) { await this.mark(job.id, { status: 'requested', amazon_report_id: dupId }); requested++; continue; }
        await this.fail(job, err);
      }
    }
    return requested;
  }

  /** Polls requested jobs; imports the completed ones. */
  async pollAndImport(limit = 50): Promise<{ imported: number; pending: number; failed: number }> {
    const jobs = (await this.db.query(`SELECT * FROM report_jobs WHERE status IN ('requested','completed') ORDER BY updated_at LIMIT $1`, [limit])).rows;
    let imported = 0, pending = 0, failed = 0;
    for (const job of jobs) {
      try {
        const st = await this.client.request<StatusResponse>(`/reporting/reports/${encodeURIComponent(job.amazon_report_id)}`, {
          profileId: job.profile_id, headers: { Accept: 'application/vnd.getasyncreportresponse.v3+json' }
        });
        if (st.status === 'FAILED') { await this.fail(job, new Error(st.failureReason ?? 'Amazon report FAILED')); failed++; continue; }
        if (st.status !== 'COMPLETED' || !st.url) {
          const ageMs = job.requested_at ? Date.now() - new Date(job.requested_at).getTime() : 0;
          if (ageMs > STUCK_AFTER_MS) { await this.fail(job, new Error(`Amazon report still ${st.status} after ${Math.round(ageMs / 60_000)} min`)); failed++; continue; }
          await this.mark(job.id, {}); pending++; continue;
        }
        const rows = await this.download(st.url);
        const n = await this.importRows(job, REPORT_DEFS[job.report_key], rows);
        imported++;
        logger.info({ job: job.id, report: job.report_key, start: iso(job.start_date), end: iso(job.end_date), rows: n }, 'report imported');
      } catch (err) {
        await this.fail(job, err); failed++;
      }
    }
    return { imported, pending, failed };
  }

  private async download(url: string): Promise<Record<string, unknown>[]> {
    // Pre-signed S3 URL: must NOT carry Ads API credentials.
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Report download failed (HTTP ${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    let raw: Buffer;
    try { raw = gunzipSync(buf); } catch { raw = buf; }
    const text = raw.toString('utf8').trim();
    if (!text) return [];
    const parsed = parseJsonSafeIds<unknown>(text);
    return (Array.isArray(parsed) ? parsed : [parsed]) as Record<string, unknown>[];
  }

  async importRows(job: { id: number | string; profile_id: string; start_date: string | Date; end_date: string | Date }, def: ReportDef, raw: Record<string, unknown>[]): Promise<number> {
    const normalised = raw.map(r => def.normalise(r, job.profile_id));
    const bad = normalised.filter(r => PRIMARY_KEYS[def.table].some(k => r[k] === null || r[k] === undefined));
    if (bad.length) throw new Error(`${bad.length} ${def.key} rows lack key fields (e.g. ${JSON.stringify(bad[0]).slice(0, 200)})`);
    const rows = dedupeByKey(normalised, PRIMARY_KEYS[def.table], SUM_COLS.filter(c => def.tableColumns.includes(c)));
    const start = iso(job.start_date), end = iso(job.end_date);

    await withTx(this.db, async tx => {
      const scope = TABLES_WITH_AD_PRODUCT.has(def.table) ? ' AND ad_product=$4' : '';
      const params: unknown[] = [job.profile_id, start, end];
      if (scope) params.push(def.adProduct);
      await tx.query(`DELETE FROM ${def.table} WHERE profile_id=$1 AND date BETWEEN $2 AND $3${scope}`, params);
      const cols = def.tableColumns.join(', ');
      for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        await tx.query(
          `INSERT INTO ${def.table} (${cols}) SELECT ${cols} FROM json_populate_recordset(NULL::${def.table}, $1::json)`,
          [JSON.stringify(rows.slice(i, i + INSERT_CHUNK))]);
      }
      await tx.query(`UPDATE report_jobs SET status='imported', rows_imported=$1, imported_at=NOW(), updated_at=NOW(), error=NULL WHERE id=$2`, [rows.length, job.id]);
      await tx.query(
        `INSERT INTO sync_status (profile_id, source, last_success_at, last_attempt_at, details) VALUES ($1,'reports',NOW(),NOW(),$2::jsonb)
         ON CONFLICT (profile_id, source) DO UPDATE SET last_success_at=NOW(), last_attempt_at=NOW(), last_error=NULL,
           details = sync_status.details || EXCLUDED.details`,
        [job.profile_id, JSON.stringify({ [def.key]: { through: end, at: new Date().toISOString() } })]);
    });
    return rows.length;
  }

  /** status='requested' counts as one request attempt; plain polls only touch updated_at. */
  private async mark(id: number | string, fields: { status?: string; amazon_report_id?: string | null }) {
    await this.db.query(
      `UPDATE report_jobs SET status=COALESCE($2, status), amazon_report_id=COALESCE($3, amazon_report_id),
         attempts = attempts + CASE WHEN $2 = 'requested' THEN 1 ELSE 0 END,
         requested_at = CASE WHEN $2 = 'requested' THEN NOW() ELSE requested_at END, updated_at=NOW() WHERE id=$1`,
      [id, fields.status ?? null, fields.amazon_report_id ?? null]);
  }

  private async fail(job: { id: number | string; profile_id: string; report_key: string; attempts: number }, err: unknown) {
    const message = err instanceof AmazonAdsError ? `${err.message} ${JSON.stringify(err.responseBody ?? '').slice(0, 500)}` : err instanceof Error ? err.message : String(err);
    // Retention boundary: Amazon names the earliest allowed date. Narrow the job and requeue (not a real failure).
    const retentionStart = message.match(/retention start date \(?(\d{4}-\d{2}-\d{2})\)?/)?.[1];
    if (retentionStart && err instanceof AmazonAdsError && err.statusCode === 400) {
      const j = job as typeof job & { end_date: string | Date };
      if (retentionStart <= iso(j.end_date)) {
        const moved = await this.db.query(
          `UPDATE report_jobs SET start_date=$2, status='queued', amazon_report_id=NULL, error=$3, updated_at=NOW() WHERE id=$1`,
          [job.id, retentionStart, `start moved to ${retentionStart} (Amazon retention)`]).then(() => true).catch(() => false); // unique clash → fall through
        if (moved) { logger.info({ job: job.id, report: job.report_key, retentionStart }, 'report job narrowed to retention window'); return; }
      } else {
        await this.db.query(`UPDATE report_jobs SET status='failed', error=$2, updated_at=NOW() WHERE id=$1`, [job.id, `Range is older than Amazon retention (${retentionStart}); not retrievable`]);
        return;
      }
    }
    // Transient failures go back to the queue a few times before being marked failed.
    const retry = job.attempts < MAX_REQUEST_ATTEMPTS;
    await this.db.query(`UPDATE report_jobs SET status=$2, error=$3, attempts = attempts + CASE WHEN status = 'queued' THEN 1 ELSE 0 END, amazon_report_id=CASE WHEN $2='queued' THEN NULL ELSE amazon_report_id END, updated_at=NOW() WHERE id=$1`,
      [job.id, retry ? 'queued' : 'failed', message]);
    await this.db.query(
      `INSERT INTO sync_status (profile_id, source, last_attempt_at, last_error) VALUES ($1,'reports',NOW(),$2)
       ON CONFLICT (profile_id, source) DO UPDATE SET last_attempt_at=NOW(), last_error=EXCLUDED.last_error`,
      [job.profile_id, `${job.report_key}: ${message}`.slice(0, 1000)]);
    logger.warn({ job: job.id, report: job.report_key, retry, message }, 'report job failed');
  }
}

function iso(d: string | Date): string {
  return d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10);
}
