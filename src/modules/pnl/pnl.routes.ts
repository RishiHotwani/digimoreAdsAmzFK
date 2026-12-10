import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env';
import { getPool } from '../../db/database';
import { validateRange } from '../metrics/metrics.service';
import { istDate } from '../scheduler/scheduler';
import { modelPnl } from './pnl.service';
import { pnlReport, pnlTrend } from './pnl-report.service';
import { toGuidance } from './guidance';

/** Mounted behind requireRole('director') — P&L and break-even figures reveal COGS. */
export const pnlRouter = Router();
/** Mounted for both roles — returns only status and a rounded ACOS ceiling (see guidance.ts). */
export const guidanceRouter = Router();

const query = z.object({ from: z.string().optional(), to: z.string().optional() });

function parseRange(reqQuery: unknown): { range?: { from: string; to: string }; error?: string } {
  const q = query.safeParse(reqQuery);
  if (!q.success) return { error: 'Invalid filters' };
  const today = new Date(`${istDate(new Date())}T00:00:00Z`).getTime();
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const range = q.data.from && q.data.to ? { from: q.data.from, to: q.data.to } : { from: iso(today - 30 * 86400_000), to: iso(today - 86400_000) };
  const invalid = validateRange(range);
  return invalid ? { error: invalid } : { range };
}

pnlRouter.get('/models', async (req, res, next) => {
  try {
    const { range, error } = parseRange(req.query);
    if (!range) { res.status(400).json({ error }); return; }
    const profileId = env.AMAZON_ADS_PROFILE_DIGIMORE;
    if (!profileId) { res.status(503).json({ error: 'No advertising profile configured' }); return; }
    res.set('Cache-Control', 'no-store');
    res.json(await modelPnl(getPool(), profileId, range));
  } catch (err) { next(err); }
});

/** Director P&L report: summary, categories and every model for one period (see pnl-report.service.ts). */
pnlRouter.get('/report', async (req, res, next) => {
  try {
    const { range, error } = parseRange(req.query);
    if (!range) { res.status(400).json({ error }); return; }
    const profileId = env.AMAZON_ADS_PROFILE_DIGIMORE;
    if (!profileId) { res.status(503).json({ error: 'No advertising profile configured' }); return; }
    res.set('Cache-Control', 'no-store');
    res.json(await pnlReport(getPool(), profileId, range));
  } catch (err) { next(err); }
});

pnlRouter.get('/trend', async (req, res, next) => {
  try {
    const months = z.coerce.number().int().min(1).max(24).default(12).safeParse(req.query.months ?? undefined);
    if (!months.success) { res.status(400).json({ error: 'months must be 1–24' }); return; }
    const profileId = env.AMAZON_ADS_PROFILE_DIGIMORE;
    if (!profileId) { res.status(503).json({ error: 'No advertising profile configured' }); return; }
    res.set('Cache-Control', 'no-store');
    res.json(await pnlTrend(getPool(), profileId, istDate(new Date()), months.data));
  } catch (err) { next(err); }
});

guidanceRouter.get('/', async (req, res, next) => {
  try {
    const { range, error } = parseRange(req.query);
    if (!range) { res.status(400).json({ error }); return; }
    const profileId = env.AMAZON_ADS_PROFILE_DIGIMORE;
    if (!profileId) { res.status(503).json({ error: 'No advertising profile configured' }); return; }
    const r = await modelPnl(getPool(), profileId, range);
    res.set('Cache-Control', 'no-store');
    // Built field by field from an allow-list: nothing from the full P&L object passes through by accident.
    res.json({ range: r.range, unallocatedSpend: r.unallocated.spend, models: r.models.map(toGuidance) });
  } catch (err) { next(err); }
});
