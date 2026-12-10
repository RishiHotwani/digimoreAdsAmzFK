import { describe, expect, it } from 'vitest';
import { attrsHash, categorise, diffSnapshots, normaliseExportRow, type SnapRow } from '../src/modules/ingestion/snapshot.service';

// Export rows captured from the live account (trimmed).
const campaign = { campaignId: '258388353570775', adProduct: 'SPONSORED_PRODUCTS', name: 'BT Speaker - D-1342 - SP - CAT', state: 'ENABLED', deliveryStatus: 'DELIVERING', deliveryReasons: [], optimization: { bidStrategy: 'SALES_DOWN_ONLY', placementBidAdjustments: [{ placement: 'TOP_OF_SEARCH', percentage: 20 }] }, budgetCaps: { recurrenceTimePeriod: 'DAILY', budgetValue: { monetaryBudget: { currencyCode: 'INR', amount: 1800 } } }, lastUpdatedDateTime: '2026-12-06T18:56:04.823Z' };
const keyword = { adGroupId: '423737081464587', campaignId: '513572717614220', targetId: '88947327839163', adProduct: 'SPONSORED_PRODUCTS', state: 'ENABLED', bid: { currencyCode: 'INR', bid: 18 }, negative: false, targetDetails: { matchType: 'PHRASE', keyword: 'cordless mic' }, targetType: 'KEYWORD', targetLevel: 'AD_GROUP', deliveryStatus: 'NOT_DELIVERING', deliveryReasons: ['ADVERTISER_PAYMENT_FAILURE'] };
const campNeg = { campaignId: '389117162420866', targetId: '38940462577363', adProduct: 'SPONSORED_PRODUCTS', state: 'ENABLED', negative: true, targetDetails: { matchType: 'PHRASE', keyword: 'wireless' }, targetType: 'KEYWORD', targetLevel: 'CAMPAIGN' };

const asPrev = (rows: SnapRow[]) => new Map(rows.map(r => [`${r.ad_product}|${r.entity_type}|${r.entity_id}`, { ...r }]));

describe('normaliseExportRow', () => {
  it('campaign: budget, bid strategy, placement adjustments, delivery', () => {
    const r = normaliseExportRow('campaigns', campaign)!;
    expect(r).toMatchObject({ ad_product: 'SP', entity_type: 'campaign', entity_id: '258388353570775', label: 'BT Speaker - D-1342 - SP - CAT' });
    expect(r.attrs).toMatchObject({ budget: 1800, budgetPeriod: 'DAILY', bidStrategy: 'SALES_DOWN_ONLY', placementAdjustments: { TOP_OF_SEARCH: 20 }, deliveryStatus: 'DELIVERING' });
  });
  it('targets: classifies keywords and campaign-level negatives; no delivery noise on targets', () => {
    const k = normaliseExportRow('targets', keyword)!;
    expect(k).toMatchObject({ entity_type: 'keyword', label: 'cordless mic' });
    expect(k.attrs).toMatchObject({ bid: 18, matchType: 'PHRASE' });
    expect(k.attrs).not.toHaveProperty('deliveryStatus');
    expect(normaliseExportRow('targets', campNeg)!.entity_type).toBe('campaign_negative_keyword');
  });
  it('ignores unknown ad products', () => expect(normaliseExportRow('campaigns', { ...campaign, adProduct: 'SPONSORED_TV' })).toBeNull());
});

describe('diffSnapshots', () => {
  const c0 = normaliseExportRow('campaigns', campaign)!;
  const k0 = normaliseExportRow('targets', keyword)!;

  it('first run is a silent baseline', () => {
    const d = diffSnapshots(new Map(), [c0, k0], true);
    expect(d.upserts).toHaveLength(2);
    expect(d.changes).toHaveLength(0);
  });

  it('emits one event per changed field with before/after and category', () => {
    const c1 = normaliseExportRow('campaigns', { ...campaign, budgetCaps: { recurrenceTimePeriod: 'DAILY', budgetValue: { monetaryBudget: { amount: 2400 } } }, deliveryStatus: 'NOT_DELIVERING', deliveryReasons: ['ADVERTISER_PAYMENT_FAILURE'] })!;
    const k1 = normaliseExportRow('targets', { ...keyword, bid: { bid: 14.5 } })!;
    const d = diffSnapshots(asPrev([c0, k0]), [c1, k1], false);
    const byField = Object.fromEntries(d.changes.map(c => [`${c.entity_type}.${c.field}`, c]));
    expect(byField['campaign.budget']).toMatchObject({ before_value: 1800, after_value: 2400, category: 'budget' });
    expect(byField['campaign.deliveryStatus'].category).toBe('delivery');
    expect(byField['keyword.bid']).toMatchObject({ before_value: 18, after_value: 14.5, category: 'bid' });
    expect(d.upserts).toHaveLength(2);
  });

  it('no change → nothing written', () => {
    const d = diffSnapshots(asPrev([c0, k0]), [normaliseExportRow('campaigns', campaign)!, normaliseExportRow('targets', keyword)!], false);
    expect(d.changes).toHaveLength(0);
    expect(d.upserts).toHaveLength(0);
  });

  it('new negative keyword is a "negative" action; vanished entity is "removed"', () => {
    const neg = normaliseExportRow('targets', campNeg)!;
    const d = diffSnapshots(asPrev([k0]), [neg], false);
    expect(d.changes.find(c => c.action === 'created')?.category).toBe('negative');
    expect(d.changes.find(c => c.action === 'removed')?.entity_id).toBe('88947327839163');
  });

  it('hash is independent of key order', () => {
    expect(attrsHash({ a: 1, b: { c: 2, d: 3 } })).toBe(attrsHash({ b: { d: 3, c: 2 }, a: 1 }));
  });

  it('categorise', () => {
    expect(categorise('campaign', 'changed', 'state')).toBe('state');
    expect(categorise('negative_keyword', 'changed', 'state')).toBe('negative');
    expect(categorise('keyword', 'created', null)).toBe('targeting');
    expect(categorise('campaign', 'created', null)).toBe('structure');
    expect(categorise('campaign', 'changed', 'placementAdjustments')).toBe('placement');
  });
});
