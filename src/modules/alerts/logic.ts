/** Pure decision logic for alert rules (no I/O) — unit-tested in tests/alerts.test.ts. */

export type Severity = 'critical' | 'attention' | 'opportunity';
export type Intent = 'reduce_waste' | 'improve_rank' | 'scale_profitable' | 'protect_margin' | 'data_quality' | 'restore_delivery';

export type Detection = {
  entityType: string;
  entityId: string;
  entityLabel: string | null;
  severity: Severity;
  intent: Intent;
  /** ₹ per week at stake — one scale for every rule so the queue can be sorted by money. */
  impactInr: number | null;
  explanation: string;
  inputs: Record<string, unknown>;
};

export const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
export const pct = (n: number, digits = 1) => `${(n * 100).toFixed(digits)}%`;

// ---------- Delivery ----------
/** Reasons that are intentional or handled by another rule — never a delivery alert. */
const BENIGN_REASONS = new Set([
  'CAMPAIGN_PAUSED', 'CAMPAIGN_ARCHIVED', 'CAMPAIGN_END_DATE_REACHED', 'CAMPAIGN_PENDING_START_DATE', 'PENDING_START_DATE',
  'PORTFOLIO_PAUSED', 'PORTFOLIO_ARCHIVED', 'PORTFOLIO_END_DATE_REACHED', 'PORTFOLIO_PENDING_START_DATE',
  'AD_GROUP_PAUSED', 'AD_GROUP_ARCHIVED', 'AD_PAUSED', 'AD_ARCHIVED',
  'CAMPAIGN_OUT_OF_BUDGET' // budget exhaustion is the budget-capped rule's job
]);
/** Reasons that by definition affect the whole advertiser account. */
const ACCOUNT_REASONS = new Set(['ADVERTISER_PAYMENT_FAILURE', 'ADVERTISER_OUT_OF_BUDGET', 'ADVERTISER_ACCOUNT_OUT_OF_BUDGET', 'ADVERTISER_SUSPENDED', 'ADVERTISER_POLICING_SUSPENDED', 'ADVERTISER_ARCHIVED']);

/** Account-wide reasons are judged from campaigns only; on an ad they never mean an ad-level problem. */
export const isAccountReason = (r: string) => ACCOUNT_REASONS.has(r) || r.startsWith('ADVERTISER_');

export const REASON_TEXT: Record<string, string> = {
  ADVERTISER_PAYMENT_FAILURE: 'Payment failed on the advertising account — check the payment method in the Ads console',
  ADVERTISER_OUT_OF_BUDGET: 'The account-level budget is used up',
  ADVERTISER_ACCOUNT_OUT_OF_BUDGET: 'The account-level budget is used up',
  AD_POLICING_SUSPENDED: 'Amazon moderation suspended this ad',
  AD_GROUP_POLICING_CREATIVE_REJECTED: 'Amazon moderation rejected this creative',
  PRODUCT_OUT_OF_STOCK: 'The advertised product is out of stock',
  NOT_BUYABLE: 'The product has no Buy Box / is not buyable',
  INELIGIBLE: 'The product is not eligible for advertising'
};
export const reasonText = (r: string) => REASON_TEXT[r] ?? r.toLowerCase().replace(/_/g, ' ');

export function problemReasons(reasons: unknown): string[] {
  return (Array.isArray(reasons) ? reasons : []).filter((r): r is string => typeof r === 'string' && !BENIGN_REASONS.has(r));
}

export type CampaignDelivery = { campaignId: string; name: string | null; adProduct: string; reasons: string[]; dailySales: number; dailySpend: number };

/**
 * Splits not-delivering enabled campaigns into account-level problems (one alert) and campaign-level ones.
 * A reason is account-level when it is known to be, or when it hits ≥ accountShare of enabled campaigns.
 */
export function classifyDelivery(campaigns: CampaignDelivery[], enabledCount: number, accountShare: number) {
  const byReason = new Map<string, CampaignDelivery[]>();
  for (const c of campaigns) for (const r of c.reasons) byReason.set(r, [...(byReason.get(r) ?? []), c]);
  const accountReasons = [...byReason.entries()]
    .filter(([r, cs]) => ACCOUNT_REASONS.has(r) || (enabledCount > 0 && cs.length / enabledCount >= accountShare))
    .map(([r]) => r);
  const account = new Set(accountReasons);
  const campaignLevel = campaigns
    .map(c => ({ ...c, reasons: c.reasons.filter(r => !account.has(r)) }))
    .filter(c => c.reasons.length > 0);
  const affected = campaigns.filter(c => c.reasons.some(r => account.has(r)));
  return { accountReasons, affected, campaignLevel };
}

// ---------- Search-term negation ----------
export type Negative = { scope: 'campaign' | 'ad_group'; campaignId: string; adGroupId: string | null; matchType: string | null; text: string };

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** True when an enabled negative already blocks `term` for this campaign / ad group. */
export function isNegated(term: string, campaignId: string, adGroupId: string, negatives: Negative[]): boolean {
  const t = norm(term);
  return negatives.some(n => {
    if (n.campaignId !== campaignId) return false;
    if (n.scope === 'ad_group' && n.adGroupId !== adGroupId) return false;
    const x = norm(n.text);
    const mt = (n.matchType ?? '').toUpperCase();
    if (mt.includes('PHRASE')) return ` ${t} `.includes(` ${x} `);
    return t === x; // EXACT, or ASIN product-target negatives
  });
}

// ---------- Anomaly ----------
export function describeAnomaly(value: number, baselineMedian: number, z: number) {
  const change = baselineMedian > 0 ? value / baselineMedian - 1 : null;
  return { direction: z < 0 ? 'drop' as const : 'spike' as const, change };
}
