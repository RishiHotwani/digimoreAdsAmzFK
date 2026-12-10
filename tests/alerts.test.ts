import { describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { classifyDelivery, isAccountReason, isNegated, problemReasons, type CampaignDelivery, type Detection, type Negative } from '../src/modules/alerts/logic';
import { addDays, maturedTo } from '../src/modules/alerts/rules';

const camp = (id: string, reasons: string[], dailySales = 1000): CampaignDelivery => ({ campaignId: id, name: id, adProduct: 'SP', reasons, dailySales, dailySpend: 100 });

describe('delivery classification', () => {
  it('drops benign reasons (paused, ended, out of budget)', () => {
    expect(problemReasons(['CAMPAIGN_PAUSED', 'CAMPAIGN_OUT_OF_BUDGET', 'AD_POLICING_SUSPENDED'])).toEqual(['AD_POLICING_SUSPENDED']);
    expect(problemReasons(null)).toEqual([]);
  });
  it('payment failure is one account-level problem, not one alert per campaign', () => {
    const cs = [camp('1', ['ADVERTISER_PAYMENT_FAILURE']), camp('2', ['ADVERTISER_PAYMENT_FAILURE'])];
    const r = classifyDelivery(cs, 10, 0.5);
    expect(r.accountReasons).toEqual(['ADVERTISER_PAYMENT_FAILURE']);
    expect(r.affected).toHaveLength(2);
    expect(r.campaignLevel).toHaveLength(0);
  });
  it('an unknown reason becomes account-level only when it hits most campaigns', () => {
    expect(classifyDelivery([camp('1', ['WEIRD'])], 10, 0.5).campaignLevel).toHaveLength(1);
    expect(classifyDelivery([camp('1', ['WEIRD']), camp('2', ['WEIRD'])], 3, 0.5).accountReasons).toEqual(['WEIRD']);
  });
  it('account-wide reasons are never ad-level problems (stale ad snapshots after a fixed payment)', () => {
    expect(isAccountReason('ADVERTISER_PAYMENT_FAILURE')).toBe(true);
    expect(isAccountReason('ADVERTISER_SOMETHING_NEW')).toBe(true);
    expect(isAccountReason('AD_POLICING_SUSPENDED')).toBe(false);
  });
  it('campaign keeps its own reason alongside an account-level one', () => {
    const r = classifyDelivery([camp('1', ['ADVERTISER_PAYMENT_FAILURE', 'LANDING_PAGE_NOT_AVAILABLE'])], 5, 0.5);
    expect(r.campaignLevel[0].reasons).toEqual(['LANDING_PAGE_NOT_AVAILABLE']);
  });
});

describe('isNegated', () => {
  const negs: Negative[] = [
    { scope: 'campaign', campaignId: 'C1', adGroupId: null, matchType: 'EXACT', text: 'jbl speaker' },
    { scope: 'ad_group', campaignId: 'C1', adGroupId: 'G1', matchType: 'PHRASE', text: 'toy' },
    { scope: 'campaign', campaignId: 'C1', adGroupId: null, matchType: null, text: 'B0ABCDEFGH' }
  ];
  it('exact matches only the whole term (case/space-insensitive)', () => {
    expect(isNegated('JBL  Speaker', 'C1', 'G9', negs)).toBe(true);
    expect(isNegated('jbl speaker party', 'C1', 'G9', negs)).toBe(false);
  });
  it('phrase matches whole words inside the term, only in its ad group', () => {
    expect(isNegated('kids toy mic', 'C1', 'G1', negs)).toBe(true);
    expect(isNegated('toyota mic', 'C1', 'G1', negs)).toBe(false);
    expect(isNegated('kids toy mic', 'C1', 'G2', negs)).toBe(false);
  });
  it('ASIN negatives and campaign scoping', () => {
    expect(isNegated('b0abcdefgh', 'C1', 'G1', negs)).toBe(true);
    expect(isNegated('jbl speaker', 'C2', 'G1', negs)).toBe(false);
  });
});

describe('dates', () => {
  it('matured window excludes the 3 maturing days', () => {
    expect(maturedTo('2026-12-07')).toBe('2026-12-03');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

const d = env.DATABASE_URL ? describe : describe.skip;
d('persistDetections lifecycle (rolled back)', async () => {
  const { getPool } = await import('../src/db/database');
  const { persistDetections } = await import('../src/modules/alerts/engine');
  const det = (id: string, impact = 100): Detection => ({ entityType: 'target', entityId: id, entityLabel: id, severity: 'attention', intent: 'reduce_waste', impactInr: impact, explanation: 'x', inputs: {} });

  it('opens, updates, auto-closes and snoozes', async () => {
    const client = await getPool().connect();
    const P = 'test-profile';
    try {
      await client.query('BEGIN');
      let r = await persistDetections(client, P, 'r1', [det('A'), det('B')], 1, 30);
      expect(r).toMatchObject({ opened: 2, updated: 0, autoClosed: 0 });

      await client.query(`UPDATE alerts SET status='acknowledged' WHERE profile_id=$1 AND entity_id='A'`, [P]);
      r = await persistDetections(client, P, 'r1', [det('A', 250)], 1, 30);
      expect(r).toMatchObject({ opened: 0, updated: 1, autoClosed: 1 }); // B gone → auto-closed
      const a = (await client.query(`SELECT status, impact_inr::float8 i FROM alerts WHERE profile_id=$1 AND entity_id='A' AND status<>'closed'`, [P])).rows[0];
      expect(a).toEqual({ status: 'acknowledged', i: 250 }); // stays acknowledged, impact refreshed

      // B comes back: a new alert (it was auto-closed as fixed, so no snooze)
      r = await persistDetections(client, P, 'r1', [det('A'), det('B')], 1, 30);
      expect(r.opened).toBe(1);

      // Director marks B a strategic exception → it does not reopen while snoozed
      await client.query(`UPDATE alerts SET status='closed', close_reason='strategic_exception', closed_at=NOW() WHERE profile_id=$1 AND entity_id='B' AND status<>'closed'`, [P]);
      r = await persistDetections(client, P, 'r1', [det('A'), det('B')], 1, 30);
      expect(r).toMatchObject({ opened: 0, snoozed: 1 });

      // Other rules are untouched by r1's auto-close
      await persistDetections(client, P, 'r2', [det('A')], 1, 30);
      r = await persistDetections(client, P, 'r1', [], 1, 30);
      expect((await client.query(`SELECT COUNT(*)::int n FROM alerts WHERE profile_id=$1 AND rule_key='r2' AND status<>'closed'`, [P])).rows[0].n).toBe(1);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
