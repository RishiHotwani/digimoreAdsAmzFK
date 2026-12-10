import type { Db } from '../../db/tx';
import { safeDiv } from '../metrics/kpi';
import { daysBetween, type Range } from '../metrics/metrics.service';
import { cogsByAsin } from '../cogs/cogs.service';
import { DEFAULT_PNL_SETTINGS, DEFAULT_STATUS_THRESHOLDS, computePnl, type PnlResult } from './cost-engine';
import { daysIn, selectOverlappingSegments, selectRetailSegments } from '../retail/retail-segments';

/**
 * Model-level P&L for a date range, computed on request (no stored copy: ad data restates for ~14 days and retail
 * uploads can be superseded, and every stored P&L number would be one more COGS-derivable artefact).
 *
 * SECURITY: reads private.cogs_asin. P&L, break-even ACOS and headroom let anyone who also sees revenue, units and ad spend
 * solve for COGS — so this output is Director-only. Never return it from an ads_manager route.
 *
 * Two layers:
 *  - Unit economics (ASP, commission, break-even ACOS/CPC, status) — need only a reference ASP and COGS: always available.
 *  - Period P&L (P&L/unit, total, margin, TACoS) — need retail units for exactly the same days as the ad spend:
 *    only when committed retail uploads fully cover the range.
 */

export type ModelPnl = {
  modelCode: string;
  asins: string[];
  ad: { spend: number; sales: number; orders: number; clicks: number; units: number; acos: number | null; cpc: number | null; cvr: number | null };
  retail: { revenue: number; units: number; returns: number; returnRate: number | null; basis: 'period' | 'reference' } | null;
  hasCogs: boolean;
  /** ASINs of this model that sold but have no cost — the reason a model shows NO_COST_DATA. */
  asinsMissingCost: string[];
  pnl: Omit<PnlResult, 'cogsPerUnit'> | null;
  periodPnlAvailable: boolean;
};

export type AdRow = { model_code: string; spend: number; sales: number; orders: number; clicks: number; units: number };

/**
 * Ad metrics per model. SP/SD rows carry the advertised ASIN; SB rows don't, so SB spend is split equally across
 * the ASINs on the ad (from the latest snapshot). Anything that can't be tied to a model is returned as unallocated.
 */
export async function adByModel(db: Db, profileId: string, r: Range | Range[]) {
  // Several non-overlapping ranges are allowed so spend can be matched to exactly the days retail data covers.
  const ranges = Array.isArray(r) ? r : [r];
  if (!ranges.length) return { byModel: new Map<string, AdRow>(), unallocated: { spend: 0, sales: 0 } };
  const rows = (await db.query(
    `WITH base AS (
       SELECT a.ad_product, a.ad_id, a.asin, a.cost, a.sales, a.purchases, a.clicks, a.units FROM fact_adv_product_daily a
        WHERE a.profile_id=$1 AND EXISTS (SELECT 1 FROM unnest($2::date[], $3::date[]) AS rg(f, t) WHERE a.date BETWEEN rg.f AND rg.t)
     ), sb_asins AS (
       SELECT s.entity_id AS ad_id, x.asin, COUNT(*) OVER (PARTITION BY s.entity_id) AS n
         FROM snap_entity s CROSS JOIN LATERAL jsonb_array_elements_text(s.attrs->'asins') AS x(asin)
        WHERE s.profile_id=$1 AND s.entity_type='ad' AND s.ad_product='SB' AND s.valid_to IS NULL
     ), expanded AS (
       SELECT b.asin, 1.0 AS w, b.cost, b.sales, b.purchases, b.clicks, b.units FROM base b WHERE b.ad_product <> 'SB'
       UNION ALL
       SELECT sa.asin, 1.0 / sa.n, b.cost, b.sales, b.purchases, b.clicks, b.units FROM base b JOIN sb_asins sa ON sa.ad_id=b.ad_id WHERE b.ad_product='SB'
       UNION ALL
       SELECT NULL, 1.0, b.cost, b.sales, b.purchases, b.clicks, b.units FROM base b WHERE b.ad_product='SB' AND NOT EXISTS (SELECT 1 FROM sb_asins sa WHERE sa.ad_id=b.ad_id)
     )
     SELECT pm.model_code, SUM(e.w*e.cost)::float8 spend, SUM(e.w*e.sales)::float8 sales, SUM(e.w*e.purchases)::float8 orders,
            SUM(e.w*e.clicks)::float8 clicks, SUM(e.w*e.units)::float8 units
       FROM expanded e LEFT JOIN product_master pm ON pm.asin = e.asin
      GROUP BY 1`, [profileId, ranges.map(x => x.from), ranges.map(x => x.to)])).rows as AdRow[];
  const byModel = new Map<string, AdRow>();
  let unallocated = { spend: 0, sales: 0 };
  for (const x of rows) {
    if (x.model_code) byModel.set(x.model_code, x);
    else unallocated = { spend: unallocated.spend + Number(x.spend), sales: unallocated.sales + Number(x.sales) };
  }
  return { byModel, unallocated };
}

const RETAIL_BY_ASIN = `SELECT pm.model_code, f.asin, SUM(f.ordered_revenue)::float8 revenue, SUM(f.ordered_units)::int units, SUM(COALESCE(f.customer_returns,0))::int returns
       FROM fact_retail_period f JOIN product_master pm ON pm.asin=f.asin
      WHERE f.upload_id = ANY($1::bigint[]) AND pm.model_code IS NOT NULL GROUP BY 1, 2`;

/** Retail per model for the best non-overlapping set of live uploads lying fully inside the range (period basis). */
async function retailForRange(db: Db, r: Range) {
  const segs = await selectRetailSegments(db, r);
  const res = segs.length ? await db.query(RETAIL_BY_ASIN, [segs.map(s => s.id)]) : { rows: [] };
  return { rows: res.rows as AsinRetail[], coveredDays: segs.reduce((n, s) => n + daysIn(s), 0) };
}

/** Reference ASP basis when the range itself isn't covered: live uploads touching the 120 days before the range end, else the latest. */
async function referenceRetail(db: Db, r: Range) {
  const windowFrom = new Date(Date.parse(`${r.to}T00:00:00Z`) - 120 * 86_400_000).toISOString().slice(0, 10);
  let segs = await selectOverlappingSegments(db, { from: windowFrom, to: r.to });
  if (!segs.length) {
    const latest = (await db.query(
      `SELECT id, range_from::text AS "from", range_to::text AS "to", grain FROM retail_uploads WHERE status IN ('success','warning')
        ORDER BY range_to DESC, (range_to - range_from) ASC LIMIT 1`)).rows;
    segs = latest.map(x => ({ id: Number(x.id), from: x.from, to: x.to, grain: x.grain }));
  }
  if (!segs.length) return [];
  const basisFrom = segs.reduce((a, s) => (s.from < a ? s.from : a), segs[0].from);
  const basisTo = segs.reduce((a, s) => (s.to > a ? s.to : a), segs[0].to);
  const res = await db.query(RETAIL_BY_ASIN, [segs.map(s => s.id)]);
  return (res.rows as AsinRetail[]).map(x => ({ ...x, basis_from: basisFrom, basis_to: basisTo }));
}

type AsinRetail = { model_code: string; asin: string; revenue: number; units: number; returns: number };
type ModelRetail = { revenue: number; units: number; returns: number; asins: string[]; unitsByAsin: Map<string, number> };

function byModelRetail(rows: AsinRetail[]): Map<string, ModelRetail> {
  const out = new Map<string, ModelRetail>();
  for (const x of rows) {
    const m: ModelRetail = out.get(x.model_code) ?? { revenue: 0, units: 0, returns: 0, asins: [], unitsByAsin: new Map<string, number>() };
    m.revenue += Number(x.revenue); m.units += Number(x.units); m.returns += Number(x.returns);
    m.asins.push(x.asin); m.unitsByAsin.set(x.asin, (m.unitsByAsin.get(x.asin) ?? 0) + Number(x.units));
    out.set(x.model_code, m);
  }
  return out;
}

/**
 * Model cost = units-weighted average of its ASINs' costs. Only defined when every ASIN that sold has a cost —
 * otherwise the average would silently describe a different product mix.
 */
export function weightedModelCogs(unitsByAsin: Map<string, number>, cogs: Map<string, number>): { cogs: number | null; missingAsins: string[] } {
  let units = 0, cost = 0;
  const missing: string[] = [];
  for (const [asin, u] of unitsByAsin) {
    if (u <= 0) continue;
    const c = cogs.get(asin);
    if (c === undefined) { missing.push(asin); continue; }
    units += u; cost += u * c;
  }
  if (missing.length || units === 0) return { cogs: null, missingAsins: missing };
  return { cogs: cost / units, missingAsins: [] };
}

export async function modelPnl(db: Db, profileId: string, r: Range) {
  const totalDays = daysBetween(r);
  const [{ byModel, unallocated }, period, reference, cogsRows, adCoverage] = await Promise.all([
    adByModel(db, profileId, r), retailForRange(db, r), referenceRetail(db, r), cogsByAsin(db, r.to),
    db.query(`SELECT COUNT(DISTINCT date)::int days FROM fact_campaign_daily WHERE profile_id=$1 AND date BETWEEN $2 AND $3`, [profileId, r.from, r.to])
  ]);
  const cogs = cogsRows;
  const adDays = adCoverage.rows[0].days as number;
  // Period P&L needs retail for every day of the range AND ad data for every day (else spend/unit is understated).
  const periodPnlAvailable = period.coveredDays === totalDays && adDays === totalDays;
  const periodByModel = byModelRetail(period.rows);
  const refByModel = byModelRetail(reference);
  const models = new Set([...byModel.keys(), ...(periodPnlAvailable ? periodByModel.keys() : [])]);

  const out: ModelPnl[] = [];
  for (const m of models) {
    const ad = byModel.get(m);
    const adT = { spend: Number(ad?.spend ?? 0), sales: Number(ad?.sales ?? 0), orders: Number(ad?.orders ?? 0), clicks: Number(ad?.clicks ?? 0), units: Number(ad?.units ?? 0) };
    const ret = periodPnlAvailable ? periodByModel.get(m) : refByModel.get(m);
    const { cogs: cogsPerUnit, missingAsins } = ret ? weightedModelCogs(ret.unitsByAsin, cogs) : { cogs: null, missingAsins: [] as string[] };
    let pnl: Omit<PnlResult, 'cogsPerUnit'> | null = null;
    if (ret && Number(ret.units) > 0) {
      const full = computePnl({
        revenue: Number(ret.revenue), units: Number(ret.units),
        adSpend: adT.spend, adSales: adT.sales, adOrders: adT.orders, adClicks: adT.clicks, adUnits: adT.units, cogsPerUnit
      }, DEFAULT_PNL_SETTINGS, DEFAULT_STATUS_THRESHOLDS);
      const { cogsPerUnit: _omit, ...rest } = full;
      pnl = periodPnlAvailable ? rest : { ...rest, adSpendPerUnit: null, pnlPerUnit: null, totalPnl: null, pnlMargin: null }; // ad spend and units cover different days
    }
    out.push({
      modelCode: m,
      asins: ret?.asins ?? [],
      asinsMissingCost: missingAsins,
      ad: { ...adT, acos: safeDiv(adT.spend, adT.sales), cpc: safeDiv(adT.spend, adT.clicks), cvr: safeDiv(adT.orders, adT.clicks) },
      retail: ret ? { revenue: Number(ret.revenue), units: Number(ret.units), returns: Number(ret.returns), returnRate: Number(ret.units) > 0 ? safeDiv(Number(ret.returns), Number(ret.units)) : null, basis: periodPnlAvailable ? 'period' : 'reference' } : null,
      hasCogs: cogsPerUnit !== null,
      pnl,
      periodPnlAvailable
    });
  }
  out.sort((a, b) => b.ad.spend - a.ad.spend);

  const withCogs = out.filter(x => x.hasCogs);
  const totals = {
    adSpend: out.reduce((s, x) => s + x.ad.spend, 0) + unallocated.spend,
    adSpendOnModelsWithCogs: withCogs.reduce((s, x) => s + x.ad.spend, 0),
    totalPnl: periodPnlAvailable ? withCogs.reduce((s, x) => s + (x.pnl?.totalPnl ?? 0), 0) : null,
    byStatus: out.reduce<Record<string, number>>((acc, x) => { const k = x.pnl?.status ?? 'INSUFFICIENT_DATA'; acc[k] = (acc[k] ?? 0) + 1; return acc; }, {})
  };
  const refBasis = reference[0] ? { from: reference[0].basis_from as string, to: reference[0].basis_to as string } : null;
  return {
    range: r,
    periodPnlAvailable,
    coverage: { totalDays, retailCoveredDays: period.coveredDays, adDataDays: adDays },
    aspBasis: periodPnlAvailable ? { from: r.from, to: r.to, kind: 'period' } : refBasis && { ...refBasis, kind: 'reference' },
    notes: [
      ...(!periodPnlAvailable ? ['Total P&L needs retail data for every day of the range; showing unit economics (break-even ACOS, status) using the reference selling price.'] : []),
      'SB spend is split equally across the ASINs shown in each SB ad.',
      ...(withCogs.length < out.length ? [`${out.length - withCogs.length} model(s) with ad spend have no COGS yet — upload costs to see their P&L.`] : [])
    ],
    unallocated,
    totals,
    models: out
  };
}
