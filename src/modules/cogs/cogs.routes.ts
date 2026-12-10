import { Router } from 'express';
import multer from 'multer';
import { getPool } from '../../db/database';
import { istDate } from '../scheduler/scheduler';
import { applyCostUpload, listCurrentCogs } from './cogs.service';

/** Mounted behind requireRole('director') — see routes/v1.ts. Nothing here may be exposed to ads_manager. */
export const cogsRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 }, fileFilter: (_r, f, cb) => cb(null, /\.(csv|xlsx)$/i.test(f.originalname)) });

// ?dryRun=1 validates and previews; without it the valid rows are committed (rejected rows are listed, never guessed).
cogsRouter.post('/', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) { res.status(400).json({ error: 'Attach one .csv or .xlsx file (max 5 MB) in the "file" field' }); return; }
    const today = istDate(new Date());
    const since = new Date(Date.parse(`${today}T00:00:00Z`) - 30 * 86400_000).toISOString().slice(0, 10);
    const result = await applyCostUpload(getPool(), { fileName: req.file.originalname, buffer: req.file.buffer, userId: req.user!.id, today, dryRun: req.query.dryRun === '1', spendSince: since });
    res.set('Cache-Control', 'no-store');
    res.status('fileError' in result && result.fileError ? 422 : 200).json(result);
  } catch (err) { next(err); }
});

cogsRouter.get('/', async (_req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json({ cogs: await listCurrentCogs(getPool(), istDate(new Date())) });
  } catch (err) { next(err); }
});
