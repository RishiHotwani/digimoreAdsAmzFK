-- Separate "request attempts" from polling; lets stuck Amazon reports be re-requested.
ALTER TABLE report_jobs ADD COLUMN IF NOT EXISTS requested_at TIMESTAMPTZ;
UPDATE report_jobs SET requested_at = updated_at WHERE status = 'requested' AND requested_at IS NULL;
