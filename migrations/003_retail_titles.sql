-- Keep the title/brand from each upload so committing a preview can refresh product_master
-- (the master is not touched until commit).
ALTER TABLE fact_retail_period ADD COLUMN IF NOT EXISTS product_title TEXT;
ALTER TABLE fact_retail_period ADD COLUMN IF NOT EXISTS brand TEXT;
