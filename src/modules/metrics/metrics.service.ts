import type { Db } from '../../db/tx';
import { adKpis, businessKpis, pctChange, type AdKpis, type AdTotals } from './kpi';
import { selectRetailSegments } from '../retail/retail-segments';

/**
 * Read-side metrics for the dashboard. Rules:
 * - Ad KPI totals come only from campaign-level reports (fact_campaign_daily): other report types don't reconcile exactly.
 * - Comparison is the immediately preceding period of equal length.
 * - Days younger than MATURING_DAYS are flagged: late-attributed orders still arrive, so ACOS there is overstated.
 * - TACoS uses only days fully covered by committed retail uploads, and spend from those same days.
 */

export const MATURING_DAYS = 3;
export type AdProduct = 'SP' | 'SB' | 'SD';
export type Range = { from: string; to: string };
export type Filters = Range & { profileId: string; adProducts?: AdProduct[]; portfolioId?: string };

const DAY = 86400_000;
const d = (s: string) => new Date(`${s}T00:00:00Z`);
const fmt = (t: Date) => t.toISOString().slice(0, 10);
export const daysBetween = (r: Range) => Math.round((d(r.to).getTime() - d(r.from).getTime()) / DAY) + 1;

export function previousPeriod(r: Range): Range {
  const n = daysBetween(r);
  return { from: fmt(new Date(d(r.from).getTime() - n * DAY)), to: fmt(new Date(d(r.from).getTime() - DAY)) };
}

export function validateRange(r: Range, maxDays = 400): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.from) || !/^\d{4}-\d{2}-\d{2}$/.test(r.to)) return 'from/to must be YYYY-MM-DD';
  if (Number.isNaN(d(r.from).getTime()) || Number.isNaN(d(r.to).getTime())) return 'Invalid date';
  if (r.from > r.to) return 'from must be on or before to';
  if (daysBetween(r) > maxDays) return `Range is limited to ${maxDays} days`;
  return null;
}

/** Shared WHERE fragment for campaign facts; portfolio membership comes from the current campaign snapshot. */
function campaignScope(f: Filters, params: unknown[]): string {
  let sql = `c.profile_id = $${params.push(f.profileId)}`;
  if (f.adProducts?.length) sql += ` AND c.ad_product = ANY($${params.push(f.adProducts)}::text[])`;
  if (f.portfolioId) {
    sql += ` AND c.campaign_id IN (SELECT entity_id FROM snap_entity WHERE profile_id = c.profile_id AND entity_type='campaign' AND valid_to IS NULL AND attrs->>'portfolioId' = $${params.push(f.portfolioId)})`;
  }
  return sql;
}

type Row = { impressions: string; clicks: string; spend: string; orders: string; sales: string };
const toTotals = (r: Partial<Row> | undefined): AdTotals => ({
  impressions: Number(r?.impressions ?? 0), clicks: Number(r?.clicks ?? 0), spend: Number(r?.spend ?? 0), orders: Number(r?.orders ?? 0), sales: Number(r?.sales ?? 0)
});
const SUMS = `COALESCE(SUM(c.impressions),0) impressions, COALESCE(SUM(c.clicks),0) clicks, COALESCE(SUM(c.cost),0) spend, COALESCE(SUM(c.purchases),0) orders, COALESCE(SUM(c.sales),0) sales`;

export async function adTotals(db: Db, f: Filters): Promise<AdTotals> {
  const params: unknown[] = [];
  const where = campaignScope(f, params);
  const r = await db.query(`SELECT ${SUMS} FROM fact_campaign_daily c WHERE ${where} AND c.date BETWEEN $${params.push(f.from)} AND $${params.push(f.to)}`, params);
  return toTotals(r.rows[0]);
}

export async function adTotalsByProduct(db: Db, f: Filters) {
  const params: unknown[] = [];
  const where = campaignScope(f, params);
  const r = await db.query(`SELECT c.ad_product, ${SUMS} FROM fact_campaign_daily c WHERE ${where} AND c.date BETWEEN $${params.push(f.from)} AND $${params.push(f.to)} GROUP BY 1 ORDER BY 1`, params);
  return r.rows.map(x => ({ adProduct: x.ad_product as AdProduct, ...adKpis(toTotals(x)) }));
}

export async function dailySeries(db: Db, f: Filters, today: string) {
  const params: unknown[] = [];
  const where = campaignScope(f, params);
  const r = await db.query(
    `SELECT g.day::date::text AS date, ${SUMS}
       FROM generate_series($${params.push(f.from)}::date, $${params.push(f.to)}::date, '1 day') g(day)
       LEFT JOIN fact_campaign_daily c ON c.date = g.day::date AND ${where}
      GROUP BY 1 ORDER BY 1`, params);
  const maturingFrom = fmt(new Date(d(today).getTime() - MATURING_DAYS * DAY));
  return r.rows.map(x => ({ date: x.date as string, ...adKpis(toTotals(x)), maturing: x.date >= maturingFrom }));
}

/**
 * Retail coverage for a range: the best non-overlapping set of live uploads lying fully inside it (report types can
 * overlap, see retail-segments.ts, so they are never simply summed). Returns revenue/units/returns over covered days
 * plus the covered day list (to align ad spend).
 */
export async function retailCoverage(db: Db, r: Range) {
  const segs = await selectRetailSegments(db, r);
  const res = await db.query(
    `SELECT u.id, u.range_from::text AS range_from, u.range_to::text AS range_to,
            COALESCE(SUM(f.ordered_revenue),0)::float8 revenue, COALESCE(SUM(f.ordered_units),0)::int units, COALESCE(SUM(f.customer_returns),0)::int returns
       FROM retail_uploads u JOIN fact_retail_period f ON f.upload_id = u.id
      WHERE u.id = ANY($1::bigint[])
      GROUP BY u.id ORDER BY u.range_from`, [segs.map(s => s.id)]);
  const uploads = res.rows as Array<{ id: string; range_from: string; range_to: string; revenue: number; units: number; returns: number }>;
  const coveredDays = uploads.reduce((n, u) => n + daysBetween({ from: u.range_from, to: u.range_to }), 0);
  return {
    totalDays: daysBetween(r),
    coveredDays,
    ranges: uploads.map(u => ({ from: u.range_from, to: u.range_to })),
    revenue: uploads.length ? uploads.reduce((s, u) => s + u.revenue, 0) : null,
    units: uploads.reduce((s, u) => s + u.units, 0),
    returns: uploads.reduce((s, u) => s + u.returns, 0)
  };
}

async function adTotalsOverRanges(db: Db, f: Filters, ranges: Range[]): Promise<AdTotals> {
  const out: AdTotals = { impressions: 0, clicks: 0, spend: 0, orders: 0, sales: 0 };
  for (const r of ranges) {
    const t = await adTotals(db, { ...f, ...r });
    (Object.keys(out) as Array<keyof AdTotals>).forEach(k => { out[k] += t[k]; });
  }
  return out;
}

export async function periodSummary(db: Db, f: Filters) {
  const ad = await adTotals(db, f);
  const cov = await retailCoverage(db, f);
  // Business KPIs on covered days only (spend from the same days), so TACoS is never computed on mismatched periods.
  const adOnCovered = cov.coveredDays === cov.totalDays ? ad : await adTotalsOverRanges(db, f, cov.ranges);
  const biz = businessKpis(adOnCovered, { totalSales: cov.revenue, units: cov.units, returns: cov.returns });
  return { ad: adKpis(ad), business: { ...biz, coverage: { coveredDays: cov.coveredDays, totalDays: cov.totalDays, complete: cov.coveredDays === cov.totalDays && cov.totalDays > 0 } } };
}

type Num = number | null;
function changes(cur: AdKpis, prev: AdKpis): Record<string, Num> {
  const keys: Array<keyof AdKpis> = ['impressions', 'clicks', 'spend', 'orders', 'sales', 'ctr', 'cpc', 'cvr', 'acos', 'roas', 'costPerOrder'];
  return Object.fromEntries(keys.map(k => [k, pctChange(cur[k] as Num, prev[k] as Num)]));
}

export async function freshness(db: Db, profileId: string) {
  const r = await db.query(
    `SELECT source, last_success_at, last_attempt_at, (last_error IS NOT NULL) AS has_error FROM sync_status WHERE profile_id=$1 AND source NOT LIKE 'job:%' ORDER BY source`, [profileId]);
  const reports = (await db.query(`SELECT MAX(date)::text AS latest FROM fact_campaign_daily WHERE profile_id=$1`, [profileId])).rows[0]?.latest ?? null;
  const pending = (await db.query(`SELECT COUNT(*)::int n FROM report_jobs WHERE profile_id=$1 AND status IN ('queued','requested','completed')`, [profileId])).rows[0].n;
  const failed = (await db.query(`SELECT COUNT(*)::int n FROM report_jobs WHERE profile_id=$1 AND status='failed' AND updated_at > NOW() - interval '7 days'`, [profileId])).rows[0].n;
  return { sources: r.rows, latestReportDate: reports, pendingReportJobs: pending, failedReportJobs7d: failed };
}

export async function commandCenter(db: Db, f: Filters, today: string) {
  const prev = previousPeriod(f);
  const [current, previous, byAdProduct, daily, fresh] = await Promise.all([
    periodSummary(db, f), periodSummary(db, { ...f, ...prev }), adTotalsByProduct(db, f), dailySeries(db, f, today), freshness(db, f.profileId)
  ]);
  const maturingDays = daily.filter(x => x.maturing).map(x => x.date);
  return {
    period: { from: f.from, to: f.to, days: daysBetween(f), compare: prev },
    kpis: {
      current, previous,
      change: { ad: changes(current.ad, previous.ad), tacos: pctChange(current.business.tacos, previous.business.tacos), totalSales: pctChange(current.business.totalSales, previous.business.totalSales) }
    },
    byAdProduct,
    daily,
    dataMaturity: { maturingDays, note: maturingDays.length ? `Last ${MATURING_DAYS} days are still receiving late-attributed orders; ACOS there is overstated.` : null },
    freshness: fresh
  };
}
