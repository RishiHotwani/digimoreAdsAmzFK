import { Router } from 'express';
import { z } from 'zod';
import { gunzipSync } from 'node:zlib';
import { AmazonAdsClient } from '../../integrations/amazon-ads/ads-client';
import { getConfiguredProfileId } from '../../config/accounts';
import { getPool } from '../../db/database';

export const reportsRouter = Router();
const client = new AmazonAdsClient();
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const createSchema = z.object({
  reportType: z.enum(['spCampaigns', 'spAdvertisedProduct', 'spSearchTerm', 'spTargeting', 'spPurchasedProduct']),
  startDate: dateSchema,
  endDate: dateSchema,
  timeUnit: z.enum(['DAILY', 'SUMMARY']).default('DAILY')
}).refine(v => v.endDate >= v.startDate, { path: ['endDate'], message: 'endDate must be on or after startDate.' });

const reportConfigs: Record<string, { groupBy: string[]; columns: string[] }> = {
  spCampaigns: { groupBy: ['campaign'], columns: ['date','campaignId','campaignName','impressions','clicks','cost','purchases1d','purchases7d','purchases14d','purchases30d','sales1d','sales7d','sales14d','sales30d','unitsSoldClicks1d','unitsSoldClicks7d','unitsSoldClicks14d','unitsSoldClicks30d'] },
  spAdvertisedProduct: { groupBy: ['advertiser'], columns: ['date','campaignId','adGroupId','advertisedAsin','advertisedSku','impressions','clicks','cost','purchases1d','purchases7d','purchases14d','purchases30d','sales1d','sales7d','sales14d','sales30d','unitsSoldClicks1d','unitsSoldClicks7d','unitsSoldClicks14d','unitsSoldClicks30d'] },
  spSearchTerm: { groupBy: ['searchTerm'], columns: ['date','campaignId','adGroupId','keywordId','keyword','targeting','searchTerm','impressions','clicks','cost','purchases1d','purchases7d','purchases14d','purchases30d','sales1d','sales7d','sales14d','sales30d'] },
  spTargeting: { groupBy: ['targeting'], columns: ['date','campaignId','adGroupId','keywordId','targeting','matchType','impressions','clicks','cost','purchases1d','purchases7d','purchases14d','purchases30d','sales1d','sales7d','sales14d','sales30d'] },
  spPurchasedProduct: { groupBy: ['asin'], columns: ['date','campaignId','adGroupId','adKeywordStatus','keywordId','keyword','searchTerm','purchasedAsin','purchases1d','purchases7d','purchases14d','purchases30d','sales1d','sales7d','sales14d','sales30d','unitsSoldClicks1d','unitsSoldClicks7d','unitsSoldClicks14d','unitsSoldClicks30d'] }
};

function account(alias: string, res: import('express').Response): string | undefined {
  if (alias !== 'digimore' && alias !== 'digimore-llp') {
    res.status(400).json({ error: 'Unsupported account alias.', supportedAliases: ['digimore', 'digimore-llp'] }); return;
  }
  const profileId = getConfiguredProfileId(alias);
  if (!profileId) { res.status(400).json({ error: 'Account profile ID is not configured.', accountAlias: alias }); return; }
  return profileId;
}

reportsRouter.post('/:accountAlias', async (req, res, next) => {
  try {
    const profileId = account(req.params.accountAlias, res); if (!profileId) return;
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid report request.', details: parsed.error.flatten() }); return; }
    const { reportType, startDate, endDate, timeUnit } = parsed.data;
    const config = reportConfigs[reportType];
    const payload = { name: `DigiMore ${reportType} ${startDate} to ${endDate}`, startDate, endDate, configuration: { adProduct: 'SPONSORED_PRODUCTS', groupBy: config.groupBy, columns: config.columns, reportTypeId: reportType, timeUnit, format: 'GZIP_JSON' } };
    const created = await client.request<{ reportId?: string; status?: string }>('/reporting/reports', { method: 'POST', profileId, body: payload, headers: { 'Content-Type': 'application/vnd.createasyncreportrequest.v3+json', Accept: 'application/vnd.createasyncreportresponse.v3+json' } });
    if (!created.reportId) { res.status(502).json({ error: 'Amazon Ads did not return a reportId.', amazonResponse: created }); return; }
    const result = await getPool().query(`INSERT INTO ad_reports (account_alias, profile_id, amazon_report_id, report_type, start_date, end_date, time_unit, report_status, request_payload, amazon_status_payload) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb) RETURNING id, account_alias, amazon_report_id, report_type, start_date, end_date, time_unit, report_status, created_at`, [req.params.accountAlias, profileId, created.reportId, reportType, startDate, endDate, timeUnit, created.status ?? 'PENDING', JSON.stringify(payload), JSON.stringify(created)]);
    res.status(202).json({ report: result.rows[0], message: 'Report requested from Amazon. Poll its status using GET /api/reports/:accountAlias/:reportId.' });
  } catch (err) { next(err); }
});

reportsRouter.get('/:accountAlias', async (req, res, next) => {
  try {
    if (req.params.accountAlias !== 'digimore' && req.params.accountAlias !== 'digimore-llp') { res.status(400).json({ error: 'Unsupported account alias.' }); return; }
    const result = await getPool().query('SELECT id, account_alias, profile_id, amazon_report_id, report_type, start_date, end_date, time_unit, report_status, error_message, created_at, updated_at, downloaded_at FROM ad_reports WHERE account_alias=$1 ORDER BY created_at DESC LIMIT 100', [req.params.accountAlias]);
    res.json({ reports: result.rows });
  } catch (err) { next(err); }
});

reportsRouter.get('/:accountAlias/:reportId', async (req, res, next) => {
  try {
    const profileId = account(req.params.accountAlias, res); if (!profileId) return;
    const found = await getPool().query('SELECT * FROM ad_reports WHERE id=$1 AND account_alias=$2', [req.params.reportId, req.params.accountAlias]);
    if (!found.rowCount) { res.status(404).json({ error: 'Stored report not found.' }); return; }
    const report = found.rows[0];
    const status = await client.request<Record<string, unknown>>(`/reporting/reports/${encodeURIComponent(report.amazon_report_id)}`, { profileId, headers: { Accept: 'application/vnd.getasyncreportresponse.v3+json' } });
    const statusValue = String(status.status ?? 'UNKNOWN');
    const url = typeof status.url === 'string' ? status.url : null;
    await getPool().query('UPDATE ad_reports SET report_status=$1, amazon_status_payload=$2::jsonb, download_url=$3, url_expires_at=$4, updated_at=NOW() WHERE id=$5', [statusValue, JSON.stringify(status), url, status.urlExpiresAt ?? null, report.id]);
    res.json({ reportId: report.id, amazonReportId: report.amazon_report_id, status: statusValue, urlAvailable: Boolean(url), urlExpiresAt: status.urlExpiresAt ?? null, amazonResponse: status });
  } catch (err) { next(err); }
});

reportsRouter.post('/:accountAlias/:reportId/import', async (req, res, next) => {
  try {
    const profileId = account(req.params.accountAlias, res); if (!profileId) return;
    const found = await getPool().query('SELECT * FROM ad_reports WHERE id=$1 AND account_alias=$2', [req.params.reportId, req.params.accountAlias]);
    if (!found.rowCount) { res.status(404).json({ error: 'Stored report not found.' }); return; }
    const report = found.rows[0];
    const status = await client.request<Record<string, unknown>>(`/reporting/reports/${encodeURIComponent(report.amazon_report_id)}`, { profileId, headers: { Accept: 'application/vnd.getasyncreportresponse.v3+json' } });
    if (status.status !== 'COMPLETED' || typeof status.url !== 'string') {
      await getPool().query('UPDATE ad_reports SET report_status=$1, amazon_status_payload=$2::jsonb, updated_at=NOW() WHERE id=$3', [String(status.status ?? 'UNKNOWN'), JSON.stringify(status), report.id]);
      res.status(409).json({ error: 'Report is not ready to import yet.', status: status.status ?? 'UNKNOWN', amazonResponse: status }); return;
    }
    const download = await fetch(status.url);
    if (!download.ok) throw new Error(`Amazon report download failed (HTTP ${download.status}). Recheck status to get a fresh URL.`);
    const bytes = Buffer.from(await download.arrayBuffer());
    let raw: Buffer;
    try { raw = gunzipSync(bytes); } catch { raw = bytes; }
    const content = raw.toString('utf8').trim();
    let rows: unknown[];
    try {
      const parsed = JSON.parse(content) as unknown;
      rows = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      rows = content.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as unknown);
    }
    const pool = getPool();
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      await db.query('DELETE FROM ad_report_rows WHERE report_id=$1', [report.id]);
      for (let i = 0; i < rows.length; i++) {
        await db.query('INSERT INTO ad_report_rows (report_id,row_number,row_data) VALUES ($1,$2,$3::jsonb)', [report.id, i + 1, JSON.stringify(rows[i])]);
      }
      await db.query("UPDATE ad_reports SET report_status='IMPORTED', amazon_status_payload=$1::jsonb, download_url=$2, url_expires_at=$3, downloaded_at=NOW(), updated_at=NOW(), error_message=NULL WHERE id=$4", [JSON.stringify(status), status.url, status.urlExpiresAt ?? null, report.id]);
      await db.query('COMMIT');
    } catch (e) { await db.query('ROLLBACK'); throw e; } finally { db.release(); }
    res.json({ reportId: report.id, status: 'IMPORTED', rowsImported: rows.length });
  } catch (err) { next(err); }
});

reportsRouter.get('/:accountAlias/:reportId/rows', async (req, res, next) => {
  try {
    const reportId = Number(req.params.reportId);
    if (!Number.isSafeInteger(reportId) || reportId < 1) { res.status(400).json({ error: 'reportId must be a positive integer.' }); return; }
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const exists = await getPool().query('SELECT id FROM ad_reports WHERE id=$1 AND account_alias=$2', [reportId, req.params.accountAlias]);
    if (!exists.rowCount) { res.status(404).json({ error: 'Stored report not found.' }); return; }
    const rows = await getPool().query('SELECT row_number, row_data FROM ad_report_rows WHERE report_id=$1 ORDER BY row_number LIMIT $2 OFFSET $3', [reportId, limit, offset]);
    const count = await getPool().query('SELECT COUNT(*)::int AS total FROM ad_report_rows WHERE report_id=$1', [reportId]);
    res.json({ reportId, total: count.rows[0].total, limit, offset, rows: rows.rows });
  } catch (err) { next(err); }
});
