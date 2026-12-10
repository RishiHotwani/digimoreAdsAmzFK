import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../../config/env';
import { getPool } from '../../db/database';
import { istDate } from '../scheduler/scheduler';
import { deleteStatement, importStatement, statementMonthsReport } from './ad-statements.service';

/** Ads billing statements: spend only, no COGS. Mounted for both roles. */
export const adStatementsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 24 },
  fileFilter: (_req, file, cb) => cb(null, /\.pdf$/i.test(file.originalname))
});

function profile(res: import('express').Response): string | null {
  const id = env.AMAZON_ADS_PROFILE_DIGIMORE;
  if (!id) res.status(503).json({ error: 'No advertising profile configured' });
  return id ?? null;
}

/** One or more statement PDFs in the "files" field. Each is imported on its own; a bad file doesn't stop the rest. */
adStatementsRouter.post('/', upload.array('files', 24), async (req, res, next) => {
  try {
    const profileId = profile(res);
    if (!profileId) return;
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!files.length) { res.status(400).json({ error: 'Attach one or more statement PDFs (max 10 MB each) in the "files" field' }); return; }
    const results = [];
    for (const f of files) {
      results.push(await importStatement(getPool(), { profileId, fileName: f.originalname, buffer: f.buffer, userId: req.user!.id }));
    }
    res.status(results.every(r => r.status === 'failure') ? 422 : 200).json({ results });
  } catch (err) { next(err); }
});

/** Month table: billed spend, API spend and coverage, and which source the P&L uses. */
adStatementsRouter.get('/', async (_req, res, next) => {
  try {
    const profileId = profile(res);
    if (!profileId) return;
    res.json(await statementMonthsReport(getPool(), profileId, istDate(new Date())));
  } catch (err) { next(err); }
});

adStatementsRouter.delete('/:id', async (req, res, next) => {
  try {
    const profileId = profile(res);
    if (!profileId) return;
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) { res.status(400).json({ error: 'Invalid statement id' }); return; }
    res.status((await deleteStatement(getPool(), profileId, id.data, req.user!.id)) ? 204 : 404).end();
  } catch (err) { next(err); }
});
