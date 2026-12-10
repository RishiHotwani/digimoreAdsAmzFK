import { idString } from '../../integrations/amazon-ads/safe-json';

/**
 * v3 report templates (column sets validated live, see docs/API-VALIDATION.md) and normalisers that map raw
 * report rows onto fact-table columns. Every metric is 14-day, click-attributed (SD view-inclusive kept apart).
 */

export type AdProduct = 'SP' | 'SB' | 'SD';
export type FactTable =
  | 'fact_campaign_daily' | 'fact_placement_daily' | 'fact_target_daily'
  | 'fact_search_term_daily' | 'fact_adv_product_daily' | 'fact_purchased_product_daily';

type Raw = Record<string, unknown>;
type Row = Record<string, unknown>;

export type ReportDef = {
  key: string;
  adProduct: AdProduct;
  amazonAdProduct: 'SPONSORED_PRODUCTS' | 'SPONSORED_BRANDS' | 'SPONSORED_DISPLAY';
  reportTypeId: string;
  groupBy: string[];
  columns: string[];
  table: FactTable;
  /** Columns written to the table (order irrelevant; must match normalise() keys). */
  tableColumns: string[];
  normalise: (r: Raw, profileId: string) => Row;
};

const num = (v: unknown): number => (v === null || v === undefined || v === '' ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));
const str = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));
/** API sends top-of-search impression share as a percentage (e.g. 5.51); store as fraction. */
const pctToFraction = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v) / 100);

const TRAFFIC = ['impressions', 'clicks', 'cost'];
const traffic = (r: Raw) => ({ impressions: num(r.impressions), clicks: num(r.clicks), cost: num(r.cost) });

const CAMPAIGN_COLS = ['profile_id', 'date', 'ad_product', 'campaign_id', 'campaign_name', 'campaign_status', 'budget_amount', 'budget_type', 'bidding_strategy',
  'impressions', 'clicks', 'cost', 'purchases', 'sales', 'units', 'purchases_same_sku', 'sales_same_sku', 'purchases_incl_views', 'sales_incl_views',
  'ntb_purchases', 'ntb_sales', 'top_of_search_is'];
const TARGET_COLS = ['profile_id', 'date', 'ad_product', 'campaign_id', 'ad_group_id', 'target_id', 'target_text', 'match_type', 'target_type', 'bid',
  'impressions', 'clicks', 'cost', 'purchases', 'sales', 'units', 'top_of_search_is'];
const TERM_COLS = ['profile_id', 'date', 'ad_product', 'campaign_id', 'ad_group_id', 'target_id', 'target_text', 'match_type', 'search_term',
  'impressions', 'clicks', 'cost', 'purchases', 'sales', 'units'];
const ADV_COLS = ['profile_id', 'date', 'ad_product', 'campaign_id', 'ad_group_id', 'ad_id', 'asin', 'sku', 'impressions', 'clicks', 'cost',
  'purchases', 'sales', 'units', 'purchases_same_sku', 'sales_same_sku', 'units_same_sku'];

const campaignBase = (r: Raw, profileId: string, ad: AdProduct) => ({
  profile_id: profileId, date: str(r.date), ad_product: ad, campaign_id: idString(r.campaignId),
  campaign_name: str(r.campaignName), campaign_status: str(r.campaignStatus),
  budget_amount: numOrNull(r.campaignBudgetAmount), budget_type: str(r.campaignBudgetType), bidding_strategy: str(r.campaignBiddingStrategy),
  ...traffic(r)
});
const blankCampaignExtras = { purchases_same_sku: null, sales_same_sku: null, purchases_incl_views: null, sales_incl_views: null, ntb_purchases: null, ntb_sales: null, top_of_search_is: null };

export const REPORT_DEFS: Record<string, ReportDef> = {
  spCampaigns: {
    key: 'spCampaigns', adProduct: 'SP', amazonAdProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spCampaigns', groupBy: ['campaign'],
    columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount', 'campaignBudgetType', 'campaignBiddingStrategy', ...TRAFFIC,
      'purchases14d', 'purchasesSameSku14d', 'sales14d', 'attributedSalesSameSku14d', 'unitsSoldClicks14d', 'topOfSearchImpressionShare'],
    table: 'fact_campaign_daily', tableColumns: CAMPAIGN_COLS,
    normalise: (r, p) => ({
      ...campaignBase(r, p, 'SP'), ...blankCampaignExtras,
      purchases: num(r.purchases14d), sales: num(r.sales14d), units: num(r.unitsSoldClicks14d),
      purchases_same_sku: numOrNull(r.purchasesSameSku14d), sales_same_sku: numOrNull(r.attributedSalesSameSku14d),
      top_of_search_is: pctToFraction(r.topOfSearchImpressionShare)
    })
  },
  spPlacement: {
    key: 'spPlacement', adProduct: 'SP', amazonAdProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spCampaigns', groupBy: ['campaign', 'campaignPlacement'],
    columns: ['date', 'campaignId', 'placementClassification', ...TRAFFIC, 'purchases14d', 'sales14d'],
    table: 'fact_placement_daily', tableColumns: ['profile_id', 'date', 'campaign_id', 'placement', 'impressions', 'clicks', 'cost', 'purchases', 'sales'],
    normalise: (r, p) => ({ profile_id: p, date: str(r.date), campaign_id: idString(r.campaignId), placement: str(r.placementClassification) ?? 'UNKNOWN', ...traffic(r), purchases: num(r.purchases14d), sales: num(r.sales14d) })
  },
  spTargeting: {
    key: 'spTargeting', adProduct: 'SP', amazonAdProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spTargeting', groupBy: ['targeting'],
    columns: ['date', 'campaignId', 'adGroupId', 'keywordId', 'keyword', 'keywordType', 'matchType', 'targeting', 'keywordBid', ...TRAFFIC,
      'purchases14d', 'sales14d', 'unitsSoldClicks14d', 'topOfSearchImpressionShare'],
    table: 'fact_target_daily', tableColumns: TARGET_COLS,
    normalise: (r, p) => ({
      profile_id: p, date: str(r.date), ad_product: 'SP', campaign_id: idString(r.campaignId), ad_group_id: idString(r.adGroupId),
      target_id: idString(r.keywordId) ?? `text:${str(r.targeting) ?? ''}`, target_text: str(r.targeting) ?? str(r.keyword),
      match_type: str(r.matchType), target_type: str(r.keywordType), bid: numOrNull(r.keywordBid), ...traffic(r),
      purchases: num(r.purchases14d), sales: num(r.sales14d), units: num(r.unitsSoldClicks14d), top_of_search_is: pctToFraction(r.topOfSearchImpressionShare)
    })
  },
  spSearchTerm: {
    key: 'spSearchTerm', adProduct: 'SP', amazonAdProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spSearchTerm', groupBy: ['searchTerm'],
    columns: ['date', 'campaignId', 'adGroupId', 'keywordId', 'keyword', 'matchType', 'targeting', 'searchTerm', ...TRAFFIC, 'purchases14d', 'sales14d', 'unitsSoldClicks14d'],
    table: 'fact_search_term_daily', tableColumns: TERM_COLS,
    normalise: (r, p) => ({
      profile_id: p, date: str(r.date), ad_product: 'SP', campaign_id: idString(r.campaignId), ad_group_id: idString(r.adGroupId),
      target_id: idString(r.keywordId) ?? `text:${str(r.targeting) ?? ''}`, target_text: str(r.targeting) ?? str(r.keyword), match_type: str(r.matchType),
      search_term: str(r.searchTerm) ?? '', ...traffic(r), purchases: num(r.purchases14d), sales: num(r.sales14d), units: num(r.unitsSoldClicks14d)
    })
  },
  spAdvertisedProduct: {
    key: 'spAdvertisedProduct', adProduct: 'SP', amazonAdProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spAdvertisedProduct', groupBy: ['advertiser'],
    columns: ['date', 'campaignId', 'adGroupId', 'adId', 'advertisedAsin', 'advertisedSku', ...TRAFFIC, 'purchases14d', 'purchasesSameSku14d', 'sales14d',
      'attributedSalesSameSku14d', 'unitsSoldClicks14d', 'unitsSoldSameSku14d'],
    table: 'fact_adv_product_daily', tableColumns: ADV_COLS,
    normalise: (r, p) => ({
      profile_id: p, date: str(r.date), ad_product: 'SP', campaign_id: idString(r.campaignId), ad_group_id: idString(r.adGroupId), ad_id: idString(r.adId),
      asin: str(r.advertisedAsin), sku: str(r.advertisedSku), ...traffic(r), purchases: num(r.purchases14d), sales: num(r.sales14d), units: num(r.unitsSoldClicks14d),
      purchases_same_sku: numOrNull(r.purchasesSameSku14d), sales_same_sku: numOrNull(r.attributedSalesSameSku14d), units_same_sku: numOrNull(r.unitsSoldSameSku14d)
    })
  },
  spPurchasedProduct: {
    key: 'spPurchasedProduct', adProduct: 'SP', amazonAdProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spPurchasedProduct', groupBy: ['asin'],
    columns: ['date', 'campaignId', 'adGroupId', 'advertisedAsin', 'purchasedAsin', 'keywordId', 'keyword', 'matchType', 'purchasesOtherSku14d', 'salesOtherSku14d', 'unitsSoldOtherSku14d'],
    table: 'fact_purchased_product_daily',
    tableColumns: ['profile_id', 'date', 'campaign_id', 'ad_group_id', 'target_id', 'advertised_asin', 'purchased_asin', 'purchases', 'sales', 'units'],
    normalise: (r, p) => ({
      profile_id: p, date: str(r.date), campaign_id: idString(r.campaignId), ad_group_id: idString(r.adGroupId),
      target_id: idString(r.keywordId) ?? `text:${str(r.keyword) ?? ''}`, advertised_asin: str(r.advertisedAsin), purchased_asin: str(r.purchasedAsin),
      purchases: num(r.purchasesOtherSku14d), sales: num(r.salesOtherSku14d), units: num(r.unitsSoldOtherSku14d)
    })
  },
  sbCampaigns: {
    key: 'sbCampaigns', adProduct: 'SB', amazonAdProduct: 'SPONSORED_BRANDS', reportTypeId: 'sbCampaigns', groupBy: ['campaign'],
    columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount', 'campaignBudgetType', ...TRAFFIC, 'purchases', 'sales', 'unitsSold',
      'newToBrandPurchases', 'newToBrandSales', 'topOfSearchImpressionShare'],
    table: 'fact_campaign_daily', tableColumns: CAMPAIGN_COLS,
    normalise: (r, p) => ({
      ...campaignBase(r, p, 'SB'), ...blankCampaignExtras, purchases: num(r.purchases), sales: num(r.sales), units: num(r.unitsSold),
      ntb_purchases: numOrNull(r.newToBrandPurchases), ntb_sales: numOrNull(r.newToBrandSales), top_of_search_is: pctToFraction(r.topOfSearchImpressionShare)
    })
  },
  sbTargeting: {
    key: 'sbTargeting', adProduct: 'SB', amazonAdProduct: 'SPONSORED_BRANDS', reportTypeId: 'sbTargeting', groupBy: ['targeting'],
    columns: ['date', 'campaignId', 'adGroupId', 'keywordId', 'keywordText', 'matchType', 'targetingExpression', 'targetingType', ...TRAFFIC, 'purchases', 'sales', 'unitsSold'],
    table: 'fact_target_daily', tableColumns: TARGET_COLS,
    normalise: (r, p) => ({
      profile_id: p, date: str(r.date), ad_product: 'SB', campaign_id: idString(r.campaignId), ad_group_id: idString(r.adGroupId),
      target_id: idString(r.keywordId) ?? `text:${str(r.targetingExpression) ?? ''}`, target_text: str(r.keywordText) ?? str(r.targetingExpression),
      match_type: str(r.matchType), target_type: str(r.targetingType), bid: null, ...traffic(r),
      purchases: num(r.purchases), sales: num(r.sales), units: num(r.unitsSold), top_of_search_is: null
    })
  },
  sbSearchTerm: {
    key: 'sbSearchTerm', adProduct: 'SB', amazonAdProduct: 'SPONSORED_BRANDS', reportTypeId: 'sbSearchTerm', groupBy: ['searchTerm'],
    columns: ['date', 'campaignId', 'adGroupId', 'keywordId', 'keywordText', 'matchType', 'searchTerm', ...TRAFFIC, 'purchases', 'sales', 'unitsSold'],
    table: 'fact_search_term_daily', tableColumns: TERM_COLS,
    normalise: (r, p) => ({
      profile_id: p, date: str(r.date), ad_product: 'SB', campaign_id: idString(r.campaignId), ad_group_id: idString(r.adGroupId),
      target_id: idString(r.keywordId) ?? `text:${str(r.keywordText) ?? ''}`, target_text: str(r.keywordText), match_type: str(r.matchType),
      search_term: str(r.searchTerm) ?? '', ...traffic(r), purchases: num(r.purchases), sales: num(r.sales), units: num(r.unitsSold)
    })
  },
  sbAds: {
    key: 'sbAds', adProduct: 'SB', amazonAdProduct: 'SPONSORED_BRANDS', reportTypeId: 'sbAds', groupBy: ['ads'],
    columns: ['date', 'campaignId', 'adGroupId', 'adId', ...TRAFFIC, 'purchases', 'sales', 'unitsSold'],
    table: 'fact_adv_product_daily', tableColumns: ADV_COLS,
    normalise: (r, p) => ({
      profile_id: p, date: str(r.date), ad_product: 'SB', campaign_id: idString(r.campaignId), ad_group_id: idString(r.adGroupId), ad_id: idString(r.adId),
      asin: null, sku: null, ...traffic(r), purchases: num(r.purchases), sales: num(r.sales), units: num(r.unitsSold),
      purchases_same_sku: null, sales_same_sku: null, units_same_sku: null
    })
  },
  sdCampaigns: {
    key: 'sdCampaigns', adProduct: 'SD', amazonAdProduct: 'SPONSORED_DISPLAY', reportTypeId: 'sdCampaigns', groupBy: ['campaign'],
    columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount', ...TRAFFIC, 'purchases', 'sales', 'unitsSold', 'purchasesClicks', 'salesClicks', 'impressionsViews'],
    table: 'fact_campaign_daily', tableColumns: CAMPAIGN_COLS,
    normalise: (r, p) => ({
      ...campaignBase(r, p, 'SD'), ...blankCampaignExtras,
      purchases: num(r.purchasesClicks), sales: num(r.salesClicks), units: num(r.unitsSold),
      purchases_incl_views: numOrNull(r.purchases), sales_incl_views: numOrNull(r.sales)
    })
  },
  sdAdvertisedProduct: {
    key: 'sdAdvertisedProduct', adProduct: 'SD', amazonAdProduct: 'SPONSORED_DISPLAY', reportTypeId: 'sdAdvertisedProduct', groupBy: ['advertiser'],
    columns: ['date', 'campaignId', 'adGroupId', 'adId', 'promotedAsin', 'promotedSku', ...TRAFFIC, 'purchases', 'sales', 'unitsSold', 'purchasesClicks', 'salesClicks'],
    table: 'fact_adv_product_daily', tableColumns: ADV_COLS,
    normalise: (r, p) => ({
      profile_id: p, date: str(r.date), ad_product: 'SD', campaign_id: idString(r.campaignId), ad_group_id: idString(r.adGroupId), ad_id: idString(r.adId),
      asin: str(r.promotedAsin), sku: str(r.promotedSku), ...traffic(r), purchases: num(r.purchasesClicks), sales: num(r.salesClicks), units: num(r.unitsSold),
      purchases_same_sku: null, sales_same_sku: null, units_same_sku: null
    })
  },
  sdTargeting: {
    key: 'sdTargeting', adProduct: 'SD', amazonAdProduct: 'SPONSORED_DISPLAY', reportTypeId: 'sdTargeting', groupBy: ['targeting'],
    columns: ['date', 'campaignId', 'adGroupId', 'targetingId', 'targetingExpression', 'targetingText', ...TRAFFIC, 'purchases', 'sales', 'unitsSold', 'purchasesClicks', 'salesClicks'],
    table: 'fact_target_daily', tableColumns: TARGET_COLS,
    normalise: (r, p) => ({
      profile_id: p, date: str(r.date), ad_product: 'SD', campaign_id: idString(r.campaignId), ad_group_id: idString(r.adGroupId),
      target_id: idString(r.targetingId) ?? `text:${str(r.targetingExpression) ?? ''}`, target_text: str(r.targetingText) ?? str(r.targetingExpression),
      match_type: null, target_type: null, bid: null, ...traffic(r),
      purchases: num(r.purchasesClicks), sales: num(r.salesClicks), units: num(r.unitsSold), top_of_search_is: null
    })
  }
};

/** Tables whose rows are scoped by ad_product (so a re-import of SP never deletes SB rows). */
export const TABLES_WITH_AD_PRODUCT = new Set<FactTable>(['fact_campaign_daily', 'fact_target_daily', 'fact_search_term_daily', 'fact_adv_product_daily']);

export function buildCreateReportBody(def: ReportDef, startDate: string, endDate: string) {
  return {
    name: `digimore ${def.key} ${startDate}..${endDate}`,
    startDate, endDate,
    configuration: { adProduct: def.amazonAdProduct, groupBy: def.groupBy, columns: def.columns, reportTypeId: def.reportTypeId, timeUnit: 'DAILY', format: 'GZIP_JSON' }
  };
}

/** Collapse rows that share a primary key (Amazon occasionally repeats keys) by summing metrics. */
export function dedupeByKey(rows: Row[], keyCols: string[], sumCols: string[]): Row[] {
  const map = new Map<string, Row>();
  for (const r of rows) {
    const k = keyCols.map(c => String(r[c] ?? '')).join('\u0001');
    const existing = map.get(k);
    if (!existing) { map.set(k, { ...r }); continue; }
    for (const c of sumCols) existing[c] = num(existing[c]) + num(r[c]);
  }
  return [...map.values()];
}
