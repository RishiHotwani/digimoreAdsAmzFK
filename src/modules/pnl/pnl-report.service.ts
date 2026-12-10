import type { Db } from '../../db/tx';
import { safeDiv } from '../metrics/kpi';
import { daysBetween, type Range } from '../metrics/metrics.service';
import { cogsByAsin } from '../cogs/cogs.service';
import { categoryFor } from '../products/category';
import { DEFAULT_PNL_SETTINGS, DEFAULT_STATUS_THRESHOLDS, computePnl, type ProfitabilityStatus } from './cost-engine';
import { weightedModelCogs } from './pnl.service';
import { apiCompleteFor, apiCoverage, apiMissing, combinedAdByModel, statementMonths, statementSpendByModel, type ApiCoverage, type SpendSource } from '../ad-statements/statement-spend';

const inrPlain = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
import { retailCalendar, selectRetailSegments, type Grain, type Segment } from '../retail/retail-segments';

/**
 * Director P&L report: realised P&L per model, category and month.
 *
 * Matching rule (the whole report rests on it): P&L is computed only over days that a committed retail upload covers,
 * and ad spend is taken for exactly those days. Ad spend comes from the Ads API where it holds every day, else from the
 * month's Amazon billing statement (ad-statements/statement-spend.ts), which has spend but no ad sales. A retail file counts for a period when its date range lies fully
 * inside the period (a multi-day total can't be split into days). Report types overlap (monthly, quarterly, year to
 * date…); the period uses the best non-overlapping set of them (retail-segments.ts), never a sum of overlapping files.
 *
 * Formula = internal FY2026 dashboard (cost-engine.ts): ASP ex-GST − commission (on GST-incl. ASP) − COGS − ₹100 logistics − ad spend/unit.
 * Computed per model on the period's aggregate ASP, like the dashboard.
 *
 * SECURITY: contains COGS and every COGS-derived number. Director-only route.
 */

export type ReportModel = {
  modelCode: string; category: string; title: string | null; asins: number;
  revenue: number; units: number; returns: number; returnRate: number | null; asp: number | null;
  adSpend: number; adSales: number; adOrders: number; acos: number | null; tacos: number | null; adSalesShare: number | null;
  cogsPerUnit: number | null; commissionPerUnit: number | null; preAdPerUnit: number | null; adSpendPerUnit: number | null;
  /** Revenue the P&L is computed on: units × ASP (sheet price where known). Equals `revenue` when no sheet price applies. */
  pnlRevenue: number; aspSource: 'sheet' | 'mixed' | 'calculated';
  pnlPerUnit: number | null; pnl: number | null; margin: number | null; breakEvenAcos: number | null;
  status: ProfitabilityStatus | 'NO_SALES';
  /** Why a loss happens, in plain words; null when profitable or unknown. */
  lossReason: 'before_ads' | 'ads' | 'no_sales' | null;
  missingCostAsins: string[];
};

export type ReportSummary = {
  revenue: number; revenueExGst: number; units: number; returns: number;
  commission: number; cogs: number; logistics: number; adSpend: number; adSpendInPnl: number; adSales: number; unallocatedAdSpend: number;
  /** Part of adSpend taken from billing statements (no ad sales behind it, so summary ACOS is null when > 0). */
  adSpendFromStatements: number;
  pnl: number; margin: number | null; tacos: number | null; acos: number | null;
  /** Revenue of models without a full cost: excluded from P&L, commission, COGS and logistics. */
  revenueWithoutCost: number; modelsWithoutCost: number; adSpendWithoutCost: number; lossModels: number;
};

export type Coverage = {
  totalDays: number; retailDays: number; segments: Array<Range & { grain: Grain }>;
  adDataFrom: string | null; adDataTo: string | null;
  /** True when API data or a billing statement covers every retail day for every ad type (else spend is understated). */
  adComplete: boolean;
  /** Where the ad spend for each stretch of retail days came from. */
  adSources: SpendSource[];
};

/** Pricing-sheet ASP per ASIN (empty map when the sheet hasn't been imported). */
export async function aspByAsin(db: Db): Promise<Map<string, number>> {
  const rows = (await db.query('SELECT asin, asp::float8 AS asp FROM asp_asin')).rows;
  return new Map(rows.map(r => [r.asin as string, Number(r.asp)]));
}

/** Revenue to compute P&L on: Σ units × (sheet ASP, else the ASIN's own revenue ÷ units). */
export function sheetRevenue(units: Map<string, number>, revenue: Map<string, number>, sheet: Map<string, number>): { pnlRevenue: number; source: 'sheet' | 'mixed' | 'calculated' } {
  let total = 0, fromSheet = 0, other = 0;
  for (const [asin, u] of units) {
    const price = sheet.get(asin);
    if (price !== undefined && u > 0) { total += u * price; fromSheet += u; }
    else { total += revenue.get(asin) ?? 0; if (u > 0) other += u; }
  }
  return { pnlRevenue: total, source: fromSheet === 0 ? 'calculated' : other === 0 ? 'sheet' : 'mixed' };
}

const segmentsWithin = (db: Db, r: Range): Promise<Segment[]> => selectRetailSegments(db, r);

/** Ads data is complete from the latest first-day across ad types (SB/SD retention is shorter than SP's). */
export async function adDataWindow(db: Db, profileId: string): Promise<{ from: string | null; to: string | null }> {
  const r = (await db.query(
    `SELECT MAX(first)::text AS "from", MAX(last)::text AS "to" FROM (
       SELECT ad_product, MIN(date) first, MAX(date) last FROM fact_campaign_daily WHERE profile_id=$1 GROUP BY ad_product) x`, [profileId])).rows[0];
  return { from: r?.from ?? null, to: r?.to ?? null };
}

type Meta = Map<string, { title: string | null; category: string | null }>;
async function modelMeta(db: Db): Promise<Meta> {
  // One title per model (the longest is usually the live listing); an admin category on any ASIN applies to the model.
  const rows = (await db.query(
    `SELECT model_code, (array_agg(title ORDER BY length(title) DESC NULLS LAST))[1] AS title, MAX(category) AS category
       FROM product_master WHERE model_code IS NOT NULL GROUP BY model_code`)).rows;
  return new Map(rows.map(r => [r.model_code as string, { title: r.title as string | null, category: r.category as string | null }]));
}

type AdCtx = { cov: ApiCoverage; months: Set<string> };

export async function pnlReport(db: Db, profileId: string, r: Range,
  opts: { meta?: Meta; adWindow?: { from: string | null; to: string | null }; adCtx?: AdCtx } = {}) {
  const segments = await segmentsWithin(db, r);
  const ranges = segments.map(s => ({ from: s.from, to: s.to }));
  const [meta, adWindow, cogs, aspSheet, retailRows, ads] = await Promise.all([
    opts.meta ?? modelMeta(db),
    opts.adWindow ?? adDataWindow(db, profileId),
    cogsByAsin(db, r.to),
    aspByAsin(db),
    segments.length
      ? db.query(
          `SELECT pm.model_code, f.asin, SUM(f.ordered_revenue)::float8 revenue, SUM(f.ordered_units)::int units, SUM(COALESCE(f.customer_returns,0))::int returns
             FROM fact_retail_period f LEFT JOIN product_master pm ON pm.asin=f.asin
            WHERE f.upload_id = ANY($1::bigint[]) GROUP BY 1, 2`, [segments.map(s => s.id)]).then(x => x.rows)
      : Promise.resolve([]),
    combinedAdByModel(db, profileId, ranges, opts.adCtx)
  ]);

  const retailDays = ranges.reduce((n, x) => n + daysBetween(x), 0);
  const adComplete = segments.length > 0 && ads.complete;

  // Retail per model (ASINs without a model code are counted in the summary as unmapped revenue).
  type Agg = { revenue: number; units: number; returns: number; unitsByAsin: Map<string, number>; revenueByAsin: Map<string, number> };
  const retail = new Map<string, Agg>();
  let unmappedRevenue = 0;
  for (const x of retailRows as Array<{ model_code: string | null; asin: string; revenue: number; units: number; returns: number }>) {
    if (!x.model_code) { unmappedRevenue += Number(x.revenue); continue; }
    const a = retail.get(x.model_code) ?? { revenue: 0, units: 0, returns: 0, unitsByAsin: new Map(), revenueByAsin: new Map() };
    a.revenue += Number(x.revenue); a.units += Number(x.units); a.returns += Number(x.returns);
    a.unitsByAsin.set(x.asin, (a.unitsByAsin.get(x.asin) ?? 0) + Number(x.units));
    a.revenueByAsin.set(x.asin, (a.revenueByAsin.get(x.asin) ?? 0) + Number(x.revenue));
    retail.set(x.model_code, a);
  }

  const models: ReportModel[] = [];
  for (const code of new Set([...retail.keys(), ...ads.byModel.keys()])) {
    const ret = retail.get(code);
    const ad = ads.byModel.get(code);
    const adSpend = Number(ad?.spend ?? 0), adSales = Number(ad?.sales ?? 0), adOrders = Number(ad?.orders ?? 0);
    // Billed (statement) spend has no ad sales behind it, so ACOS would be overstated: leave it unknown.
    const billedOnly = (ad?.statementSpend ?? 0) > 0;
    if (!ret && adSpend === 0 && adSales === 0) continue;
    const m = meta.get(code);
    const revenue = ret?.revenue ?? 0, units = ret?.units ?? 0, returns = ret?.returns ?? 0;
    const { cogs: cogsPerUnit, missingAsins } = ret ? weightedModelCogs(ret.unitsByAsin, cogs) : { cogs: null, missingAsins: [] as string[] };
    // ASP: the pricing sheet's price per ASIN; an ASIN missing from the sheet keeps its own calculated ASP (revenue ÷ units).
    const { pnlRevenue, source: aspSource } = ret ? sheetRevenue(ret.unitsByAsin, ret.revenueByAsin, aspSheet) : { pnlRevenue: 0, source: 'calculated' as const };
    const base = {
      modelCode: code, category: categoryFor(code, m?.title, m?.category), title: m?.title ?? null, asins: ret?.unitsByAsin.size ?? 0,
      revenue, pnlRevenue, aspSource, units, returns, returnRate: units > 0 ? safeDiv(returns, units) : null,
      adSpend, adSales, adOrders, acos: billedOnly ? null : safeDiv(adSpend, adSales), tacos: revenue > 0 ? safeDiv(adSpend, revenue) : null,
      adSalesShare: revenue > 0 && !billedOnly ? Math.min(safeDiv(adSales, revenue) ?? 0, 1) : null, missingCostAsins: missingAsins
    };

    if (units <= 0) {
      // Ads ran but nothing sold (or returns exceeded orders): the spend is the loss.
      models.push({ ...base, asp: null, cogsPerUnit, commissionPerUnit: null, preAdPerUnit: null, adSpendPerUnit: null, pnlPerUnit: null,
        pnl: adSpend > 0 ? -adSpend : null, margin: null, breakEvenAcos: null, status: 'NO_SALES', lossReason: adSpend > 0 ? 'no_sales' : null });
      continue;
    }
    const p = computePnl({ revenue: pnlRevenue, units, adSpend, adSales, adOrders, adClicks: Number(ad?.clicks ?? 0), adUnits: Number(ad?.units ?? 0), cogsPerUnit },
      DEFAULT_PNL_SETTINGS, DEFAULT_STATUS_THRESHOLDS);
    const lossReason = p.totalPnl === null || p.totalPnl >= 0 ? null : (p.preAdContributionPerUnit ?? 0) <= 0 ? 'before_ads' : 'ads';
    // Status judges ACOS, which needs spend and ad sales for the same days: use only the API part of the spend.
    // Billed months (no ad sales) still count in the P&L above; a loss before ads is a PAUSE either way.
    let status: ProfitabilityStatus = p.status;
    if (billedOnly && p.preAdContributionPerUnit !== null) {
      const apiSpend = adSpend - (ad?.statementSpend ?? 0);
      status = p.preAdContributionPerUnit <= 0 ? 'PAUSE'
        : apiSpend > 0 || adSales > 0
          ? computePnl({ revenue: pnlRevenue, units, adSpend: apiSpend, adSales, adOrders, adClicks: Number(ad?.clicks ?? 0), adUnits: Number(ad?.units ?? 0), cogsPerUnit },
              DEFAULT_PNL_SETTINGS, DEFAULT_STATUS_THRESHOLDS).status
          : 'INSUFFICIENT_DATA';
    }
    models.push({
      ...base, asp: p.aspGross, cogsPerUnit, commissionPerUnit: p.commissionPerUnit, preAdPerUnit: p.preAdContributionPerUnit,
      adSpendPerUnit: p.adSpendPerUnit, pnlPerUnit: p.pnlPerUnit, pnl: p.totalPnl, margin: p.pnlMargin, breakEvenAcos: p.breakEvenAcos,
      status, lossReason
    });
  }
  models.sort((a, b) => b.revenue - a.revenue || b.adSpend - a.adSpend);

  // Totals. P&L lines (commission, COGS, logistics) only over models with a full cost; ad spend is always the full amount,
  // including spend on unsold models and spend that can't be tied to a model — leaving it out would flatter the result.
  const costed = models.filter(m => m.pnl !== null && m.status !== 'NO_SALES');
  const sum = (xs: ReportModel[], f: (m: ReportModel) => number) => xs.reduce((s, m) => s + f(m), 0);
  const revenue = sum(models, m => m.revenue) + unmappedRevenue;
  const adSpend = sum(models, m => m.adSpend) + ads.unallocated.spend;
  const adSales = sum(models, m => m.adSales) + ads.unallocated.sales;
  const gst = DEFAULT_PNL_SETTINGS.gstRate;
  const costedRevenue = sum(costed, m => m.pnlRevenue);
  const commission = sum(costed, m => (m.commissionPerUnit ?? 0) * m.units);
  const cogsTotal = sum(costed, m => (m.cogsPerUnit ?? 0) * m.units);
  const logistics = sum(costed, m => m.units) * DEFAULT_PNL_SETTINGS.logisticsPerUnit;
  const withoutCost = models.filter(m => m.units > 0 && m.cogsPerUnit === null);
  // Spend on models whose sales are excluded (no cost) is excluded with them; spend on unsold models and unallocated
  // spend is a pure loss and stays in.
  const adSpendInPnl = adSpend - sum(withoutCost, m => m.adSpend);
  const pnl = costedRevenue / (1 + gst) - commission - cogsTotal - logistics - adSpendInPnl;

  const summary: ReportSummary = {
    revenue, revenueExGst: revenue / (1 + gst), units: sum(models, m => m.units), returns: sum(models, m => m.returns),
    commission, cogs: cogsTotal, logistics, adSpend, adSpendInPnl, adSales, unallocatedAdSpend: ads.unallocated.spend,
    adSpendFromStatements: ads.statementSpend,
    pnl, margin: costedRevenue > 0 ? pnl / costedRevenue : null, tacos: revenue > 0 ? adSpend / revenue : null,
    acos: ads.statementSpend > 0 ? null : safeDiv(adSpend, adSales),
    revenueWithoutCost: sum(withoutCost, m => m.revenue) + unmappedRevenue, modelsWithoutCost: withoutCost.length, adSpendWithoutCost: sum(withoutCost, m => m.adSpend),
    lossModels: models.filter(m => (m.pnl ?? 0) < 0).length
  };

  // Categories.
  const cats = new Map<string, { category: string; models: number; revenue: number; units: number; adSpend: number; adSales: number; pnl: number; costedRevenue: number; lossModels: number }>();
  for (const m of models) {
    const c = cats.get(m.category) ?? { category: m.category, models: 0, revenue: 0, units: 0, adSpend: 0, adSales: 0, pnl: 0, costedRevenue: 0, lossModels: 0 };
    c.models++; c.revenue += m.revenue; c.units += m.units; c.adSpend += m.adSpend; c.adSales += m.adSales;
    if (m.pnl !== null) { c.pnl += m.pnl; if (m.status !== 'NO_SALES') c.costedRevenue += m.pnlRevenue; }
    if ((m.pnl ?? 0) < 0) c.lossModels++;
    cats.set(m.category, c);
  }
  const categories = [...cats.values()]
    .map(c => ({ ...c, share: revenue > 0 ? c.revenue / revenue : null, margin: c.costedRevenue > 0 ? c.pnl / c.costedRevenue : null, tacos: c.revenue > 0 ? c.adSpend / c.revenue : null }))
    .sort((a, b) => b.revenue - a.revenue);

  const coverage: Coverage = { totalDays: daysBetween(r), retailDays, segments: segments.map(s => ({ from: s.from, to: s.to, grain: s.grain })), adDataFrom: adWindow.from, adDataTo: adWindow.to, adComplete, adSources: segments.length ? ads.sources : [] };
  const notes: string[] = [];
  if (!segments.length) notes.push('No imported retail report lies fully inside this period. Upload the Monthly (or Weekly/Daily) Sales report for it to see P&L.');
  else if (retailDays < coverage.totalDays) notes.push(`Retail data covers ${retailDays} of ${coverage.totalDays} days; P&L and ad spend are for those days only.`);
  if (segments.length && !adComplete) {
    const gaps = ads.sources.filter(s => s.kind === 'api_partial');
    const first = gaps[0]?.from ?? r.from;
    const missing = [...ads.apiFirst].filter(([, f]) => f > first).map(([p, f]) => `${p} before ${f}`);
    notes.push(`Ad spend is incomplete for ${gaps.map(s => s.from === s.to ? s.from : `${s.from} – ${s.to}`).join(', ')}: the Ads API has no data for ${missing.join(', ') || 'some days'} and no billing statement covers that month yet, so P&L is overstated.`);
  }
  if (ads.statementSpend > 0) {
    const months = [...new Set(ads.sources.flatMap(s => (s.kind === 'statement' ? [s.month.slice(0, 7)] : [])))];
    notes.push(`Ads API costs are used wherever the API has them. For ${months.join(', ')} the API is missing days or ad types, so ${inrPlain(ads.statementSpend)} is taken from Amazon's billing statements (each campaign's bill minus what the API already holds), split across models by each campaign's products. That spend has no ad sales, so ACOS is not shown where it is used and status is judged on the days the API covers.`);
    if (ads.prorated) notes.push('Part of a statement month falls outside the retail data; its top-up is pro-rated by days.');
  }
  if (summary.modelsWithoutCost) notes.push(`${summary.modelsWithoutCost} selling model(s) have no cost for every ASIN; their sales and ad spend are excluded from P&L.`);
  if (ads.unallocated.spend > 0) notes.push('Ad spend that can’t be tied to a model (mostly Sponsored Brands) is deducted from the total P&L only.');

  return { period: r, coverage, summary, categories, models, notes };
}

/** Month-by-month P&L and sales for the last `months` calendar months (each month uses only files inside it). */
export async function pnlTrend(db: Db, profileId: string, today: string, months = 12) {
  const [meta, adWindow, cov, months_] = await Promise.all([modelMeta(db), adDataWindow(db, profileId), apiCoverage(db, profileId), statementMonths(db, profileId)]);
  const adCtx = { cov, months: months_ };
  const [y, m] = today.split('-').map(Number);
  const spans: Array<{ from: string; to: string; last: string }> = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const from = d.toISOString().slice(0, 10);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    spans.push({ from, to: last < today ? last : today, last });
  }
  const calendar = await retailCalendar(db, spans.map(s => ({ from: s.from, to: s.last })));
  const out = [];
  for (const [k, { from, to, last }] of spans.entries()) {
    const rep = await pnlReport(db, profileId, { from, to }, { meta, adWindow, adCtx });
    const cal = calendar.months[k];
    const allAds = (await db.query(
      `SELECT COALESCE(SUM(cost),0)::float8 spend, COALESCE(SUM(sales),0)::float8 sales FROM fact_campaign_daily WHERE profile_id=$1 AND date BETWEEN $2 AND $3`,
      [profileId, from, to])).rows[0];
    // Whole-month ad spend: every API cost there is, plus the statement for what the API lacks (if one is imported).
    const apiFull = apiCompleteFor(cov, { from, to });
    const topUp = !apiFull && months_.has(from)
      ? (await statementSpendByModel(db, profileId, [{ month: from, factor: 1, fill: apiMissing(cov, { from, to: last }) }])).total
      : undefined;
    const adSource = apiFull ? 'api' : topUp !== undefined ? 'statement' : Number(allAds.spend) > 0 ? 'api_partial' : 'none';
    out.push({
      month: from.slice(0, 7), from, to, daysInMonth: daysBetween({ from, to: last }), adSource,
      retailDays: rep.coverage.retailDays, adComplete: rep.coverage.adComplete,
      revenue: rep.coverage.retailDays ? rep.summary.revenue : null, units: rep.coverage.retailDays ? rep.summary.units : null,
      adSpendCovered: rep.summary.adSpend, adSalesCovered: rep.summary.adSales,
      pnl: rep.coverage.retailDays ? rep.summary.pnl : null, margin: rep.coverage.retailDays ? rep.summary.margin : null,
      tacos: rep.coverage.retailDays ? rep.summary.tacos : null,
      adSpendMonth: Number(allAds.spend) + (topUp ?? 0), adSalesMonth: topUp ? null : Number(allAds.sales),
      /** Report types the month is built from, and coarser reports (quarter / year to date) that contain it. */
      grains: cal.grains, insideReports: cal.insideReports
    });
  }
  // Coarser reports (quarter, year, custom) can be opened as their own period from the P&L page.
  const reports = calendar.reports.map(r => ({ id: r.id, grain: r.grain, from: r.from, to: r.to, fileName: r.fileName, revenue: r.revenue }));
  return { months: out, reports, adDataFrom: adWindow.from };
}
