-- Command Center core: product master, retail uploads (versioned), private COGS, settings, users, alerts, audit.
-- Ads fact/snapshot tables follow in 003 once report column sets are validated against the live API.
-- The migration runner (scripts/migrate.ts) wraps each file in a transaction.

-- ---------- Users / RBAC ----------
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('director', 'ads_manager')),
  password_hash TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------- Product master ----------
-- One row per ASIN. model_code is auto-suggested from the title; model_source records whether an admin overrode it.
CREATE TABLE IF NOT EXISTS product_master (
  asin TEXT PRIMARY KEY CHECK (asin ~ '^[A-Z0-9]{10}$'),
  title TEXT,
  brand TEXT,
  model_code TEXT,
  model_source TEXT NOT NULL DEFAULT 'auto' CHECK (model_source IN ('auto', 'admin')),
  category TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_product_master_model ON product_master(model_code);

-- ---------- Retail uploads ----------
CREATE TABLE IF NOT EXISTS retail_uploads (
  id BIGSERIAL PRIMARY KEY,
  file_name TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  range_from DATE NOT NULL,
  range_to DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('preview', 'success', 'warning', 'failure', 'superseded')),
  rows_accepted INTEGER NOT NULL DEFAULT 0,
  rows_rejected INTEGER NOT NULL DEFAULT 0,
  unmapped_asins INTEGER NOT NULL DEFAULT 0,
  total_ordered_revenue NUMERIC(16,2) NOT NULL DEFAULT 0,
  total_ordered_units INTEGER NOT NULL DEFAULT 0,
  issues JSONB NOT NULL DEFAULT '[]'::jsonb,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  uploaded_by BIGINT REFERENCES users(id),
  superseded_by BIGINT REFERENCES retail_uploads(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  committed_at TIMESTAMPTZ,
  CHECK (range_to >= range_from)
);
CREATE INDEX IF NOT EXISTS idx_retail_uploads_range ON retail_uploads(range_from, range_to) WHERE status IN ('success', 'warning');

-- One row per ASIN per upload. With daily exports range_from = range_to; multi-day uploads are kept as a period
-- (never spread across days) so TACoS is only computed over ranges the data truly covers.
CREATE TABLE IF NOT EXISTS fact_retail_period (
  upload_id BIGINT NOT NULL REFERENCES retail_uploads(id) ON DELETE CASCADE,
  asin TEXT NOT NULL,
  range_from DATE NOT NULL,
  range_to DATE NOT NULL,
  ordered_revenue NUMERIC(14,2) NOT NULL,
  ordered_units INTEGER NOT NULL,
  shipped_units INTEGER,
  customer_returns INTEGER,
  PRIMARY KEY (upload_id, asin)
);
CREATE INDEX IF NOT EXISTS idx_fact_retail_range ON fact_retail_period(range_from, range_to);
CREATE INDEX IF NOT EXISTS idx_fact_retail_asin ON fact_retail_period(asin, range_from);

-- ---------- Private cost data ----------
-- Only the cost engine and the director-only admin route may read this schema.
CREATE SCHEMA IF NOT EXISTS private;
CREATE TABLE IF NOT EXISTS private.cogs (
  model_code TEXT NOT NULL,
  cogs_per_unit NUMERIC(12,2) NOT NULL CHECK (cogs_per_unit >= 0),
  effective_from DATE NOT NULL,
  uploaded_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (model_code, effective_from)
);

-- ---------- Settings (versioned; thresholds, targets, P&L assumptions) ----------
CREATE TABLE IF NOT EXISTS settings (
  id BIGSERIAL PRIMARY KEY,
  key TEXT NOT NULL,
  value JSONB NOT NULL,
  version INTEGER NOT NULL,
  changed_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (key, version)
);

-- ---------- Alerts ----------
CREATE TABLE IF NOT EXISTS alerts (
  id BIGSERIAL PRIMARY KEY,
  profile_id TEXT NOT NULL,
  rule_key TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'attention', 'opportunity')),
  intent TEXT NOT NULL CHECK (intent IN ('reduce_waste', 'improve_rank', 'scale_profitable', 'protect_margin', 'data_quality')),
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  entity_label TEXT,
  impact_inr NUMERIC(14,2),
  explanation TEXT NOT NULL,
  inputs JSONB NOT NULL,
  settings_version INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'closed')),
  close_reason TEXT CHECK (close_reason IN ('fixed', 'monitoring', 'not_applicable', 'strategic_exception')),
  close_note TEXT,
  owner_id BIGINT REFERENCES users(id),
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  CHECK ((status = 'closed') = (close_reason IS NOT NULL))
);
-- At most one open/acknowledged alert per rule + entity; re-detection updates last_seen_at.
CREATE UNIQUE INDEX IF NOT EXISTS uq_alerts_active ON alerts(profile_id, rule_key, entity_type, entity_id) WHERE status <> 'closed';
CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts(status, severity, impact_inr DESC);

-- ---------- Audit log ----------
CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT REFERENCES users(id),
  action TEXT NOT NULL,
  target TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);
