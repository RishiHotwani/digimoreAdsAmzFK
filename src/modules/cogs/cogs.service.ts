import { parse } from 'csv-parse/sync';
import type { Db } from '../../db/tx';
import { withTx } from '../../db/tx';
import { parseAmount } from '../retail/retail-parser';
import { xlsxToRecords } from '../retail/xlsx';

/**
 * Cost Master upload (Director only). Costs are stored per ASIN in private.cogs_asin.
 *
 * Accepted layouts (header names are matched loosely; other columns such as "Selling Price" or
 * "Legacy Net Payout" are ignored and never stored):
 *  - ASIN layout (company Cost Master): ASIN, Model, Cost [, Effective From]
 *  - Model layout: model_code, cogs_per_unit [, effective_from] → applied to every ASIN of that model
 *
 * Versioning: without an effective date, an ASIN's first-ever cost is its baseline for all history; later uploads
 * take effect from the upload day, so past P&L is not rewritten silently.
 *
 * SECURITY: nothing in this module may be reachable from an ads_manager route. Audit entries record counts, never values.
 */

export const BASELINE_DATE = '2000-01-01';
export type CostIssue = { level: 'error' | 'warning'; row?: number; asin?: string; message: string };
type Parsed = { mode: 'asin' | 'model'; rows: Array<{ row: number; key: string; model: string | null; cost: number; from: string | null; category: string | null }>; issues: CostIssue[] };

const norm = (s: string) => s.trim().toLowerCase().replace(/[\s\-()]+/g, '_').replace(/_+$/, '');
export const normaliseModelCode = (s: string) => s.normalize('NFKC').replace(/[‐-―−]/g, '-').replace(/\s+/g, ' ').trim().toUpperCase();
const COST_HEADERS = ['cost', 'cogs', 'cogs_per_unit', 'unit_cost', 'base_cost', 'purchase_cost'];

export function parseCostRecords(records: string[][]): Parsed {
  const issues: CostIssue[] = [];
  const hi = records.findIndex(r => r.some(c => COST_HEADERS.includes(norm(String(c ?? '')))));
  if (hi < 0) return { mode: 'asin', rows: [], issues: [{ level: 'error', message: 'No cost column found (expected a header such as "Cost" or "cogs_per_unit").' }] };
  const header = records[hi].map(c => norm(String(c ?? '')));
  const iAsin = header.indexOf('asin');
  const iModel = header.findIndex(h => ['model', 'model_code'].includes(h));
  const iCost = header.findIndex(h => COST_HEADERS.includes(h));
  const iFrom = header.findIndex(h => ['effective_from', 'effective_date', 'from'].includes(h));
  const iCat = header.findIndex(h => ['category', 'product_category'].includes(h));
  const mode = iAsin >= 0 ? 'asin' : 'model';
  if (mode === 'model' && iModel < 0) return { mode, rows: [], issues: [{ level: 'error', message: 'Need an ASIN column or a model_code column.' }] };

  const rows: Parsed['rows'] = [];
  records.slice(hi + 1).forEach((rec, i) => {
    const line = hi + i + 2;
    const cells = rec.map(c => String(c ?? '').trim());
    if (!cells.some(Boolean)) return;
    const key = mode === 'asin' ? cells[iAsin].toUpperCase() : normaliseModelCode(cells[iModel] ?? '');
    const model = iModel >= 0 && cells[iModel] ? normaliseModelCode(cells[iModel]) : null;
    const cost = parseAmount(cells[iCost]?.replace(/^(₹|rs\.?|inr)\s*/i, ''));
    const from = iFrom >= 0 && cells[iFrom] ? cells[iFrom] : null;
    const category = iCat >= 0 && cells[iCat] ? cells[iCat].replace(/\s+/g, ' ').slice(0, 60) : null;
    if (mode === 'asin' && !/^[A-Z0-9]{10}$/.test(key)) { issues.push({ level: 'error', row: line, message: `"${cells[iAsin]}" is not a valid ASIN` }); return; }
    if (mode === 'model' && !key) { issues.push({ level: 'error', row: line, message: 'Missing model_code' }); return; }
    if (cost === null || !Number.isFinite(cost) || cost < 0 || cost > 1_000_000) { issues.push({ level: 'error', row: line, asin: mode === 'asin' ? key : undefined, message: `${key}: cost must be a number between 0 and 10,00,000` }); return; }
    if (from && (!/^\d{4}-\d{2}-\d{2}$/.test(from) || Number.isNaN(Date.parse(`${from}T00:00:00Z`)))) { issues.push({ level: 'error', row: line, message: `${key}: effective date must be YYYY-MM-DD` }); return; }
    if (cost === 0) issues.push({ level: 'warning', row: line, asin: mode === 'asin' ? key : undefined, message: `${key}: cost is 0 — P&L will be overstated` });
    rows.push({ row: line, key, model, cost: Math.round(cost * 100) / 100, from, category });
  });

  // Duplicates: identical cost → keep the first (warn if the model name differs); conflicting cost → reject the key entirely.
  const byKey = new Map<string, Parsed['rows']>();
  for (const r of rows) byKey.set(`${r.key}|${r.from ?? ''}`, [...(byKey.get(`${r.key}|${r.from ?? ''}`) ?? []), r]);
  const kept: Parsed['rows'] = [];
  for (const group of byKey.values()) {
    const first = group[0];
    if (group.length === 1) { kept.push(first); continue; }
    const costs = new Set(group.map(g => g.cost));
    if (costs.size > 1) {
      issues.push({ level: 'error', asin: mode === 'asin' ? first.key : undefined, row: first.row,
        message: `${first.key} appears ${group.length} times with different costs (${group.map(g => `${g.model ?? ''} ₹${g.cost}`.trim()).join(' vs ')}) — not imported; keep one row` });
      continue;
    }
    const names = new Set(group.map(g => g.model).filter(Boolean));
    if (names.size > 1) issues.push({ level: 'warning', row: first.row, message: `${first.key} listed twice with the same cost under different model names (${[...names].join(' / ')}); using "${first.model}"` });
    kept.push(first);
  }
  return { mode, rows: kept, issues };
}

export async function readCostFile(fileName: string, buffer: Buffer): Promise<string[][]> {
  if (/\.xlsx$/i.test(fileName)) return xlsxToRecords(buffer);
  return parse(buffer.toString('utf8').replace(/^﻿/, ''), { relax_column_count: true, skip_empty_lines: true, trim: true });
}

export async function applyCostUpload(db: Db, input: { fileName: string; buffer: Buffer; userId: number | null; today: string; dryRun: boolean; spendSince: string }) {
  let records: string[][];
  try { records = await readCostFile(input.fileName, input.buffer); }
  catch (e) { return { committed: false, fileError: `Could not read the file: ${(e as Error).message}` }; }
  const parsed = parseCostRecords(records);
  const fileErrors = parsed.issues.filter(i => i.level === 'error' && i.row === undefined && i.asin === undefined);
  if (fileErrors.length || !parsed.rows.length) return { committed: false, fileError: fileErrors[0]?.message ?? 'No cost rows found', issues: parsed.issues };

  const pm = new Map((await db.query(`SELECT asin, model_code, model_source FROM product_master`)).rows.map(r => [r.asin as string, r]));
  // Expand model-layout rows to ASINs.
  const perAsin = new Map<string, { cost: number; model: string | null; from: string | null; category: string | null }>();
  if (parsed.mode === 'asin') {
    for (const r of parsed.rows) perAsin.set(r.key, { cost: r.cost, model: r.model, from: r.from, category: r.category });
  } else {
    for (const r of parsed.rows) {
      const asins = [...pm.values()].filter(p => p.model_code && normaliseModelCode(p.model_code) === r.key).map(p => p.asin as string);
      if (!asins.length) parsed.issues.push({ level: 'warning', row: r.row, message: `${r.key}: no ASIN in the product master has this model — skipped` });
      for (const a of asins) perAsin.set(a, { cost: r.cost, model: null, from: r.from, category: r.category });
    }
  }

  const existing = new Set((await db.query(`SELECT DISTINCT asin FROM private.cogs_asin`)).rows.map(r => r.asin as string));
  const effective = (asin: string, from: string | null) => from ?? (existing.has(asin) ? input.today : BASELINE_DATE);
  const renames = parsed.mode === 'asin'
    ? [...perAsin].filter(([a, v]) => v.model && pm.has(a) && pm.get(a)!.model_code !== v.model).map(([a, v]) => ({ asin: a, from: pm.get(a)!.model_code as string | null, to: v.model! }))
    : [];
  const newAsins = parsed.mode === 'asin' ? [...perAsin].filter(([a]) => !pm.has(a)).map(([a, v]) => ({ asin: a, model: v.model })) : [];

  // Advertised ASINs (recent spend) still lacking a cost after this upload — they will show "no cost data".
  const spent = (await db.query(
    `SELECT asin, SUM(cost)::float8 spend FROM fact_adv_product_daily WHERE date >= $1 AND asin IS NOT NULL GROUP BY 1 HAVING SUM(cost) > 0`, [input.spendSince])).rows;
  const missingWithSpend = spent.filter(s => !perAsin.has(s.asin) && !existing.has(s.asin)).map(s => ({ asin: s.asin as string, spend: Math.round(s.spend) })).sort((a, b) => b.spend - a.spend);

  const summary = {
    mode: parsed.mode,
    asinsWithCost: perAsin.size,
    asinsWithCategory: [...perAsin.values()].filter(v => v.category).length,
    rejected: parsed.issues.filter(i => i.level === 'error'),
    warnings: parsed.issues.filter(i => i.level === 'warning'),
    modelRenames: renames.length, modelRenameSample: renames.slice(0, 15),
    newAsinsAddedToProductMaster: newAsins.length,
    advertisedAsinsWithoutCost: missingWithSpend,
    effectiveFrom: [...new Set([...perAsin].map(([a, v]) => effective(a, v.from)))]
  };
  if (input.dryRun) return { ...summary, committed: false };

  await withTx(db, async tx => {
    const entries = [...perAsin];
    await tx.query(
      `INSERT INTO private.cogs_asin (asin, cogs_per_unit, effective_from, uploaded_by)
       SELECT a, c, f::date, $4 FROM unnest($1::text[], $2::numeric[], $3::text[]) AS x(a, c, f)
       ON CONFLICT (asin, effective_from) DO UPDATE SET cogs_per_unit=EXCLUDED.cogs_per_unit, uploaded_by=EXCLUDED.uploaded_by, created_at=NOW()`,
      [entries.map(e => e[0]), entries.map(e => e[1].cost), entries.map(([a, v]) => effective(a, v.from)), input.userId]);
    if (parsed.mode === 'asin') {
      // The Cost Master is the company's own model list: it becomes the admin model mapping.
      const withModel = entries.filter(([, v]) => v.model);
      await tx.query(
        `INSERT INTO product_master (asin, model_code, model_source) SELECT a, m, 'admin' FROM unnest($1::text[], $2::text[]) AS x(a, m)
         ON CONFLICT (asin) DO UPDATE SET model_code=EXCLUDED.model_code, model_source='admin', updated_at=NOW()`,
        [withModel.map(e => e[0]), withModel.map(e => e[1].model)]);
    }
    // Optional Category column: the company's own category names drive the P&L category view.
    const withCat = entries.filter(([a, v]) => v.category && (parsed.mode === 'model' || pm.has(a) || v.model));
    if (withCat.length) {
      await tx.query(
        `INSERT INTO product_master (asin, category) SELECT a, c FROM unnest($1::text[], $2::text[]) AS x(a, c)
         ON CONFLICT (asin) DO UPDATE SET category=EXCLUDED.category, updated_at=NOW()`,
        [withCat.map(e => e[0]), withCat.map(e => e[1].category)]);
    }
    await tx.query(`INSERT INTO audit_log (user_id, action, target, details) VALUES ($1,'cogs.upload','private.cogs_asin',$2::jsonb)`,
      [input.userId, JSON.stringify({ file: input.fileName, asins: entries.length, rejected: summary.rejected.length, modelRenames: renames.length, newAsins: newAsins.length })]);
  });
  return { ...summary, committed: true };
}

/** Cost per ASIN in force on `asOf`. Director-only. */
export async function cogsByAsin(db: Db, asOf: string): Promise<Map<string, number>> {
  const r = await db.query(
    `SELECT DISTINCT ON (asin) asin, cogs_per_unit::float8 AS c FROM private.cogs_asin WHERE effective_from <= $1 ORDER BY asin, effective_from DESC`, [asOf]);
  return new Map(r.rows.map(x => [x.asin as string, x.c as number]));
}

/** Director-only listing (for the admin screen). */
export async function listCurrentCogs(db: Db, asOf: string) {
  const r = await db.query(
    `SELECT DISTINCT ON (c.asin) c.asin, pm.model_code, c.cogs_per_unit::float8 AS cogs_per_unit, c.effective_from::text
       FROM private.cogs_asin c LEFT JOIN product_master pm ON pm.asin=c.asin WHERE c.effective_from <= $1 ORDER BY c.asin, c.effective_from DESC`, [asOf]);
  return r.rows;
}
