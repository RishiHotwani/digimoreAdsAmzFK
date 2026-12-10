-- Retail uploads become layered by report type (Vendor Central's Daily / Weekly / Monthly / Quarterly / Yearly / Custom).
-- Before: any overlap superseded the older upload, so a monthly file and a year-to-date file could not coexist.
-- After: only uploads of the same type replace each other; readers pick a non-overlapping set (retail-segments.ts).

ALTER TABLE retail_uploads ADD COLUMN IF NOT EXISTS grain TEXT;

-- Backfill from the dates, using Amazon's "Reporting Range" label for in-progress periods (e.g. a month to date).
-- Mirrors classifyGrain() in src/modules/retail/retail-segments.ts.
UPDATE retail_uploads u SET grain = CASE
    WHEN x.lbl IN ('day', 'daily') AND u.range_from = u.range_to THEN 'day'
    WHEN x.lbl IN ('week', 'weekly') AND u.range_to - u.range_from <= 6 THEN 'week'
    WHEN x.lbl IN ('month', 'monthly') AND u.range_from = date_trunc('month', u.range_from)::date AND u.range_to <= x.month_end THEN 'month'
    WHEN x.lbl IN ('quarter', 'quarterly') AND u.range_from = date_trunc('quarter', u.range_from)::date AND u.range_to <= x.quarter_end THEN 'quarter'
    WHEN x.lbl IN ('year', 'yearly') AND u.range_from = date_trunc('year', u.range_from)::date AND u.range_to <= x.year_end THEN 'year'
    WHEN u.range_from = u.range_to THEN 'day'
    WHEN u.range_to - u.range_from = 6 THEN 'week'
    WHEN u.range_from = date_trunc('month', u.range_from)::date AND u.range_to = x.month_end THEN 'month'
    WHEN u.range_from = date_trunc('quarter', u.range_from)::date AND u.range_to = x.quarter_end THEN 'quarter'
    WHEN u.range_from = date_trunc('year', u.range_from)::date AND u.range_to = x.year_end THEN 'year'
    ELSE 'custom' END
FROM (
  SELECT id, lower(COALESCE(meta->'raw'->>'Reporting Range', '')) AS lbl,
         (date_trunc('month', range_from) + interval '1 month - 1 day')::date AS month_end,
         (date_trunc('quarter', range_from) + interval '3 months - 1 day')::date AS quarter_end,
         (date_trunc('year', range_from) + interval '1 year - 1 day')::date AS year_end
    FROM retail_uploads
) x
WHERE x.id = u.id AND u.grain IS NULL;

ALTER TABLE retail_uploads ALTER COLUMN grain SET DEFAULT 'custom';
ALTER TABLE retail_uploads ALTER COLUMN grain SET NOT NULL;
ALTER TABLE retail_uploads ADD CONSTRAINT retail_uploads_grain_check CHECK (grain IN ('day', 'week', 'month', 'quarter', 'year', 'custom'));
CREATE INDEX IF NOT EXISTS idx_retail_uploads_live_grain ON retail_uploads(grain, range_from, range_to) WHERE status IN ('success', 'warning');

-- Restore uploads that were superseded only because of the old any-overlap rule, newest first, as long as no live upload
-- conflicts under the new rule (same type and overlapping; for Custom, same type and same start date).
-- Their fact rows were never deleted, so restoring is a status change.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT id, grain, range_from, range_to FROM retail_uploads WHERE status = 'superseded' ORDER BY committed_at DESC NULLS LAST, id DESC LOOP
    IF NOT EXISTS (
      SELECT 1 FROM retail_uploads l
       WHERE l.status IN ('success', 'warning') AND l.grain = r.grain
         AND l.range_from <= r.range_to AND l.range_to >= r.range_from
         AND (r.grain <> 'custom' OR l.range_from = r.range_from)
    ) THEN
      UPDATE retail_uploads SET superseded_by = NULL,
        status = CASE WHEN rows_rejected > 0 OR unmapped_asins > 0 OR issues @> '[{"level":"warning"}]'::jsonb THEN 'warning' ELSE 'success' END
       WHERE id = r.id;
    END IF;
  END LOOP;
END $$;
