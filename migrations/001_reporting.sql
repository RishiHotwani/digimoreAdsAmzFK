CREATE TABLE IF NOT EXISTS ad_reports (
  id BIGSERIAL PRIMARY KEY,
  account_alias TEXT NOT NULL CHECK (account_alias IN ('digimore', 'digimore-llp')),
  profile_id TEXT NOT NULL,
  amazon_report_id TEXT UNIQUE,
  report_type TEXT NOT NULL,
  ad_product TEXT NOT NULL DEFAULT 'SPONSORED_PRODUCTS',
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  time_unit TEXT NOT NULL,
  report_status TEXT NOT NULL DEFAULT 'CREATED',
  request_payload JSONB NOT NULL,
  amazon_status_payload JSONB,
  download_url TEXT,
  url_expires_at TIMESTAMPTZ,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  downloaded_at TIMESTAMPTZ,
  CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_ad_reports_account_created ON ad_reports(account_alias, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ad_reports_status ON ad_reports(report_status);

CREATE TABLE IF NOT EXISTS ad_report_rows (
  id BIGSERIAL PRIMARY KEY,
  report_id BIGINT NOT NULL REFERENCES ad_reports(id) ON DELETE CASCADE,
  row_number INTEGER NOT NULL,
  row_data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (report_id, row_number)
);
CREATE INDEX IF NOT EXISTS idx_ad_report_rows_data ON ad_report_rows USING GIN(row_data);
