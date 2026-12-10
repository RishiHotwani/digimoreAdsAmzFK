-- Reference selling price (ASP) per ASIN from the company pricing sheet ("Amazon Selling Price (New)").
-- The P&L report uses it instead of revenue ÷ units; ASINs not in the sheet fall back to the calculated ASP.
CREATE TABLE IF NOT EXISTS asp_asin (
  asin TEXT PRIMARY KEY CHECK (asin ~ '^[A-Z0-9]{10}$'),
  asp NUMERIC(12,2) NOT NULL CHECK (asp > 0),
  sku TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
