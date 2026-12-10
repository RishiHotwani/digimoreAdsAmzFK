import { describe, expect, it } from 'vitest';
import { parseJsonSafeIds } from '../src/integrations/amazon-ads/safe-json';
import { REPORT_DEFS, buildCreateReportBody, dedupeByKey } from '../src/modules/ingestion/report-definitions';
import { splitRange } from '../src/modules/ingestion/report-ingestion.service';

const P = '3946435258697719';

describe('parseJsonSafeIds', () => {
  it('keeps 16+ digit integers exact as strings and leaves other numbers alone', () => {
    const r = parseJsonSafeIds<any>('[{"campaignId":9007199254740993,"cost":261.87,"clicks":36,"small":258388353570775}]');
    expect(r[0].campaignId).toBe('9007199254740993');
    expect(r[0].cost).toBe(261.87);
    expect(r[0].small).toBe(258388353570775);
  });
  it('does not touch digits inside strings', () => {
    expect(parseJsonSafeIds<any>('{"name":"D-1200 9007199254740993"}').name).toBe('D-1200 9007199254740993');
  });
});

describe('splitRange', () => {
  it('chunks into ≤31-day windows', () => {
    const c = splitRange('2026-09-03', '2026-12-06');
    expect(c[0]).toEqual({ start: '2026-09-03', end: '2026-10-03' });
    expect(c.at(-1)!.end).toBe('2026-12-06');
    expect(c.every(x => (Date.parse(x.end) - Date.parse(x.start)) / 864e5 <= 30)).toBe(true);
  });
  it('single day', () => expect(splitRange('2026-12-05', '2026-12-05')).toEqual([{ start: '2026-12-05', end: '2026-12-05' }]));
});

describe('report normalisers (sample rows from the live probe)', () => {
  it('spCampaigns: 14d metrics, top-of-search % → fraction, id as string', () => {
    const row = REPORT_DEFS.spCampaigns.normalise({ date: '2026-12-05', campaignBiddingStrategy: 'legacy', cost: 261.87, unitsSoldClicks14d: 0, sales14d: 0, campaignId: 258388353570775, topOfSearchImpressionShare: 0.17, attributedSalesSameSku14d: 0, impressions: 4161, purchases14d: 0, purchasesSameSku14d: 0, campaignBudgetType: 'DAILY_BUDGET', campaignStatus: 'ENABLED', clicks: 36, campaignName: 'BT Speaker - D-1342 - SP - CAT', campaignBudgetAmount: 1800 }, P);
    expect(row).toMatchObject({ profile_id: P, ad_product: 'SP', campaign_id: '258388353570775', cost: 261.87, clicks: 36, budget_amount: 1800 });
    expect(row.top_of_search_is as number).toBeCloseTo(0.0017, 8);
    expect(Object.keys(row).sort()).toEqual([...REPORT_DEFS.spCampaigns.tableColumns].sort());
  });

  it('spAdvertisedProduct keeps total vs same-SKU sales (halo)', () => {
    const row = REPORT_DEFS.spAdvertisedProduct.normalise({ date: '2026-12-05', cost: 1148.24, unitsSoldClicks14d: 4, sales14d: 3558.48, campaignId: 513572717614220, attributedSalesSameSku14d: 1611.02, impressions: 4183, purchases14d: 4, adGroupId: 333196326136764, adId: 351854202827231, purchasesSameSku14d: 2, advertisedSku: 'B0C2CNDKHZ', advertisedAsin: 'B0C2CNDKHZ', clicks: 62, unitsSoldSameSku14d: 2 }, P);
    expect(row).toMatchObject({ asin: 'B0C2CNDKHZ', sales: 3558.48, sales_same_sku: 1611.02, purchases: 4, purchases_same_sku: 2, ad_id: '351854202827231' });
  });

  it('sdCampaigns uses click-attributed purchases and keeps view-inclusive apart', () => {
    const row = REPORT_DEFS.sdCampaigns.normalise({ date: '2026-12-05', purchasesClicks: 1, cost: 663.91, purchases: 3, campaignId: 208809515222756, unitsSold: 1, impressions: 21979, sales: 8000, campaignStatus: 'ENABLED', clicks: 82, impressionsViews: 164, campaignName: 'SD', salesClicks: 2965.25, campaignBudgetAmount: 2000 }, P);
    expect(row).toMatchObject({ ad_product: 'SD', purchases: 1, sales: 2965.25, purchases_incl_views: 3, sales_incl_views: 8000 });
  });

  it('every normaliser emits exactly its table columns', () => {
    for (const def of Object.values(REPORT_DEFS)) {
      const row = def.normalise({ date: '2026-12-05', campaignId: 1, adGroupId: 2, adId: 3, keywordId: 4, targetingId: 5, advertisedAsin: 'B0C2CNDKHZ', purchasedAsin: 'B0DHGP86P9', searchTerm: 'mic' }, P);
      expect(Object.keys(row).sort(), def.key).toEqual([...def.tableColumns].sort());
    }
  });

  it('builds the validated create-report body', () => {
    const b = buildCreateReportBody(REPORT_DEFS.spPlacement, '2026-12-01', '2026-12-05');
    expect(b.configuration).toMatchObject({ adProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spCampaigns', groupBy: ['campaign', 'campaignPlacement'], timeUnit: 'DAILY', format: 'GZIP_JSON' });
  });
});

describe('dedupeByKey', () => {
  it('sums metrics for repeated keys', () => {
    const r = dedupeByKey([{ k: 'a', clicks: 1, cost: 2 }, { k: 'a', clicks: 3, cost: 4 }, { k: 'b', clicks: 1, cost: 1 }], ['k'], ['clicks', 'cost']);
    expect(r).toEqual([{ k: 'a', clicks: 4, cost: 6 }, { k: 'b', clicks: 1, cost: 1 }]);
  });
});

import { clampToRetention } from '../src/modules/ingestion/report-ingestion.service';
describe('clampToRetention', () => {
  const now = new Date('2026-12-07T09:00:00Z');
  it('clamps SB to 60 days, SD to 65, leaves recent SP alone', () => {
    expect(clampToRetention('2026-09-08', 'SB', now)).toBe('2026-10-09');
    expect(clampToRetention('2026-09-08', 'SD', now)).toBe('2026-10-04');
    expect(clampToRetention('2026-09-08', 'SP', now)).toBe('2026-09-08');
    expect(clampToRetention('2026-11-23', 'SB', now)).toBe('2026-11-23');
  });
});
