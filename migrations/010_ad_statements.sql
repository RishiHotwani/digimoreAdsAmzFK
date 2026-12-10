-- Amazon Ads monthly billing statements (Global Billing Statement PDFs), imported as the ad-spend source for months
-- the Ads API can't sync any more (its reports only reach back ~60-95 days).
--
-- A statement for period "01-Oct - 31-Oct" carries the invoice issued on ~2 Oct, which bills September's clicks;
-- spend_month is that billed month. One statement per profile and month: importing it again replaces it.

CREATE TABLE IF NOT EXISTS ad_statements (
  id BIGSERIAL PRIMARY KEY,
  profile_id TEXT NOT NULL,
  spend_month DATE NOT NULL CHECK (spend_month = date_trunc('month', spend_month)::date),
  statement_number TEXT,
  account_id TEXT,
  statement_date DATE,
  period_from DATE NOT NULL,
  period_to DATE NOT NULL CHECK (period_to >= period_from),
  invoices JSONB NOT NULL DEFAULT '[]'::jsonb,
  total_inr NUMERIC(14,2) NOT NULL,
  total_usd NUMERIC(14,2),
  campaigns INTEGER NOT NULL CHECK (campaigns > 0),
  file_name TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  issues JSONB NOT NULL DEFAULT '[]'::jsonb,
  uploaded_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (profile_id, spend_month)
);

CREATE TABLE IF NOT EXISTS ad_statement_campaigns (
  statement_id BIGINT NOT NULL REFERENCES ad_statements(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL,
  ad_product TEXT NOT NULL CHECK (ad_product IN ('SP', 'SB', 'SD')),
  campaign_name TEXT NOT NULL,
  cost_inr NUMERIC(14,2) NOT NULL,
  cost_usd NUMERIC(14,2),
  invoice_id TEXT,
  PRIMARY KEY (statement_id, campaign_id)
);
CREATE INDEX IF NOT EXISTS idx_ad_statement_campaigns_campaign ON ad_statement_campaigns(campaign_id);
