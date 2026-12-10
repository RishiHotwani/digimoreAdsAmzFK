import type { Db } from '../../db/tx';

/**
 * Versioned settings (thresholds, targets). Each change inserts a new version; alerts record the version they used,
 * so "why did this fire?" stays answerable after thresholds change.
 */
export const ALERT_DEFAULTS = {
  targetAcos: 0.25,                  // account target until model-level break-even (COGS) is available
  waste: { lookbackDays: 30, confidence: 0.95, maxSpendWithoutOrder: 1500, minSpend: 300, criticalWeeklyInr: 2500 },
  anomaly: { z: 3, minPoints: 6, weeks: 12 },
  budgetCapped: { maxTimeInBudget: 0.9, acosLookbackDays: 14, minWeeklyMissedSales: 2000 },
  delivery: { accountShare: 0.5, salesLookbackDays: 14 },
  stale: { reportLagDays: 2, budgetUsageMaxMinutes: 120, snapshotMaxHours: 6 },
  snoozeDays: 30
};
export type AlertSettings = typeof ALERT_DEFAULTS;

function deepMerge<T>(base: T, over: unknown): T {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    if (!(k in out)) continue; // ignore unknown keys
    const b = out[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) ? deepMerge(b, v) : typeof v === typeof b ? v : b;
  }
  return out as T;
}

export async function getSetting<T>(db: Db, key: string, defaults: T): Promise<{ value: T; version: number }> {
  const r = await db.query(`SELECT value, version FROM settings WHERE key=$1 ORDER BY version DESC LIMIT 1`, [key]);
  return r.rows[0] ? { value: deepMerge(defaults, r.rows[0].value), version: r.rows[0].version } : { value: defaults, version: 0 };
}

export async function saveSetting(db: Db, key: string, value: unknown, userId: number | null) {
  const r = await db.query(
    `INSERT INTO settings (key, value, version, changed_by)
     VALUES ($1, $2::jsonb, COALESCE((SELECT MAX(version) FROM settings WHERE key=$1), 0) + 1, $3) RETURNING version`,
    [key, JSON.stringify(value), userId]);
  return r.rows[0].version as number;
}
