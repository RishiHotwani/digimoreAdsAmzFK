-- Costs are kept per ASIN (the company Cost Master is ASIN-level; ASINs of one model can differ in cost).
-- Model-level cost = units-weighted average of its ASINs, computed at query time. Director-only data.
CREATE TABLE IF NOT EXISTS private.cogs_asin (
  asin TEXT NOT NULL CHECK (asin ~ '^[A-Z0-9]{10}$'),
  cogs_per_unit NUMERIC(12,2) NOT NULL CHECK (cogs_per_unit >= 0),
  effective_from DATE NOT NULL,
  uploaded_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (asin, effective_from)
);
-- The model-level table was never populated; costs now live per ASIN.
DROP TABLE IF EXISTS private.cogs;
