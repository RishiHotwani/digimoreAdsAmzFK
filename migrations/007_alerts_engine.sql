-- Alerts engine: add the "restore delivery" intent and a snooze-friendly lookup index.
ALTER TABLE alerts DROP CONSTRAINT IF EXISTS alerts_intent_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_intent_check
  CHECK (intent IN ('reduce_waste', 'improve_rank', 'scale_profitable', 'protect_margin', 'data_quality', 'restore_delivery'));
CREATE INDEX IF NOT EXISTS idx_alerts_closed_lookup ON alerts(profile_id, rule_key, entity_type, entity_id, closed_at DESC) WHERE status = 'closed';
