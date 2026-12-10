/**
 * Loads the ASP sheet into asp_asin (replaces all rows).
 *   npm run import:asp -- "C:\path\AVPRevisedSheet.xlsx"
 * Needs an "ASIN" column and an "Amazon Selling Price (New)" (or "ASP") column on the first sheet.
 */
import { readFileSync } from 'node:fs';
import { getPool } from '../src/db/database';
import { xlsxToRecords } from '../src/modules/retail/xlsx';
import { withTx } from '../src/db/tx';

(async () => {
  const file = process.argv[2];
  if (!file) throw new Error('usage: npm run import:asp -- <file.xlsx>');
  const recs = await xlsxToRecords(readFileSync(file));
  const hi = recs.findIndex(r => r.some(c => /selling price|^asp$/i.test(c.trim())) && r.some(c => c.trim().toLowerCase() === 'asin'));
  if (hi < 0) throw new Error('Header row with ASIN and "Amazon Selling Price" not found');
  const h = recs[hi].map(c => c.trim().toLowerCase());
  const iAsin = h.indexOf('asin'), iAsp = h.findIndex(c => /selling price|^asp$/.test(c)), iSku = h.indexOf('sku');
  const rows = new Map<string, { asp: number; sku: string | null }>();
  for (const r of recs.slice(hi + 1)) {
    const asin = (r?.[iAsin] ?? '').trim().toUpperCase(), asp = Number(String(r?.[iAsp] ?? '').replace(/,/g, ''));
    if (!/^[A-Z0-9]{10}$/.test(asin) || !Number.isFinite(asp) || asp <= 0) { if (asin) console.warn('skipped', asin, r?.[iAsp]); continue; }
    rows.set(asin, { asp, sku: r[iSku]?.trim() || null });
  }
  const db = getPool();
  await withTx(db, async tx => {
    await tx.query('DELETE FROM asp_asin');
    for (const [asin, v] of rows) await tx.query('INSERT INTO asp_asin (asin, asp, sku) VALUES ($1,$2,$3)', [asin, v.asp, v.sku]);
  });
  console.log(`Imported ASP for ${rows.size} ASINs`);
  await db.end();
})().catch(e => { console.error(e.message); process.exit(1); });
