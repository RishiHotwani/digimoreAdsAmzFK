import type { Db } from '../../db/tx';
import { AmazonAdsClient } from '../../integrations/amazon-ads/ads-client';
import { logger } from '../../utils/logger';

/**
 * Intraday budget usage (every 30–60 min) and daily SP budget recommendations.
 * Campaign lists come from the latest snapshot (snap_entity), so no extra list calls are needed.
 * Each reading is stored, so pacing curves, exhaustion time and hours-out-of-budget can be derived later.
 */

const USAGE_ENDPOINT = { SP: 'sp', SB: 'sb', SD: 'sd' } as const;
const BATCH = 100; // API maximum campaignIds per call

type UsageItem = { campaignId: string | number; budget?: number; budgetUsagePercent: number; usageUpdatedTimestamp: string };
type UsageResponse = { success?: UsageItem[]; error?: Array<{ campaignId?: string; errors?: unknown }> };

export class BudgetService {
  constructor(private readonly db: Db, private readonly client = new AmazonAdsClient()) {}

  private async enabledCampaigns(profileId: string, adProduct: 'SP' | 'SB' | 'SD'): Promise<string[]> {
    const r = await this.db.query(
      `SELECT entity_id FROM snap_entity WHERE profile_id=$1 AND ad_product=$2 AND entity_type='campaign' AND valid_to IS NULL AND state='ENABLED'`,
      [profileId, adProduct]);
    return r.rows.map(x => x.entity_id as string);
  }

  async pollUsage(profileId: string): Promise<{ readings: number; errors: number }> {
    let readings = 0, errors = 0;
    for (const ad of ['SP', 'SB', 'SD'] as const) {
      const ids = await this.enabledCampaigns(profileId, ad);
      const vnd = `application/vnd.${USAGE_ENDPOINT[ad]}campaignbudgetusage.v1+json`;
      for (let i = 0; i < ids.length; i += BATCH) {
        const res = await this.client.request<UsageResponse>(`/${USAGE_ENDPOINT[ad]}/campaigns/budget/usage`, {
          method: 'POST', profileId, body: { campaignIds: ids.slice(i, i + BATCH) }, headers: { 'Content-Type': vnd, Accept: vnd }
        });
        errors += res.error?.length ?? 0;
        const rows = (res.success ?? []).map(s => ({ profile_id: profileId, ad_product: ad, campaign_id: String(s.campaignId), usage_updated_at: s.usageUpdatedTimestamp, budget: s.budget ?? null, usage_percent: s.budgetUsagePercent }));
        if (!rows.length) continue;
        const ins = await this.db.query(
          `INSERT INTO fact_budget_usage (profile_id, ad_product, campaign_id, usage_updated_at, budget, usage_percent)
           SELECT profile_id, ad_product, campaign_id, usage_updated_at, budget, usage_percent FROM json_populate_recordset(NULL::fact_budget_usage, $1::json)
           ON CONFLICT DO NOTHING`, [JSON.stringify(rows)]);
        readings += ins.rowCount ?? 0;
      }
    }
    await this.db.query(
      `INSERT INTO sync_status (profile_id, source, last_success_at, last_attempt_at, details) VALUES ($1,'budget_usage',NOW(),NOW(),$2::jsonb)
       ON CONFLICT (profile_id, source) DO UPDATE SET last_success_at=NOW(), last_attempt_at=NOW(), last_error=NULL, details=EXCLUDED.details`,
      [profileId, JSON.stringify({ readings, errors })]);
    logger.info({ profileId, readings, errors }, 'budget usage polled');
    return { readings, errors };
  }

  async syncRecommendations(profileId: string, observedDate: string): Promise<number> {
    const ids = await this.enabledCampaigns(profileId, 'SP');
    const vnd = 'application/vnd.budgetrecommendation.v3+json';
    let saved = 0;
    for (let i = 0; i < ids.length; i += BATCH) {
      const res = await this.client.request<{ budgetRecommendationsSuccessResults?: Array<{ campaignId: string | number; suggestedBudget?: number; sevenDaysMissedOpportunities?: unknown }> }>(
        '/sp/campaigns/budgetRecommendations', { method: 'POST', profileId, body: { campaignIds: ids.slice(i, i + BATCH) }, headers: { 'Content-Type': vnd, Accept: vnd } });
      const rows = (res.budgetRecommendationsSuccessResults ?? []).map(r => ({ profile_id: profileId, campaign_id: String(r.campaignId), observed_date: observedDate, suggested_budget: r.suggestedBudget ?? null, missed_opportunities: r.sevenDaysMissedOpportunities ?? null }));
      if (!rows.length) continue;
      const ins = await this.db.query(
        `INSERT INTO fact_budget_recommendation (profile_id, campaign_id, observed_date, suggested_budget, missed_opportunities)
         SELECT profile_id, campaign_id, observed_date, suggested_budget, missed_opportunities FROM json_populate_recordset(NULL::fact_budget_recommendation, $1::json)
         ON CONFLICT (profile_id, campaign_id, observed_date) DO UPDATE SET suggested_budget=EXCLUDED.suggested_budget, missed_opportunities=EXCLUDED.missed_opportunities`,
        [JSON.stringify(rows)]);
      saved += ins.rowCount ?? 0;
    }
    return saved;
  }
}
