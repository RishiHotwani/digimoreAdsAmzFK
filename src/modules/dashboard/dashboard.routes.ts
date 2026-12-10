import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env';
import { getPool } from '../../db/database';
import { commandCenter, validateRange, type AdProduct } from '../metrics/metrics.service';
import { istDate } from '../scheduler/scheduler';
import { ALERT_DEFAULTS, getSetting } from '../settings/settings.service';
import { buildBriefing } from './briefing';

/** Ad and business KPIs only — no COGS-derived fields, so it is safe for every role. */
export const dashboardRouter = Router();

const query = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  adProduct: z.string().optional().transform(s => (s ? s.split(',').map(x => x.trim().toUpperCase()) : undefined))
    .pipe(z.array(z.enum(['SP', 'SB', 'SD'])).optional()),
  portfolio: z.string().regex(/^\d{1,20}$/).optional()
});

function defaultRange(today: string) {
  const t = new Date(`${today}T00:00:00Z`).getTime();
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { from: iso(t - 7 * 86400_000), to: iso(t - 86400_000) }; // last 7 complete days (IST)
}

dashboardRouter.get('/command-center', async (req, res, next) => {
  try {
    const q = query.safeParse(req.query);
    if (!q.success) { res.status(400).json({ error: 'Invalid filters', details: q.error.issues.map(i => `${i.path.join('.')}: ${i.message}`) }); return; }
    const profileId = env.AMAZON_ADS_PROFILE_DIGIMORE;
    if (!profileId) { res.status(503).json({ error: 'No advertising profile configured' }); return; }
    const today = istDate(new Date());
    const range = q.data.from && q.data.to ? { from: q.data.from, to: q.data.to } : defaultRange(today);
    const invalid = validateRange(range);
    if (invalid) { res.status(400).json({ error: invalid }); return; }
    const db = getPool();
    const cc = await commandCenter(db, { profileId, ...range, adProducts: q.data.adProduct as AdProduct[] | undefined, portfolioId: q.data.portfolio }, today);
    const { value: settings } = await getSetting(db, 'alerts', ALERT_DEFAULTS);
    const cur = cc.kpis.current;
    const briefing = await buildBriefing(db, {
      profileId, days: cc.period.days, targetAcos: settings.targetAcos, maturingDays: cc.dataMaturity.maturingDays.length, tacos: cur.business.tacos,
      current: { spend: cur.ad.spend, sales: cur.ad.sales, acos: cur.ad.acos, orders: cur.ad.orders },
      change: { spend: cc.kpis.change.ad.spend, sales: cc.kpis.change.ad.sales, acos: cc.kpis.change.ad.acos }
    });
    // Top open items for the panel (alert rows are role-safe: no COGS-derived fields).
    const attention = (await db.query(
      `SELECT id, rule_key, severity, intent, entity_type, entity_label, impact_inr::float8 AS impact_inr_per_week, explanation, first_seen_at
         FROM alerts WHERE profile_id=$1 AND status <> 'closed'
        ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'attention' THEN 1 ELSE 2 END, impact_inr DESC NULLS LAST LIMIT 6`, [profileId])).rows;
    const counts = (await db.query(`SELECT severity, COUNT(*)::int n FROM alerts WHERE profile_id=$1 AND status <> 'closed' GROUP BY 1`, [profileId])).rows;
    res.json({ ...cc, targetAcos: settings.targetAcos, briefing, attention: { items: attention, counts: Object.fromEntries(counts.map(c => [c.severity, c.n])) } });
  } catch (err) { next(err); }
});
