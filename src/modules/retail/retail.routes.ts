import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getPool } from '../../db/database';
import { commitRetailUpload, discardRetailPreview, listRetailUploads, previewRetailUpload, RetailUploadConflict } from './retail-import.service';
import { retailCalendar } from './retail-segments';
import { istDate } from '../scheduler/scheduler';

export const retailRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, /\.(csv|xlsx)$/i.test(file.originalname))
});

const idParam = z.coerce.number().int().positive();

/** Step 1: upload → validated preview (nothing is counted until commit). */
retailRouter.post('/uploads', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) { res.status(400).json({ error: 'Attach one .csv or .xlsx file (max 10 MB) in the "file" field' }); return; }
    const preview = await previewRetailUpload(getPool(), { fileName: req.file.originalname, buffer: req.file.buffer, userId: req.user!.id });
    res.status(preview.status === 'failure' ? 422 : 200).json(preview);
  } catch (err) { next(err); }
});

/** Step 2: commit a preview. Overlapping ranges need { replace: true }. */
retailRouter.post('/uploads/:id/commit', async (req, res, next) => {
  try {
    const id = idParam.safeParse(req.params.id);
    if (!id.success) { res.status(400).json({ error: 'Invalid upload id' }); return; }
    const replace = z.object({ replace: z.boolean().default(false) }).safeParse(req.body ?? {});
    if (!replace.success) { res.status(400).json({ error: 'replace must be a boolean' }); return; }
    res.json(await commitRetailUpload(getPool(), id.data, { replace: replace.data.replace, userId: req.user!.id }));
  } catch (err) {
    if (err instanceof RetailUploadConflict) { res.status(409).json({ error: err.message, overlapping: err.overlapping }); return; }
    if (err instanceof Error && /^Upload not found/.test(err.message)) { res.status(404).json({ error: err.message }); return; }
    if (err instanceof Error && /only previews can be committed/.test(err.message)) { res.status(409).json({ error: err.message }); return; }
    next(err);
  }
});

retailRouter.delete('/uploads/:id', async (req, res, next) => {
  try {
    const id = idParam.safeParse(req.params.id);
    if (!id.success) { res.status(400).json({ error: 'Invalid upload id' }); return; }
    const ok = await discardRetailPreview(getPool(), id.data);
    res.status(ok ? 204 : 404).end();
  } catch (err) { next(err); }
});

retailRouter.get('/uploads', async (_req, res, next) => {
  try { res.json({ uploads: await listRetailUploads(getPool()) }); } catch (err) { next(err); }
});

/** What is imported for each month of a calendar year, and the quarter / year / custom reports alongside. No money beyond retail totals. */
retailRouter.get('/calendar', async (req, res, next) => {
  try {
    const thisYear = Number(istDate(new Date()).slice(0, 4));
    const year = z.coerce.number().int().min(2015).max(thisYear + 1).default(thisYear).safeParse(req.query.year ?? undefined);
    if (!year.success) { res.status(400).json({ error: 'Invalid year' }); return; }
    const months = Array.from({ length: 12 }, (_, m) => ({
      from: new Date(Date.UTC(year.data, m, 1)).toISOString().slice(0, 10),
      to: new Date(Date.UTC(year.data, m + 1, 0)).toISOString().slice(0, 10)
    }));
    res.json({ year: year.data, ...(await retailCalendar(getPool(), months)) });
  } catch (err) { next(err); }
});
