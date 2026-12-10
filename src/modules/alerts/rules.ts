import type { Db } from '../../db/tx';
import { MATURING_DAYS } from '../metrics/metrics.service';
import { modelPnl } from '../pnl/pnl.service';
import { toGuidance } from '../pnl/guidance';
import { isZeroSaleWaste, median, robustZ, sameWeekdayBaseline } from '../metrics/stats';
import type { AlertSettings } from '../settings/settings.service';
import { classifyDelivery, describeAnomaly, inr, isAccountReason, isNegated, pct, problemReasons, reasonText, type CampaignDelivery, type Detection, type Negative } from './logic';

export type RuleContext = { db: Db; profileId: string; today: string; settings: AlertSettings };
export type Rule = { key: string; description: string; run: (ctx: RuleContext) => Promise<Detection[]> };

const DAY = 86400_000;
export const addDays = (date: string, n: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
/** Last day whose attributed orders are (nearly) final. */
export const maturedTo = (today: string) => addDays(today, -(MATURING_DAYS + 1));

/** Average daily ad sales/spend per campaign over matured days — the ₹ at risk when a campaign stops. */
async function campaignDailyRates(ctx: RuleContext, days: number) {
  const to = maturedTo(ctx.today), from = addDays(to, -(days - 1));
  const r = await ctx.db.query(
    `SELECT campaign_id, SUM(sales)::float8 / $4 AS daily_sales, SUM(cost)::float8 / $4 AS daily_spend
       FROM fact_campaign_daily WHERE profile_id=$1 AND date BETWEEN $2 AND $3 GROUP BY 1`, [ctx.profileId, from, to, days]);
  return new Map(r.rows.map(x => [x.campaign_id as string, { sales: Number(x.daily_sales), spend: Number(x.daily_spend) }]));
}

// ---------------------------------------------------------------------------------------------------------------------
const delivery: Rule = {
  key: 'delivery',
  description: 'Enabled campaigns that Amazon reports as not delivering (payment, policy, eligibility…)',
  async run(ctx) {
    const rates = await campaignDailyRates(ctx, ctx.settings.delivery.salesLookbackDays);
    const rows = (await ctx.db.query(
      `SELECT entity_id, label, ad_product, attrs->'deliveryReasons' AS reasons, attrs->>'deliveryStatus' AS status
         FROM snap_entity WHERE profile_id=$1 AND entity_type='campaign' AND valid_to IS NULL AND state='ENABLED'`, [ctx.profileId])).rows;
    const notDelivering: CampaignDelivery[] = rows
      .filter(r => r.status === 'NOT_DELIVERING')
      .map(r => ({ campaignId: r.entity_id, name: r.label, adProduct: r.ad_product, reasons: problemReasons(r.reasons), dailySales: rates.get(r.entity_id)?.sales ?? 0, dailySpend: rates.get(r.entity_id)?.spend ?? 0 }))
      .filter(c => c.reasons.length);
    const { accountReasons, affected, campaignLevel } = classifyDelivery(notDelivering, rows.length, ctx.settings.delivery.accountShare);
    const out: Detection[] = [];

    if (accountReasons.length) {
      const dailySales = affected.reduce((s, c) => s + c.dailySales, 0);
      const dailySpend = affected.reduce((s, c) => s + c.dailySpend, 0);
      const usage = (await ctx.db.query(`SELECT MAX(usage_updated_at) AS last FROM fact_budget_usage WHERE profile_id=$1`, [ctx.profileId])).rows[0]?.last ?? null;
      out.push({
        entityType: 'account', entityId: ctx.profileId, entityLabel: 'Advertising account',
        severity: 'critical', intent: 'restore_delivery', impactInr: dailySales * 7,
        explanation: `${affected.length} of ${rows.length} enabled campaigns are not delivering: ${accountReasons.map(reasonText).join('; ')}. ` +
          `These campaigns normally bring ${inr(dailySales)} of ad sales a day on ${inr(dailySpend)} spend.`,
        inputs: { reasons: accountReasons, affectedCampaigns: affected.length, enabledCampaigns: rows.length, dailySales, dailySpend, lastBudgetUsageUpdate: usage }
      });
    }
    for (const c of campaignLevel) {
      out.push({
        entityType: 'campaign', entityId: c.campaignId, entityLabel: c.name,
        severity: c.dailySales * 7 >= 10_000 ? 'critical' : 'attention', intent: 'restore_delivery', impactInr: c.dailySales * 7,
        explanation: `Campaign is enabled but not delivering: ${c.reasons.map(reasonText).join('; ')}. It normally brings ${inr(c.dailySales)} of ad sales a day.`,
        inputs: { reasons: c.reasons, adProduct: c.adProduct, dailySales: c.dailySales, dailySpend: c.dailySpend }
      });
    }

    // Ad-level problems (policy, stock, eligibility) inside campaigns that are otherwise fine.
    const accountSet = new Set(accountReasons);
    const ads = (await ctx.db.query(
      `SELECT a.entity_id, a.label, a.ad_product, a.campaign_id, a.attrs->'deliveryReasons' AS reasons, c.label AS campaign
         FROM snap_entity a JOIN snap_entity c ON c.profile_id=a.profile_id AND c.entity_type='campaign' AND c.entity_id=a.campaign_id AND c.valid_to IS NULL AND c.state='ENABLED'
        WHERE a.profile_id=$1 AND a.entity_type='ad' AND a.valid_to IS NULL AND a.state='ENABLED' AND a.attrs->>'deliveryStatus'='NOT_DELIVERING'`, [ctx.profileId])).rows;
    const adSales = new Map((await ctx.db.query(
      `SELECT ad_id, SUM(sales)::float8 / $4 AS daily FROM fact_adv_product_daily WHERE profile_id=$1 AND date BETWEEN $2 AND $3 GROUP BY 1`,
      [ctx.profileId, addDays(maturedTo(ctx.today), -13), maturedTo(ctx.today), 14])).rows.map(r => [r.ad_id as string, Number(r.daily)]));
    for (const a of ads) {
      // Ad snapshots refresh less often than campaigns: an account-wide reason left on an ad (e.g. a payment failure
      // that has since been fixed) is not an ad problem.
      const reasons = problemReasons(a.reasons).filter(r => !accountSet.has(r) && !isAccountReason(r) && !r.startsWith('CAMPAIGN_'));
      if (!reasons.length) continue;
      const daily = adSales.get(a.entity_id) ?? 0;
      out.push({
        entityType: 'ad', entityId: a.entity_id, entityLabel: a.label ? `${a.label} · ${a.campaign}` : a.campaign,
        severity: 'attention', intent: 'restore_delivery', impactInr: daily * 7,
        explanation: `Ad not delivering: ${reasons.map(reasonText).join('; ')}.${daily > 0 ? ` It brought ${inr(daily)} of ad sales a day.` : ''}`,
        inputs: { reasons, adProduct: a.ad_product, campaignId: a.campaign_id, dailySales: daily }
      });
    }
    return out;
  }
};

// ---------------------------------------------------------------------------------------------------------------------
async function accountCvr(ctx: RuleContext, from: string, to: string) {
  const r = await ctx.db.query(
    `SELECT ad_product, SUM(purchases)::float8 / NULLIF(SUM(clicks), 0) AS cvr FROM fact_campaign_daily WHERE profile_id=$1 AND date BETWEEN $2 AND $3 GROUP BY 1`,
    [ctx.profileId, from, to]);
  return new Map(r.rows.map(x => [x.ad_product as string, x.cvr === null ? null : Number(x.cvr)]));
}

const zeroSaleTargets: Rule = {
  key: 'zero_sale_target',
  description: 'Enabled keywords/targets with statistically significant clicks and no orders (matured days only)',
  async run(ctx) {
    const s = ctx.settings.waste;
    const to = maturedTo(ctx.today), from = addDays(to, -(s.lookbackDays - 1));
    const cvr = await accountCvr(ctx, from, to);
    const rows = (await ctx.db.query(
      `SELECT f.target_id, f.ad_product, f.campaign_id, f.ad_group_id, MAX(f.target_text) AS text, MAX(f.match_type) AS match_type,
              SUM(f.clicks)::int clicks, SUM(f.cost)::float8 spend, SUM(f.purchases)::int orders, MAX(c.label) AS campaign
         FROM fact_target_daily f
         JOIN snap_entity t ON t.profile_id=f.profile_id AND t.entity_id=f.target_id AND t.entity_type IN ('keyword','target') AND t.valid_to IS NULL AND t.state='ENABLED'
         JOIN snap_entity c ON c.profile_id=f.profile_id AND c.entity_id=f.campaign_id AND c.entity_type='campaign' AND c.valid_to IS NULL AND c.state='ENABLED'
        WHERE f.profile_id=$1 AND f.date BETWEEN $2 AND $3
        GROUP BY 1,2,3,4 HAVING SUM(f.purchases)=0 AND SUM(f.cost) >= $4`, [ctx.profileId, from, to, s.minSpend])).rows;
    return rows.flatMap(r => {
      const target = cvr.get(r.ad_product);
      if (!target || !isZeroSaleWaste({ clicks: r.clicks, orders: 0, spend: r.spend }, { targetCvr: target, confidence: s.confidence, maxSpendWithoutOrder: s.maxSpendWithoutOrder })) return [];
      const weekly = r.spend * 7 / s.lookbackDays;
      const expected = r.clicks * target;
      return [{
        entityType: 'target', entityId: r.target_id, entityLabel: `${r.text ?? r.target_id}${r.match_type ? ` [${r.match_type}]` : ''} · ${r.campaign}`,
        severity: weekly >= s.criticalWeeklyInr ? 'critical' : 'attention', intent: 'reduce_waste', impactInr: weekly,
        explanation: `${inr(r.spend)} spent on ${r.clicks} clicks in ${s.lookbackDays} days with no orders. At the ${r.ad_product} average conversion of ${pct(target)} about ${expected.toFixed(1)} orders were expected. Lower the bid or pause.`,
        inputs: { window: { from, to }, clicks: r.clicks, spend: r.spend, adProduct: r.ad_product, accountCvr: target, expectedOrders: expected, campaignId: r.campaign_id, adGroupId: r.ad_group_id }
      } satisfies Detection];
    });
  }
};

const zeroSaleSearchTerms: Rule = {
  key: 'zero_sale_search_term',
  description: 'Customer search terms with significant clicks, no orders, and no negative keyword yet',
  async run(ctx) {
    const s = ctx.settings.waste;
    const to = maturedTo(ctx.today), from = addDays(to, -(s.lookbackDays - 1));
    const cvr = await accountCvr(ctx, from, to);
    const rows = (await ctx.db.query(
      `SELECT f.ad_product, f.campaign_id, f.ad_group_id, lower(f.search_term) AS term, SUM(f.clicks)::int clicks, SUM(f.cost)::float8 spend, MAX(c.label) campaign
         FROM fact_search_term_daily f
         JOIN snap_entity c ON c.profile_id=f.profile_id AND c.entity_id=f.campaign_id AND c.entity_type='campaign' AND c.valid_to IS NULL AND c.state='ENABLED'
        WHERE f.profile_id=$1 AND f.date BETWEEN $2 AND $3 AND f.search_term <> '*'
          -- A term identical to its own target (exact keyword, or the ASIN of a product target) is the target itself:
          -- the zero_sale_target rule already covers that spend, so counting it here would double the waste.
          AND lower(coalesce(f.target_text, '')) NOT IN (lower(f.search_term), 'asin="' || lower(f.search_term) || '"')
        GROUP BY 1,2,3,4 HAVING SUM(f.purchases)=0 AND SUM(f.cost) >= $4`, [ctx.profileId, from, to, s.minSpend])).rows;
    if (!rows.length) return [];
    const negatives: Negative[] = (await ctx.db.query(
      `SELECT entity_type, campaign_id, ad_group_id, attrs->>'matchType' AS match_type, label FROM snap_entity
        WHERE profile_id=$1 AND valid_to IS NULL AND state='ENABLED' AND entity_type IN ('negative_keyword','campaign_negative_keyword','negative_target','campaign_negative_target')`,
      [ctx.profileId])).rows.map(n => ({ scope: n.entity_type.startsWith('campaign_') ? 'campaign' : 'ad_group', campaignId: n.campaign_id, adGroupId: n.ad_group_id, matchType: n.match_type, text: n.label ?? '' }));
    return rows.flatMap(r => {
      const target = cvr.get(r.ad_product);
      if (!target || isNegated(r.term, r.campaign_id, r.ad_group_id, negatives)) return [];
      if (!isZeroSaleWaste({ clicks: r.clicks, orders: 0, spend: r.spend }, { targetCvr: target, confidence: s.confidence, maxSpendWithoutOrder: s.maxSpendWithoutOrder })) return [];
      const weekly = r.spend * 7 / s.lookbackDays;
      const isAsin = /^b0[a-z0-9]{8}$/.test(r.term);
      return [{
        entityType: 'search_term', entityId: `${r.campaign_id}|${r.ad_group_id}|${r.term}`, entityLabel: `"${r.term}" · ${r.campaign}`,
        severity: weekly >= s.criticalWeeklyInr ? 'critical' : 'attention', intent: 'reduce_waste', impactInr: weekly,
        explanation: `${inr(r.spend)} spent on ${r.clicks} clicks for ${isAsin ? 'product page' : 'search'} "${r.term}" in ${s.lookbackDays} days with no orders. ${isAsin ? 'Add it as a negative product target.' : 'If it is irrelevant, add it as a negative exact keyword; if it is a core search for this product, check price, listing and bid instead of negating.'}`,
        inputs: { window: { from, to }, term: r.term, clicks: r.clicks, spend: r.spend, adProduct: r.ad_product, accountCvr: target, campaignId: r.campaign_id, adGroupId: r.ad_group_id }
      } satisfies Detection];
    });
  }
};

// ---------------------------------------------------------------------------------------------------------------------
const spendAnomaly: Rule = {
  key: 'spend_anomaly',
  description: "Yesterday's total spend far outside the same-weekday range (robust z-score)",
  async run(ctx) {
    const a = ctx.settings.anomaly;
    const target = addDays(ctx.today, -1);
    const series = (await ctx.db.query(
      `SELECT g.d::date::text AS date, COALESCE(SUM(f.cost), 0)::float8 AS value
         FROM generate_series($2::date, $3::date, '1 day') g(d) LEFT JOIN fact_campaign_daily f ON f.profile_id=$1 AND f.date=g.d::date
        GROUP BY 1 ORDER BY 1`, [ctx.profileId, addDays(target, -7 * a.weeks), target])).rows as Array<{ date: string; value: number }>;
    const covered = (await ctx.db.query(`SELECT MIN(date)::text AS first, MAX(date)::text AS last FROM fact_campaign_daily WHERE profile_id=$1`, [ctx.profileId])).rows[0];
    if (!covered?.last || covered.last < target) return []; // yesterday not imported yet — stale-data rule covers this
    const history = series.filter(p => p.date >= covered.first);
    const value = history.find(p => p.date === target)?.value ?? 0;
    const baseline = sameWeekdayBaseline(history, target);
    const z = robustZ(baseline, value, a.minPoints);
    if (z === null || Math.abs(z) < a.z) return [];
    const med = median(baseline)!;
    const { direction, change } = describeAnomaly(value, med, z);
    const weekday = new Date(`${target}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' });
    return [{
      entityType: 'account_day', entityId: target, entityLabel: `Total spend on ${target}`,
      severity: direction === 'drop' && (change ?? 0) <= -0.5 ? 'critical' : 'attention',
      intent: direction === 'drop' ? 'restore_delivery' : 'protect_margin',
      impactInr: Math.abs(value - med),
      explanation: `Spend on ${target} was ${inr(value)}, ${change === null ? '' : `${pct(Math.abs(change), 0)} ${direction === 'drop' ? 'below' : 'above'} `}the usual ${weekday} level of ${inr(med)} (z = ${z.toFixed(1)}). ` +
        (direction === 'drop' ? 'Check delivery, budgets and payment.' : 'Check for bid or budget changes and whether sales rose too.'),
      inputs: { date: target, value, baselineMedian: med, baseline, z }
    } satisfies Detection];
  }
};

// ---------------------------------------------------------------------------------------------------------------------
const budgetCapped: Rule = {
  key: 'budget_capped_profitable',
  description: 'Campaigns that run out of budget while their ACOS is within target (Amazon missed-sales estimate)',
  async run(ctx) {
    const b = ctx.settings.budgetCapped;
    const to = maturedTo(ctx.today), from = addDays(to, -(b.acosLookbackDays - 1));
    const rows = (await ctx.db.query(
      `WITH latest AS (SELECT MAX(observed_date) d FROM fact_budget_recommendation WHERE profile_id=$1)
       SELECT r.campaign_id, c.label, (c.attrs->>'budget')::float8 AS budget, r.suggested_budget::float8 AS suggested, r.missed_opportunities m,
              p.spend, p.sales
         FROM fact_budget_recommendation r JOIN latest ON r.observed_date = latest.d
         JOIN snap_entity c ON c.profile_id=r.profile_id AND c.entity_type='campaign' AND c.entity_id=r.campaign_id AND c.valid_to IS NULL AND c.state='ENABLED'
         LEFT JOIN (SELECT campaign_id, SUM(cost)::float8 spend, SUM(sales)::float8 sales FROM fact_campaign_daily WHERE profile_id=$1 AND date BETWEEN $2 AND $3 GROUP BY 1) p ON p.campaign_id=r.campaign_id
        WHERE r.profile_id=$1`, [ctx.profileId, from, to])).rows;
    return rows.flatMap(r => {
      const m = r.m ?? {};
      const inBudget = Number(m.percentTimeInBudget);
      if (!(inBudget < b.maxTimeInBudget) || !r.sales) return [];
      const acos = r.spend / r.sales;
      if (acos > ctx.settings.targetAcos) return [];
      const lo = Number(m.estimatedMissedSalesLower ?? 0), hi = Number(m.estimatedMissedSalesUpper ?? 0);
      const mid = (lo + hi) / 2;
      if (mid < b.minWeeklyMissedSales) return [];
      return [{
        entityType: 'campaign', entityId: r.campaign_id, entityLabel: r.label,
        severity: 'opportunity', intent: 'scale_profitable', impactInr: mid,
        explanation: `Ran within budget only ${pct(inBudget, 0)} of the time (${m.startDate}–${m.endDate}) at ${pct(acos)} ACOS (target ${pct(ctx.settings.targetAcos, 0)}). ` +
          `Amazon estimates ${inr(lo)}–${inr(hi)} of missed sales per week. Budget ${inr(r.budget ?? 0)}${r.suggested ? `, Amazon suggests ${inr(r.suggested)}` : ''}.`,
        inputs: { percentTimeInBudget: inBudget, acos, targetAcos: ctx.settings.targetAcos, missedSalesLower: lo, missedSalesUpper: hi, budget: r.budget, suggestedBudget: r.suggested, window: { from, to } }
      } satisfies Detection];
    });
  }
};

// ---------------------------------------------------------------------------------------------------------------------
const staleData: Rule = {
  key: 'stale_data',
  description: 'Data sources that have not refreshed on schedule (numbers on the dashboard may be out of date)',
  async run(ctx) {
    const s = ctx.settings.stale;
    const out: Detection[] = [];
    const latest = (await ctx.db.query(`SELECT MAX(date)::text AS d FROM fact_campaign_daily WHERE profile_id=$1`, [ctx.profileId])).rows[0]?.d as string | null;
    if (!latest || latest < addDays(ctx.today, -s.reportLagDays)) {
      out.push({ entityType: 'source', entityId: 'reports', entityLabel: 'Performance reports', severity: 'attention', intent: 'data_quality', impactInr: null,
        explanation: `Latest performance data is for ${latest ?? 'no date'}; expected ${addDays(ctx.today, -1)}. Check that the worker is running.`, inputs: { latest } });
    }
    const status = new Map((await ctx.db.query(`SELECT source, last_success_at FROM sync_status WHERE profile_id=$1`, [ctx.profileId])).rows.map(r => [r.source as string, r.last_success_at as Date | null]));
    const ageMin = (src: string) => { const t = status.get(src); return t ? (Date.now() - new Date(t).getTime()) / 60_000 : Infinity; };
    if (ageMin('budget_usage') > s.budgetUsageMaxMinutes) {
      out.push({ entityType: 'source', entityId: 'budget_usage', entityLabel: 'Budget pacing', severity: 'attention', intent: 'data_quality', impactInr: null,
        explanation: `Budget usage has not been read for ${Number.isFinite(ageMin('budget_usage')) ? `${Math.round(ageMin('budget_usage'))} min` : 'ever'}; pacing and delivery checks are blind.`, inputs: { minutes: ageMin('budget_usage') } });
    }
    if (ageMin('snapshot:campaigns') > s.snapshotMaxHours * 60) {
      out.push({ entityType: 'source', entityId: 'snapshot:campaigns', entityLabel: 'Campaign settings snapshot', severity: 'attention', intent: 'data_quality', impactInr: null,
        explanation: `Campaign settings were last captured ${Math.round(ageMin('snapshot:campaigns') / 60)} h ago; the change log and delivery checks may be behind.`, inputs: { minutes: ageMin('snapshot:campaigns') } });
    }
    const failed = (await ctx.db.query(`SELECT report_key, COUNT(*)::int n FROM report_jobs WHERE profile_id=$1 AND status='failed' AND updated_at > NOW() - interval '7 days' GROUP BY 1`, [ctx.profileId])).rows;
    if (failed.length) {
      out.push({ entityType: 'source', entityId: 'report_jobs', entityLabel: 'Report downloads', severity: 'attention', intent: 'data_quality', impactInr: null,
        explanation: `${failed.reduce((s2, f) => s2 + f.n, 0)} report download(s) failed in the last 7 days (${failed.map(f => f.report_key).join(', ')}); some days may be missing.`, inputs: { failed } });
    }
    return out;
  }
};

// ---------------------------------------------------------------------------------------------------------------------
/**
 * Models whose ads run above the profitable ACOS. Alerts are visible to ads managers, so this rule speaks only in the
 * rounded-down ACOS ceiling (option 3) — never exact break-even, P&L ₹ or cost. Impact = weekly spend above the ceiling.
 */
const modelAboveCeiling: Rule = {
  key: 'model_above_acos_ceiling',
  description: 'Products whose advertising runs above the ACOS they can afford (from costs and selling price)',
  async run(ctx) {
    const to = maturedTo(ctx.today), from = addDays(to, -13);
    const r = await modelPnl(ctx.db, ctx.profileId, { from, to });
    return r.models.flatMap(m => {
      const g = toGuidance(m);
      if (g.acosCeiling === null || g.ad.acos === null || m.ad.spend < 5000) return [];
      if (!['REDUCE', 'PAUSE'].includes(g.status)) return [];
      const excess = g.acosCeiling === 0 ? m.ad.spend : Math.max(m.ad.spend - g.acosCeiling * m.ad.sales, 0);
      if (excess <= 0) return [];
      const weekly = excess / 2;
      const ceilingText = g.acosCeiling === 0 ? 'This product loses money even before advertising' : `Affordable ACOS is under ${Math.round(g.acosCeiling * 100)}%`;
      return [{
        entityType: 'model', entityId: m.modelCode, entityLabel: m.modelCode,
        severity: g.status === 'PAUSE' ? 'critical' : 'attention', intent: 'protect_margin', impactInr: weekly,
        explanation: `${ceilingText}; ads ran at ${pct(g.ad.acos)} on ${inr(m.ad.spend)} spend in the last 14 matured days. ` +
          (g.acosCeiling === 0 ? 'Keep spend minimal and review price or cost with the Director.' : `Cut bids/budgets on its weakest campaigns until ACOS is back under ${Math.round(g.acosCeiling * 100)}%.`),
        inputs: { window: { from, to }, status: g.status, acosCeiling: g.acosCeiling, acos: g.ad.acos, spend: m.ad.spend, sales: m.ad.sales, weeklySpendAboveCeiling: weekly }
      } satisfies Detection];
    });
  }
};

export const RULES: Rule[] = [delivery, zeroSaleTargets, zeroSaleSearchTerms, spendAnomaly, budgetCapped, modelAboveCeiling, staleData];
