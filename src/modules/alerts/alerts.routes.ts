import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env';
import { getPool } from '../../db/database';
import { withTx } from '../../db/tx';

/**
 * Alert queue. Impacts are ad sales/spend figures only — nothing COGS-derived — so both roles may read it.
 * If a margin rule is added later, strip its COGS-derived inputs for non-directors here.
 */
export const alertsRouter = Router();

const listQuery = z.object({
  status: z.enum(['active', 'open', 'acknowledged', 'closed']).default('active'),
  severity: z.enum(['critical', 'attention', 'opportunity']).optional(),
  rule: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0)
});

alertsRouter.get('/', async (req, res, next) => {
  try {
    const q = listQuery.safeParse(req.query);
    if (!q.success) { res.status(400).json({ error: 'Invalid filters' }); return; }
    const { status, severity, rule, limit, offset } = q.data;
    const params: unknown[] = [env.AMAZON_ADS_PROFILE_DIGIMORE];
    let where = 'a.profile_id = $1';
    where += status === 'active' ? ` AND a.status <> 'closed'` : ` AND a.status = $${params.push(status)}`;
    if (severity) where += ` AND a.severity = $${params.push(severity)}`;
    if (rule) where += ` AND a.rule_key = $${params.push(rule)}`;
    const db = getPool();
    const rows = (await db.query(
      `SELECT a.id, a.rule_key, a.severity, a.intent, a.entity_type, a.entity_id, a.entity_label, a.impact_inr::float8 AS impact_inr_per_week,
              a.explanation, a.inputs, a.status, a.close_reason, a.close_note, a.first_seen_at, a.last_seen_at, a.closed_at, u.display_name AS owner
         FROM alerts a LEFT JOIN users u ON u.id = a.owner_id WHERE ${where}
        ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'attention' THEN 1 ELSE 2 END, a.impact_inr DESC NULLS LAST, a.id
        LIMIT $${params.push(limit)} OFFSET $${params.push(offset)}`, params)).rows;
    const summary = (await db.query(
      `SELECT severity, COUNT(*)::int AS count, COALESCE(SUM(impact_inr), 0)::float8 AS impact_inr_per_week
         FROM alerts WHERE profile_id=$1 AND status <> 'closed' GROUP BY 1`, [env.AMAZON_ADS_PROFILE_DIGIMORE])).rows;
    res.json({ alerts: rows, summary, note: 'Waste impacts of search-term and keyword alerts can overlap; do not add them up for a total.' });
  } catch (err) { next(err); }
});

const idParam = z.coerce.number().int().positive();

alertsRouter.post('/:id/acknowledge', async (req, res, next) => {
  try {
    const id = idParam.safeParse(req.params.id);
    if (!id.success) { res.status(400).json({ error: 'Invalid id' }); return; }
    const changed = await withTx(getPool(), async tx => {
      const u = await tx.query(`UPDATE alerts SET status='acknowledged', owner_id=$2 WHERE id=$1 AND profile_id=$3 AND status='open' RETURNING id`, [id.data, req.user!.id, env.AMAZON_ADS_PROFILE_DIGIMORE]);
      if (u.rowCount) await tx.query(`INSERT INTO audit_log (user_id, action, target) VALUES ($1,'alert.acknowledge',$2)`, [req.user!.id, `alerts:${id.data}`]);
      return u.rowCount;
    });
    if (!changed) { res.status(409).json({ error: 'Alert not found or not open' }); return; }
    res.status(204).end();
  } catch (err) { next(err); }
});

const closeBody = z.object({ reason: z.enum(['fixed', 'monitoring', 'not_applicable', 'strategic_exception']), note: z.string().trim().max(1000).optional() })
  .refine(b => !['not_applicable', 'strategic_exception'].includes(b.reason) || (b.note?.length ?? 0) >= 5, { message: 'A short note is required for this reason' });

alertsRouter.post('/:id/close', async (req, res, next) => {
  try {
    const id = idParam.safeParse(req.params.id);
    const body = closeBody.safeParse(req.body ?? {});
    if (!id.success || !body.success) { res.status(400).json({ error: body.success ? 'Invalid id' : body.error.issues[0].message }); return; }
    const changed = await withTx(getPool(), async tx => {
      const u = await tx.query(
        `UPDATE alerts SET status='closed', close_reason=$2, close_note=$3, closed_at=NOW(), owner_id=COALESCE(owner_id, $4)
          WHERE id=$1 AND profile_id=$5 AND status <> 'closed' RETURNING id`,
        [id.data, body.data.reason, body.data.note ?? null, req.user!.id, env.AMAZON_ADS_PROFILE_DIGIMORE]);
      if (u.rowCount) await tx.query(`INSERT INTO audit_log (user_id, action, target, details) VALUES ($1,'alert.close',$2,$3::jsonb)`, [req.user!.id, `alerts:${id.data}`, JSON.stringify(body.data)]);
      return u.rowCount;
    });
    if (!changed) { res.status(409).json({ error: 'Alert not found or already closed' }); return; }
    res.status(204).end();
  } catch (err) { next(err); }
});
