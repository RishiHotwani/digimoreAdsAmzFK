import type { Db } from '../../db/tx';
import type { Range } from '../metrics/metrics.service';
import { adByModel } from '../pnl/pnl.service';
import type { AdProduct } from './statement-parser';

/**
 * Ad spend for P&L from two sources:
 *  - Ads API facts (fact_adv_product_daily): per day and ASIN, with ad sales. The most accurate source, so every
 *    API cost there is is always used.
 *  - Monthly billing statements (ad_statements): what Amazon billed per campaign for a calendar month, without ad
 *    sales. Only fills what the API lacks (its reports reach back ~60-95 days, SB/SD less than SP).
 *
 * Per calendar month of the requested ranges, for each ad type the API doesn't hold every day of: each campaign's
 * billed amount minus the API cost already counted for it that month (pro-rated by days when only part of the month
 * is asked for). Without a statement, those days stay missing and are flagged.
 */

export type AdRow = { model_code: string | null; spend: number; sales: number; orders: number; clicks: number; units: number };
export type ModelAd = AdRow & { statementSpend: number };

export type SpendSource =
  | { kind: 'api'; from: string; to: string }
  /** API where it has data, plus the statement for what it lacks in the `fill` ad types. */
  | { kind: 'statement'; from: string; to: string; month: string; factor: number; fill: AdProduct[] }
  | { kind: 'api_partial'; from: string; to: string };

export type ApiCoverage = Map<AdProduct, { first: string; last: string }>;

export async function apiCoverage(db: Db, profileId: string): Promise<ApiCoverage> {
  const rows = (await db.query(
    `SELECT ad_product, MIN(date)::text first, MAX(date)::text last FROM fact_campaign_daily WHERE profile_id=$1 GROUP BY 1`, [profileId])).rows;
  return new Map(rows.map(r => [r.ad_product as AdProduct, { first: r.first as string, last: r.last as string }]));
}

const PRODUCTS: AdProduct[] = ['SP', 'SB', 'SD'];
/** Ad types the API doesn't hold every day of the range for (including types it has never returned). */
export function apiMissing(cov: ApiCoverage, r: Range): AdProduct[] {
  return PRODUCTS.filter(p => { const c = cov.get(p); return !c || c.first > r.from || c.last < r.to; });
}

/** True when the API has data from `from` through `to` for every ad type it has ever returned. */
export function apiCompleteFor(cov: ApiCoverage, r: Range): boolean {
  if (!cov.size) return false;
  for (const { first, last } of cov.values()) if (first > r.from || last < r.to) return false;
  return true;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
const monthEnd = (d: string) => { const [y, m] = d.split('-').map(Number); return iso(new Date(Date.UTC(y, m, 0))); };
const days = (r: Range) => Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000) + 1;

/** Splits ranges at month boundaries. */
export function byMonth(ranges: Range[]): Array<Range & { month: string }> {
  const out: Array<Range & { month: string }> = [];
  for (const r of ranges) {
    let from = r.from;
    while (from <= r.to) {
      const end = monthEnd(from);
      const to = end < r.to ? end : r.to;
      out.push({ from, to, month: monthStart(from) });
      from = iso(new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000));
    }
  }
  return out;
}

/** Chooses the source for every month-piece of the ranges. Pure, so it can be unit-tested. */
export function chooseSources(ranges: Range[], cov: ApiCoverage, statementMonths: Set<string>): SpendSource[] {
  const out: SpendSource[] = [];
  for (const p of byMonth(ranges)) {
    if (apiCompleteFor(cov, p)) out.push({ kind: 'api', from: p.from, to: p.to });
    else if (statementMonths.has(p.month)) {
      out.push({ kind: 'statement', from: p.from, to: p.to, month: p.month, factor: days(p) / days({ from: p.month, to: monthEnd(p.month) }), fill: apiMissing(cov, p) });
    } else out.push({ kind: 'api_partial', from: p.from, to: p.to });
  }
  // Adjacent API pieces are merged so the API query stays small.
  return out.reduce<SpendSource[]>((acc, s) => {
    const prev = acc[acc.length - 1];
    if (prev && prev.kind === s.kind && s.kind !== 'statement' && Date.parse(s.from) - Date.parse(prev.to) === 86_400_000) prev.to = s.to;
    else acc.push({ ...s });
    return acc;
  }, []);
}

export async function statementMonths(db: Db, profileId: string): Promise<Set<string>> {
  const rows = (await db.query(`SELECT spend_month::text m FROM ad_statements WHERE profile_id=$1`, [profileId])).rows;
  return new Set(rows.map(r => r.m as string));
}

export type Allocation = 'api_asins' | 'ad_asins' | 'campaign_name' | 'unallocated';

/**
 * How each campaign's billed spend is split across models, best evidence first:
 *  1. the campaign's own spend by ASIN in the Ads API (any date it has);
 *  2. the ASINs on the campaign's ads in the entity snapshots (equal split);
 *  3. model codes written in the campaign name ("BT Speaker - D-1362 - SP", "Mic_D440 D450_SB…"), equal split;
 *  4. otherwise unallocated: deducted from the total P&L only, like unallocated API spend.
 * A null model key is the share on ASINs without a model code.
 */
export async function campaignWeights(db: Db, profileId: string, campaigns: Array<{ campaignId: string; name: string }>) {
  const ids = campaigns.map(c => c.campaignId);
  const out = new Map<string, { method: Allocation; weights: Map<string | null, number> }>();
  if (!ids.length) return out;

  const api = (await db.query(
    `WITH a AS (
       SELECT campaign_id, ad_product, ad_id, asin, cost FROM fact_adv_product_daily WHERE profile_id=$1 AND campaign_id = ANY($2::text[])
     ), sb AS (
       SELECT s.entity_id AS ad_id, x.asin, COUNT(*) OVER (PARTITION BY s.entity_id) AS n
         FROM snap_entity s CROSS JOIN LATERAL jsonb_array_elements_text(s.attrs->'asins') AS x(asin)
        WHERE s.profile_id=$1 AND s.entity_type='ad' AND s.ad_product='SB' AND s.valid_to IS NULL
     ), e AS (
       SELECT campaign_id, asin, cost AS w FROM a WHERE ad_product <> 'SB' AND asin IS NOT NULL
       UNION ALL
       SELECT a.campaign_id, sb.asin, a.cost / sb.n FROM a JOIN sb ON sb.ad_id = a.ad_id WHERE a.ad_product = 'SB'
     )
     SELECT e.campaign_id, pm.model_code, SUM(e.w)::float8 w FROM e LEFT JOIN product_master pm ON pm.asin = e.asin
      GROUP BY 1, 2 HAVING SUM(e.w) > 0`, [profileId, ids])).rows;
  for (const r of api) add(out, r.campaign_id, 'api_asins', r.model_code, Number(r.w));

  const rest = ids.filter(id => !out.has(id));
  if (rest.length) {
    // Latest version of every ad ever seen in the campaign (archived campaigns keep their closed versions).
    const snap = (await db.query(
      `WITH ads AS (
         SELECT DISTINCT ON (entity_id) campaign_id, attrs FROM snap_entity
          WHERE profile_id=$1 AND entity_type='ad' AND campaign_id = ANY($2::text[]) AND jsonb_typeof(attrs->'asins') = 'array'
          ORDER BY entity_id, valid_from DESC
       )
       SELECT ads.campaign_id, pm.model_code, SUM(1.0 / jsonb_array_length(ads.attrs->'asins'))::float8 w
         FROM ads CROSS JOIN LATERAL jsonb_array_elements_text(ads.attrs->'asins') AS x(asin)
         LEFT JOIN product_master pm ON pm.asin = x.asin
        WHERE jsonb_array_length(ads.attrs->'asins') > 0
        GROUP BY 1, 2`, [profileId, rest])).rows;
    for (const r of snap) add(out, r.campaign_id, 'ad_asins', r.model_code, Number(r.w));
  }

  const byName = campaigns.filter(c => !out.has(c.campaignId));
  if (byName.length) {
    const codes = (await db.query(`SELECT DISTINCT model_code FROM product_master WHERE model_code IS NOT NULL`)).rows.map(r => r.model_code as string);
    for (const c of byName) {
      const found = modelsInName(c.name, codes);
      if (found.length) for (const m of found) add(out, c.campaignId, 'campaign_name', m, 1);
      else out.set(c.campaignId, { method: 'unallocated', weights: new Map([[null, 1]]) });
    }
  }
  return out;
}

function add(out: Map<string, { method: Allocation; weights: Map<string | null, number> }>, id: string, method: Allocation, model: string | null, w: number) {
  const e = out.get(id) ?? { method, weights: new Map() };
  e.weights.set(model, (e.weights.get(model) ?? 0) + w);
  out.set(id, e);
}

/**
 * Model codes mentioned in a campaign name. Names write them as "D-1362", "D1362", "D-1362 Pro", or list several
 * ("D440 D450 D460", "D-\n430" once a wrapped line is joined). A bare code with variants ("D1210" → D-1210B/P/R)
 * maps to all of them.
 */
export function modelsInName(name: string, codes: string[]): string[] {
  const upper = codes.map(c => [c, c.toUpperCase()] as const);
  const found = new Set<string>();
  for (const m of name.toUpperCase().matchAll(/(?<![A-Z0-9])(D[A-Z]{0,3})\s?-?\s?(\d{2,4})(?![0-9])(\s?PRO\b)?/g)) {
    const base = `${m[1]}-${m[2]}`;
    const pro = upper.find(([, u]) => u === `${base} PRO`);
    if (m[3] && pro) { found.add(pro[0]); continue; }
    const exact = upper.find(([, u]) => u === base);
    if (exact) { found.add(exact[0]); continue; }
    // Variants: the base followed by a letter suffix (D-1210B) but not a longer number (D-12100).
    for (const [c, u] of upper) if (u.startsWith(base) && /^[A-Z]/.test(u.slice(base.length))) found.add(c);
  }
  return [...found];
}

/** Billed spend per model for statement month-pieces (spend × factor), split by campaignWeights.
 * With `fill`, only campaigns of those ad types count, and only the part of their bill the API hasn't already
 * recorded for the month (billed − API cost, never below zero): the top-up for days the API lacks.
 */
export async function statementSpendByModel(db: Db, profileId: string, parts: Array<{ month: string; factor: number; fill?: AdProduct[] }>) {
  const byModel = new Map<string, number>();
  let unallocated = 0;
  const byMethod: Record<Allocation, number> = { api_asins: 0, ad_asins: 0, campaign_name: 0, unallocated: 0 };
  if (!parts.length) return { byModel, unallocated, byMethod, total: 0 };
  const factor = new Map(parts.map(p => [p.month, p.factor]));
  const fill = new Map(parts.map(p => [p.month, p.fill ?? null]));
  const all = (await db.query(
    `SELECT s.spend_month::text AS month, c.campaign_id, c.campaign_name, c.ad_product, c.cost_inr::float8 AS cost,
            COALESCE((SELECT SUM(f.cost) FROM fact_campaign_daily f
                       WHERE f.profile_id = s.profile_id AND f.campaign_id = c.campaign_id
                         AND f.date BETWEEN s.spend_month AND (s.spend_month + INTERVAL '1 month - 1 day')::date), 0)::float8 AS api_cost
       FROM ad_statement_campaigns c JOIN ad_statements s ON s.id = c.statement_id
      WHERE s.profile_id=$1 AND s.spend_month = ANY($2::date[])`, [profileId, [...factor.keys()]])).rows as
    Array<{ month: string; campaign_id: string; campaign_name: string; ad_product: AdProduct; cost: number; api_cost: number }>;
  const rows = all.flatMap(r => {
    const f = fill.get(r.month);
    if (!f) return [r];
    if (!f.includes(r.ad_product)) return [];
    // A campaign the API has nothing for keeps its bill as is, credits (negative lines) included.
    if (r.api_cost === 0) return [r];
    return r.cost > r.api_cost ? [{ ...r, cost: r.cost - r.api_cost }] : [];
  });
  const uniq = new Map(rows.map(r => [r.campaign_id, r.campaign_name]));
  const weights = await campaignWeights(db, profileId, [...uniq].map(([campaignId, name]) => ({ campaignId, name })));
  let total = 0;
  for (const r of rows) {
    const spend = r.cost * (factor.get(r.month) ?? 0);
    total += spend;
    const w = weights.get(r.campaign_id)!;
    byMethod[w.method] += spend;
    const sum = [...w.weights.values()].reduce((a, b) => a + b, 0);
    for (const [model, x] of w.weights) {
      const share = spend * x / sum;
      if (model) byModel.set(model, (byModel.get(model) ?? 0) + share);
      else unallocated += share;
    }
  }
  return { byModel, unallocated, byMethod, total };
}

/**
 * Drop-in for adByModel that tops up with billing statements where the API lacks days. Statement spend carries no ad sales, orders or clicks,
 * so `statementSpend` says how much of each model's spend has no matching sales figure (ACOS can't be judged on it).
 */
export async function combinedAdByModel(db: Db, profileId: string, ranges: Range[], ctx?: { cov?: ApiCoverage; months?: Set<string> }) {
  const [cov, months] = await Promise.all([ctx?.cov ?? apiCoverage(db, profileId), ctx?.months ?? statementMonths(db, profileId)]);
  const sources = chooseSources(ranges, cov, months);
  // The API is used for every day it has data; statements only add what it lacks.
  const apiRanges = ranges;
  const stmtParts = sources.flatMap(s => (s.kind === 'statement' ? [{ month: s.month, factor: s.factor, fill: s.fill }] : []));
  const [api, stmt] = await Promise.all([adByModel(db, profileId, apiRanges), statementSpendByModel(db, profileId, stmtParts)]);

  const byModel = new Map<string, ModelAd>();
  for (const [code, a] of api.byModel) byModel.set(code, { ...a, spend: Number(a.spend), sales: Number(a.sales), orders: Number(a.orders), clicks: Number(a.clicks), units: Number(a.units), statementSpend: 0 });
  for (const [code, spend] of stmt.byModel) {
    const a = byModel.get(code) ?? { model_code: code, spend: 0, sales: 0, orders: 0, clicks: 0, units: 0, statementSpend: 0 };
    a.spend += spend; a.statementSpend += spend;
    byModel.set(code, a);
  }
  return {
    byModel,
    unallocated: { spend: api.unallocated.spend + stmt.unallocated, sales: api.unallocated.sales },
    sources,
    /** First day the API has, per ad type. */
    apiFirst: new Map([...cov].map(([p, c]) => [p, c.first] as const)),
    statementSpend: stmt.total,
    statementByMethod: stmt.byMethod,
    /** Every day is covered by complete API data or a statement. */
    complete: ranges.length > 0 && sources.every(s => s.kind !== 'api_partial'),
    /** Some statement spend was pro-rated over part of a month. */
    prorated: sources.some(s => s.kind === 'statement' && s.factor < 1)
  };
}
