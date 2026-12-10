-- Ads data layer. Column choices follow docs/API-VALIDATION.md.
-- Facts are keyed so that re-pulling a day (attribution restatement) overwrites instead of duplicating.
-- Metric convention: purchases/sales/units are 14-day, click-attributed for every ad product
--   SP: purchases14d / sales14d / unitsSoldClicks14d     SB: purchases / sales / unitsSold
--   SD: purchasesClicks / salesClicks (view-inclusive values kept separately in *_incl_views)

-- ---------- Report jobs (async v3 reports) ----------
CREATE TABLE IF NOT EXISTS report_jobs (
  id BIGSERIAL PRIMARY KEY,
  profile_id TEXT NOT NULL,
  report_key TEXT NOT NULL,                 -- e.g. spCampaigns, spPlacement, sbSearchTerm
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  amazon_report_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'requested', 'completed', 'imported', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  rows_imported INTEGER,
  error TEXT,
  reason TEXT NOT NULL DEFAULT 'scheduled',  -- backfill | restatement | scheduled | manual
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  imported_at TIMESTAMPTZ,
  CHECK (end_date >= start_date)
);
-- One in-flight job per report/range; finished jobs can be re-run later (restatement).
CREATE UNIQUE INDEX IF NOT EXISTS uq_report_jobs_inflight ON report_jobs(profile_id, report_key, start_date, end_date)
  WHERE status IN ('queued', 'requested', 'completed');
CREATE INDEX IF NOT EXISTS idx_report_jobs_status ON report_jobs(status, updated_at);

-- ---------- Daily facts ----------
CREATE TABLE IF NOT EXISTS fact_campaign_daily (
  profile_id TEXT NOT NULL,
  date DATE NOT NULL,
  ad_product TEXT NOT NULL CHECK (ad_product IN ('SP', 'SB', 'SD')),
  campaign_id TEXT NOT NULL,
  campaign_name TEXT,
  campaign_status TEXT,
  budget_amount NUMERIC(12,2),
  budget_type TEXT,
  bidding_strategy TEXT,
  impressions BIGINT NOT NULL DEFAULT 0,
  clicks BIGINT NOT NULL DEFAULT 0,
  cost NUMERIC(14,2) NOT NULL DEFAULT 0,
  purchases INTEGER NOT NULL DEFAULT 0,
  sales NUMERIC(14,2) NOT NULL DEFAULT 0,
  units INTEGER NOT NULL DEFAULT 0,
  purchases_same_sku INTEGER,
  sales_same_sku NUMERIC(14,2),
  purchases_incl_views INTEGER,
  sales_incl_views NUMERIC(14,2),
  ntb_purchases INTEGER,
  ntb_sales NUMERIC(14,2),
  top_of_search_is NUMERIC(7,6),            -- fraction 0..1 (API sends a percentage)
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (profile_id, date, ad_product, campaign_id)
);
CREATE INDEX IF NOT EXISTS idx_fcd_campaign ON fact_campaign_daily(profile_id, campaign_id, date);

CREATE TABLE IF NOT EXISTS fact_placement_daily (
  profile_id TEXT NOT NULL,
  date DATE NOT NULL,
  campaign_id TEXT NOT NULL,
  placement TEXT NOT NULL,
  impressions BIGINT NOT NULL DEFAULT 0,
  clicks BIGINT NOT NULL DEFAULT 0,
  cost NUMERIC(14,2) NOT NULL DEFAULT 0,
  purchases INTEGER NOT NULL DEFAULT 0,
  sales NUMERIC(14,2) NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (profile_id, date, campaign_id, placement)
);

CREATE TABLE IF NOT EXISTS fact_target_daily (
  profile_id TEXT NOT NULL,
  date DATE NOT NULL,
  ad_product TEXT NOT NULL CHECK (ad_product IN ('SP', 'SB', 'SD')),
  campaign_id TEXT NOT NULL,
  ad_group_id TEXT NOT NULL,
  target_id TEXT NOT NULL,                  -- keywordId (SP/SB) or targetingId (SD)
  target_text TEXT,
  match_type TEXT,
  target_type TEXT,
  bid NUMERIC(10,2),
  impressions BIGINT NOT NULL DEFAULT 0,
  clicks BIGINT NOT NULL DEFAULT 0,
  cost NUMERIC(14,2) NOT NULL DEFAULT 0,
  purchases INTEGER NOT NULL DEFAULT 0,
  sales NUMERIC(14,2) NOT NULL DEFAULT 0,
  units INTEGER NOT NULL DEFAULT 0,
  top_of_search_is NUMERIC(7,6),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (profile_id, date, ad_product, campaign_id, ad_group_id, target_id)
);
CREATE INDEX IF NOT EXISTS idx_ftd_target ON fact_target_daily(profile_id, target_id, date);

CREATE TABLE IF NOT EXISTS fact_search_term_daily (
  profile_id TEXT NOT NULL,
  date DATE NOT NULL,
  ad_product TEXT NOT NULL CHECK (ad_product IN ('SP', 'SB')),
  campaign_id TEXT NOT NULL,
  ad_group_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_text TEXT,
  match_type TEXT,
  search_term TEXT NOT NULL,                -- SB "*" = Amazon's low-volume bucket
  impressions BIGINT NOT NULL DEFAULT 0,
  clicks BIGINT NOT NULL DEFAULT 0,
  cost NUMERIC(14,2) NOT NULL DEFAULT 0,
  purchases INTEGER NOT NULL DEFAULT 0,
  sales NUMERIC(14,2) NOT NULL DEFAULT 0,
  units INTEGER NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (profile_id, date, ad_product, campaign_id, ad_group_id, target_id, search_term)
);
CREATE INDEX IF NOT EXISTS idx_fstd_term ON fact_search_term_daily(profile_id, lower(search_term), date);

CREATE TABLE IF NOT EXISTS fact_adv_product_daily (
  profile_id TEXT NOT NULL,
  date DATE NOT NULL,
  ad_product TEXT NOT NULL CHECK (ad_product IN ('SP', 'SB', 'SD')),
  campaign_id TEXT NOT NULL,
  ad_group_id TEXT NOT NULL,
  ad_id TEXT NOT NULL,
  asin TEXT,
  sku TEXT,
  impressions BIGINT NOT NULL DEFAULT 0,
  clicks BIGINT NOT NULL DEFAULT 0,
  cost NUMERIC(14,2) NOT NULL DEFAULT 0,
  purchases INTEGER NOT NULL DEFAULT 0,
  sales NUMERIC(14,2) NOT NULL DEFAULT 0,
  units INTEGER NOT NULL DEFAULT 0,
  purchases_same_sku INTEGER,
  sales_same_sku NUMERIC(14,2),
  units_same_sku INTEGER,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (profile_id, date, ad_product, campaign_id, ad_group_id, ad_id)
);
CREATE INDEX IF NOT EXISTS idx_fapd_asin ON fact_adv_product_daily(profile_id, asin, date);

CREATE TABLE IF NOT EXISTS fact_purchased_product_daily (
  profile_id TEXT NOT NULL,
  date DATE NOT NULL,
  campaign_id TEXT NOT NULL,
  ad_group_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  advertised_asin TEXT NOT NULL,
  purchased_asin TEXT NOT NULL,
  purchases INTEGER NOT NULL DEFAULT 0,
  sales NUMERIC(14,2) NOT NULL DEFAULT 0,
  units INTEGER NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (profile_id, date, campaign_id, ad_group_id, target_id, advertised_asin, purchased_asin)
);

-- ---------- Budget usage (polled intraday) ----------
CREATE TABLE IF NOT EXISTS fact_budget_usage (
  profile_id TEXT NOT NULL,
  ad_product TEXT NOT NULL CHECK (ad_product IN ('SP', 'SB', 'SD')),
  campaign_id TEXT NOT NULL,
  usage_updated_at TIMESTAMPTZ NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  budget NUMERIC(12,2),
  usage_percent NUMERIC(7,2) NOT NULL,
  PRIMARY KEY (profile_id, ad_product, campaign_id, usage_updated_at)
);
CREATE INDEX IF NOT EXISTS idx_fbu_observed ON fact_budget_usage(profile_id, observed_at);

CREATE TABLE IF NOT EXISTS fact_budget_recommendation (
  profile_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  observed_date DATE NOT NULL,
  suggested_budget NUMERIC(12,2),
  missed_opportunities JSONB,
  PRIMARY KEY (profile_id, campaign_id, observed_date)
);

-- ---------- Entity snapshots (SCD type 2) ----------
-- One open row (valid_to IS NULL) per entity; a change closes it and opens a new version.
CREATE TABLE IF NOT EXISTS snap_entity (
  id BIGSERIAL PRIMARY KEY,
  profile_id TEXT NOT NULL,
  ad_product TEXT NOT NULL CHECK (ad_product IN ('SP', 'SB', 'SD')),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('campaign', 'ad_group', 'keyword', 'target', 'negative_keyword', 'campaign_negative_keyword', 'negative_target', 'campaign_negative_target', 'ad', 'portfolio')),
  entity_id TEXT NOT NULL,
  campaign_id TEXT,
  ad_group_id TEXT,
  label TEXT,                               -- name / keyword text / expression / ASIN
  state TEXT,
  attrs JSONB NOT NULL,                     -- normalised tracked fields (budget, bid, match type, delivery…)
  attrs_hash TEXT NOT NULL,
  valid_from TIMESTAMPTZ NOT NULL,
  valid_to TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_snap_entity_open ON snap_entity(profile_id, ad_product, entity_type, entity_id) WHERE valid_to IS NULL;
CREATE INDEX IF NOT EXISTS idx_snap_entity_campaign ON snap_entity(profile_id, campaign_id) WHERE valid_to IS NULL;

CREATE TABLE IF NOT EXISTS change_events (
  id BIGSERIAL PRIMARY KEY,
  profile_id TEXT NOT NULL,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  effective_at TIMESTAMPTZ,                 -- Amazon lastUpdatedDateTime when available
  source TEXT NOT NULL CHECK (source IN ('snapshot', 'history')),
  ad_product TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  campaign_id TEXT,
  ad_group_id TEXT,
  entity_label TEXT,
  action TEXT NOT NULL CHECK (action IN ('created', 'removed', 'changed')),
  field TEXT,                               -- null for created/removed
  before_value JSONB,
  after_value JSONB,
  -- Classification used by the Action → Impact tracker and the "what changed" panel.
  category TEXT NOT NULL CHECK (category IN ('budget', 'bid', 'state', 'targeting', 'negative', 'structure', 'placement', 'delivery', 'other'))
);
CREATE INDEX IF NOT EXISTS idx_change_events_time ON change_events(profile_id, detected_at DESC);
CREATE INDEX IF NOT EXISTS idx_change_events_entity ON change_events(profile_id, entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_change_events_campaign ON change_events(profile_id, campaign_id, detected_at DESC);

-- ---------- Sync status (data trust panel) ----------
CREATE TABLE IF NOT EXISTS sync_status (
  profile_id TEXT NOT NULL,
  source TEXT NOT NULL,                     -- reports | snapshot | budget_usage | export | retail
  last_success_at TIMESTAMPTZ,
  last_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (profile_id, source)
);
