import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { getPool } from '../src/db/database';
import { commitRetailUpload, discardRetailPreview, previewRetailUpload, RetailUploadConflict } from '../src/modules/retail/retail-import.service';
import { retailCoverage } from '../src/modules/metrics/metrics.service';

/** A minimal Retail Analytics export with one ASIN. */
function exportCsv(label: string, from: string, to: string, revenue: number, units: number) {
  const ddmmyy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`;
  return Buffer.from([
    `Programme=[Retail],View By=[ASIN],Currency=[INR],Reporting Range=[${label}],Viewing Range=[${ddmmyy(from)} - ${ddmmyy(to)}],Report Updated=[06/12/26]`,
    'ASIN,"Product Title",Brand,"Ordered Revenue","Ordered Units","Shipped Revenue","Shipped COGS","Shipped Units","Customer Returns"',
    `B0CSW9C5HG,"Voice Amplifier (D-1200)",DIGIMORE,"₹${revenue}.00","${units}",₹0.00,₹0.00,"${units}",0`
  ].join('\n'));
}

// Runs against the configured database inside a transaction that is always rolled back.
const run = env.DATABASE_URL ? describe : describe.skip;
const FILE = 'Sales_ASIN_Manufacturing_Retail_India_Custom_1-1-2026_1-12-2026.csv';
const buffer = readFileSync(join(__dirname, '..', 'docs', FILE));

run('retail import (integration, rolled back)', () => {
  let db: PoolClient;
  beforeEach(async () => {
    db = await getPool().connect();
    await db.query('BEGIN');
    // Start from an empty retail state inside the transaction (rolled back after each test, so real data is untouched).
    await db.query('DELETE FROM fact_retail_period');
    await db.query('UPDATE retail_uploads SET superseded_by = NULL');
    await db.query('DELETE FROM retail_uploads');
    await db.query('DELETE FROM product_master');
  });
  afterEach(async () => { await db.query('ROLLBACK'); db.release(); });
  afterAll(async () => { await getPool().end(); });

  it('previews without touching product master or counting the data', async () => {
    const p = await previewRetailUpload(db, { fileName: FILE, buffer, userId: null });
    expect(p.status).toBe('preview');
    expect(p.range).toEqual({ from: '2026-01-01', to: '2026-12-01' });
    expect(p.rowsAccepted).toBe(168);
    expect(p.totals.orderedRevenue).toBeCloseTo(253056728.84, 2);
    expect(p.unmappedAsins.map(u => u.asin).sort()).toEqual(['B0FNDMK8LX', 'B0FNDPDNMS', 'B0G3VV1122']);
    const staged = await db.query('SELECT COUNT(*)::int n FROM fact_retail_period WHERE upload_id=$1', [p.uploadId]);
    expect(staged.rows[0].n).toBe(168);
    const master = await db.query('SELECT COUNT(*)::int n FROM product_master WHERE asin = ANY($1)', [p.newAsins]);
    expect(master.rows[0].n).toBe(0);
  });

  it('commits as warning (zero shipped revenue, unmapped ASINs) and fills product master with suggested models', async () => {
    const p = await previewRetailUpload(db, { fileName: FILE, buffer, userId: null });
    const c = await commitRetailUpload(db, p.uploadId, { replace: false, userId: null });
    expect(c.status).toBe('warning');
    const m = await db.query(`SELECT model_code FROM product_master WHERE asin='B0CSW9C5HG'`);
    expect(m.rows[0].model_code).toBe('D-1200');
  });

  it('never overwrites a model an admin set', async () => {
    await db.query(`INSERT INTO product_master (asin, model_code, model_source) VALUES ('B0CSW9C5HG','ADMIN-MODEL','admin')`);
    const p = await previewRetailUpload(db, { fileName: FILE, buffer, userId: null });
    await commitRetailUpload(db, p.uploadId, { replace: false, userId: null });
    const m = await db.query(`SELECT model_code, title FROM product_master WHERE asin='B0CSW9C5HG'`);
    expect(m.rows[0].model_code).toBe('ADMIN-MODEL');
    expect(m.rows[0].title).toMatch(/D-1200/);
  });

  it('re-uploading an overlapping range needs explicit replacement, then supersedes the old upload', async () => {
    const first = await previewRetailUpload(db, { fileName: FILE, buffer, userId: null });
    await commitRetailUpload(db, first.uploadId, { replace: false, userId: null });

    const second = await previewRetailUpload(db, { fileName: FILE, buffer, userId: null });
    expect(second.duplicateOfUploadId).toBe(first.uploadId);
    expect(second.overlappingUploads.map(o => o.id)).toEqual([first.uploadId]);

    await expect(commitRetailUpload(db, second.uploadId, { replace: false, userId: null })).rejects.toBeInstanceOf(RetailUploadConflict);
    const c = await commitRetailUpload(db, second.uploadId, { replace: true, userId: null });
    expect(c.superseded).toEqual([first.uploadId]);
    const old = await db.query('SELECT status, superseded_by FROM retail_uploads WHERE id=$1', [first.uploadId]);
    expect(old.rows[0]).toEqual({ status: 'superseded', superseded_by: String(second.uploadId) });
  });

  it('keeps a monthly file alongside a year-to-date file and never adds them together', async () => {
    const ytd = await previewRetailUpload(db, { fileName: 'ytd.csv', buffer: exportCsv('Custom', '2026-01-01', '2026-12-05', 1000000, 1000), userId: null });
    expect(ytd.grain).toBe('custom');
    await commitRetailUpload(db, ytd.uploadId, { replace: false, userId: null });

    const aug = await previewRetailUpload(db, { fileName: 'aug.csv', buffer: exportCsv('Month', '2026-08-01', '2026-08-31', 90000, 90), userId: null });
    expect(aug.grain).toBe('month');
    expect(aug.overlappingUploads).toEqual([]);
    expect(aug.keptAlongside.map(o => o.id)).toEqual([ytd.uploadId]);
    const c = await commitRetailUpload(db, aug.uploadId, { replace: false, userId: null });
    expect(c.superseded).toEqual([]);

    const q3 = await previewRetailUpload(db, { fileName: 'q3.csv', buffer: exportCsv('Quarter', '2026-07-01', '2026-09-30', 270000, 270), userId: null });
    await commitRetailUpload(db, q3.uploadId, { replace: false, userId: null });

    // August alone → the monthly file; Q3 → the quarter file; the year → the YTD file. Never a sum of overlaps.
    expect((await retailCoverage(db, { from: '2026-08-01', to: '2026-08-31' })).revenue).toBe(90000);
    expect((await retailCoverage(db, { from: '2026-07-01', to: '2026-09-30' })).revenue).toBe(270000);
    expect((await retailCoverage(db, { from: '2026-01-01', to: '2026-12-31' })).revenue).toBe(1000000);
  });

  it('a newer report of the same type and month still needs confirmation to replace', async () => {
    const mtd = await previewRetailUpload(db, { fileName: 'dec-mtd.csv', buffer: exportCsv('Month', '2026-12-01', '2026-12-05', 5000, 5), userId: null });
    await commitRetailUpload(db, mtd.uploadId, { replace: false, userId: null });
    const full = await previewRetailUpload(db, { fileName: 'dec.csv', buffer: exportCsv('Month', '2026-12-01', '2026-12-31', 31000, 31), userId: null });
    expect(full.overlappingUploads.map(o => o.id)).toEqual([mtd.uploadId]);
    await expect(commitRetailUpload(db, full.uploadId, { replace: false, userId: null })).rejects.toBeInstanceOf(RetailUploadConflict);
    expect((await commitRetailUpload(db, full.uploadId, { replace: true, userId: null })).superseded).toEqual([mtd.uploadId]);
  });

  it('records a failure for a file that is not a Retail export, and stages nothing', async () => {
    const p = await previewRetailUpload(db, { fileName: 'wrong.csv', buffer: Buffer.from('foo,bar\n1,2\n'), userId: null });
    expect(p.status).toBe('failure');
    const staged = await db.query('SELECT COUNT(*)::int n FROM fact_retail_period WHERE upload_id=$1', [p.uploadId]);
    expect(staged.rows[0].n).toBe(0);
  });

  it('discarding a preview removes its staged rows', async () => {
    const p = await previewRetailUpload(db, { fileName: FILE, buffer, userId: null });
    expect(await discardRetailPreview(db, p.uploadId)).toBe(true);
    const staged = await db.query('SELECT COUNT(*)::int n FROM fact_retail_period WHERE upload_id=$1', [p.uploadId]);
    expect(staged.rows[0].n).toBe(0);
  });
});
