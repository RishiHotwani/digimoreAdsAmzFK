import type { Db } from '../../db/tx';
import { withTx } from '../../db/tx';
import { logger } from '../../utils/logger';
import { ALERT_DEFAULTS, getSetting } from '../settings/settings.service';
import type { Detection } from './logic';
import { RULES, type Rule } from './rules';

/**
 * Runs every rule and reconciles the alerts table:
 * - re-detected → same alert updated (last_seen_at, ₹ impact, explanation); acknowledged alerts stay acknowledged;
 * - new → inserted, unless the same rule+entity was closed as not_applicable / strategic_exception within the snooze window;
 * - no longer detected → auto-closed as 'fixed' — only for rules that ran successfully this time.
 */
export type RuleOutcome = { rule: string; detected: number; opened: number; updated: number; autoClosed: number; snoozed: number; error?: string };

export async function persistDetections(db: Db, profileId: string, ruleKey: string, detections: Detection[], settingsVersion: number, snoozeDays: number): Promise<Omit<RuleOutcome, 'rule' | 'detected'>> {
  return withTx(db, async tx => {
    const snoozed = new Set((await tx.query(
      `SELECT DISTINCT entity_type || '|' || entity_id AS k FROM alerts
        WHERE profile_id=$1 AND rule_key=$2 AND status='closed' AND close_reason IN ('not_applicable','strategic_exception')
          AND closed_at > NOW() - ($3 || ' days')::interval`, [profileId, ruleKey, String(snoozeDays)])).rows.map(r => r.k as string));
    const active = (await tx.query(`SELECT id, entity_type || '|' || entity_id AS k FROM alerts WHERE profile_id=$1 AND rule_key=$2 AND status <> 'closed'`, [profileId, ruleKey])).rows;
    const activeKeys = new Set(active.map(r => r.k as string));

    let opened = 0, updated = 0, snoozedCount = 0;
    const seen = new Set<string>();
    for (const d of detections) {
      const k = `${d.entityType}|${d.entityId}`;
      if (seen.has(k)) continue; // a rule must not emit the same entity twice
      seen.add(k);
      if (!activeKeys.has(k) && snoozed.has(k)) { snoozedCount++; continue; }
      const res = await tx.query(
        `INSERT INTO alerts (profile_id, rule_key, severity, intent, entity_type, entity_id, entity_label, impact_inr, explanation, inputs, settings_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)
         ON CONFLICT (profile_id, rule_key, entity_type, entity_id) WHERE status <> 'closed'
         DO UPDATE SET severity=EXCLUDED.severity, intent=EXCLUDED.intent, entity_label=EXCLUDED.entity_label, impact_inr=EXCLUDED.impact_inr,
                       explanation=EXCLUDED.explanation, inputs=EXCLUDED.inputs, settings_version=EXCLUDED.settings_version, last_seen_at=NOW()
         RETURNING (xmax = 0) AS inserted`,
        [profileId, ruleKey, d.severity, d.intent, d.entityType, d.entityId, d.entityLabel, d.impactInr === null ? null : Math.round(d.impactInr * 100) / 100, d.explanation, JSON.stringify(d.inputs), settingsVersion]);
      if (res.rows[0].inserted) opened++; else updated++;
    }
    const gone = active.filter(r => !seen.has(r.k)).map(r => r.id);
    if (gone.length) {
      await tx.query(
        `UPDATE alerts SET status='closed', close_reason='fixed', close_note='Auto-resolved: condition no longer detected', closed_at=NOW() WHERE id = ANY($1::bigint[])`, [gone]);
    }
    return { opened, updated, autoClosed: gone.length, snoozed: snoozedCount };
  });
}

export async function evaluateAlerts(db: Db, profileId: string, today: string, rules: Rule[] = RULES): Promise<RuleOutcome[]> {
  const { value: settings, version } = await getSetting(db, 'alerts', ALERT_DEFAULTS);
  const outcomes: RuleOutcome[] = [];
  for (const rule of rules) {
    try {
      const detections = await rule.run({ db, profileId, today, settings });
      outcomes.push({ rule: rule.key, detected: detections.length, ...(await persistDetections(db, profileId, rule.key, detections, version, settings.snoozeDays)) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error({ rule: rule.key, err: msg }, 'alert rule failed');
      outcomes.push({ rule: rule.key, detected: 0, opened: 0, updated: 0, autoClosed: 0, snoozed: 0, error: msg }); // its alerts stay as they were
    }
  }
  return outcomes;
}
