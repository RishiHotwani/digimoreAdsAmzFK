import { parse } from 'csv-parse/sync';

/**
 * Parser for Amazon Retail Analytics "Sales" exports (Programme=[Retail], View By=[ASIN]).
 *
 * File layout:
 *   record 1: metadata cells like `Viewing Range=[01/01/26 - 01/12/26]` (dates are DD/MM/YY, en_IN)
 *   record 2: blank
 *   record 3: header (ASIN, Product Title, Brand, Ordered Revenue, Ordered Units, Shipped Revenue, ...)
 *   records 4+: one row per ASIN
 *
 * Shipped Revenue / Shipped COGS are 0.00 in Digimore's Retail export, so Ordered Revenue is the sales figure.
 */

export type RetailRow = {
  asin: string;
  title: string | null;
  brand: string | null;
  orderedRevenue: number;
  orderedUnits: number;
  shippedRevenue: number | null;
  shippedUnits: number | null;
  customerReturns: number | null;
};

export type RetailIssue = { level: 'error' | 'warning'; row?: number; asin?: string; message: string };

export type RetailParseResult = {
  meta: {
    programme?: string;
    distributorView?: string;
    viewBy?: string;
    currency?: string;
    business?: string;
    range: { from: string; to: string } | null;
    reportUpdated: string | null;
    raw: Record<string, string>;
  };
  rows: RetailRow[];
  issues: RetailIssue[];
  totals: { orderedRevenue: number; orderedUnits: number; shippedUnits: number; customerReturns: number; asins: number };
  /** True when there is at least one error: the upload must not be committed. */
  hasErrors: boolean;
};

const REQUIRED = ['ASIN', 'Ordered Revenue', 'Ordered Units'] as const;
const ASIN_RE = /^[A-Z0-9]{10}$/;

/** "01/12/26" (DD/MM/YY) → "2026-12-01". Returns null when invalid. */
export function parseDdMmYy(s: string): string | null {
  const m = s.trim().match(/^(\d{2})\/(\d{2})\/(\d{2}|\d{4})$/);
  if (!m) return null;
  const [, dd, mm, yy] = m;
  const year = yy.length === 2 ? 2000 + Number(yy) : Number(yy);
  const d = new Date(Date.UTC(year, Number(mm) - 1, Number(dd)));
  if (d.getUTCMonth() !== Number(mm) - 1 || d.getUTCDate() !== Number(dd)) return null;
  return d.toISOString().slice(0, 10);
}

/** "30,097,685.39" → 30097685.39; "" → null; anything non-numeric → NaN. */
/**
 * Parses an Amazon amount cell: "₹ 3,07,487.40", "₹ -1,863.56", "-3", "(1,234.00)", "Rs. 500".
 * Negatives are real: Amazon nets cancellations and returns against orders, so a period can end below zero.
 */
export function parseAmount(s: string | undefined): number | null {
  if (s === undefined) return null;
  let t = s.trim();
  if (t === '') return null;
  let negative = false;
  if (/^\(.*\)$/.test(t)) { negative = true; t = t.slice(1, -1); }
  t = t.replace(/^(?:₹|INR|Rs\.?)\s*/i, '').replace(/[,\s]/g, '');
  if (!/^[-+]?\d+(?:\.\d+)?$/.test(t)) return NaN;
  const n = Number(t);
  return negative ? -n : n;
}

function parseMeta(cells: string[]) {
  const raw: Record<string, string> = {};
  for (const cell of cells) {
    const m = cell.trim().match(/^([^=]+)=\[(.*)\]$/s);
    if (m) raw[m[1].trim()] = m[2].trim();
  }
  let range: { from: string; to: string } | null = null;
  const vr = raw['Viewing Range']?.split('-').map(s => s.trim()); // dates use '/', so '-' only separates from/to
  if (vr?.length === 2) {
    const from = parseDdMmYy(vr[0]);
    const to = parseDdMmYy(vr[1]);
    if (from && to) range = { from, to };
  }
  return {
    programme: raw['Programme'], distributorView: raw['Distributor View'], viewBy: raw['View By'],
    currency: raw['Currency'], business: raw['Businesses'], range,
    reportUpdated: raw['Report Updated'] ? parseDdMmYy(raw['Report Updated']) : null, raw
  };
}

export function parseRetailCsv(text: string): RetailParseResult {
  const records: string[][] = parse(text.replace(/^﻿/, ''), { relax_column_count: true, skip_empty_lines: false });
  return parseRetailRecords(records);
}

/** Parses already-tabular records (from CSV or an XLSX sheet converted to strings). */
export function parseRetailRecords(records: string[][]): RetailParseResult {
  const issues: RetailIssue[] = [];

  const headerIdx = records.findIndex(r => r[0]?.trim() === 'ASIN');
  const meta = parseMeta(headerIdx > 0 ? records.slice(0, headerIdx).flat() : []);
  const empty = { orderedRevenue: 0, orderedUnits: 0, shippedUnits: 0, customerReturns: 0, asins: 0 };
  if (headerIdx < 0) {
    return { meta, rows: [], issues: [{ level: 'error', message: 'Header row starting with "ASIN" not found. Is this a Retail Analytics Sales export by ASIN?' }], totals: empty, hasErrors: true };
  }

  if (!meta.range) issues.push({ level: 'error', message: 'Could not read "Viewing Range" from the metadata row; the date range must be known.' });
  if (meta.currency && meta.currency !== 'INR') issues.push({ level: 'error', message: `Currency is ${meta.currency}; only INR is supported.` });
  if (meta.viewBy && meta.viewBy !== 'ASIN') issues.push({ level: 'error', message: `Export is viewed by ${meta.viewBy}; export by ASIN.` });

  const header = records[headerIdx].map(h => h.trim());
  const col = (name: string) => header.indexOf(name);
  const missing = REQUIRED.filter(h => col(h) < 0);
  if (missing.length) {
    issues.push({ level: 'error', message: `Missing required column(s): ${missing.join(', ')}.` });
    return { meta, rows: [], issues, totals: empty, hasErrors: true };
  }

  const rows: RetailRow[] = [];
  const seen = new Map<string, number>();
  const netNegative: string[] = [];
  for (let i = headerIdx + 1; i < records.length; i++) {
    const r = records[i];
    if (!r || r.every(c => !c?.trim())) continue;
    const line = i + 1;
    const asin = (r[col('ASIN')] ?? '').trim().toUpperCase();
    if (!ASIN_RE.test(asin)) { issues.push({ level: 'error', row: line, message: `Invalid ASIN "${asin}".` }); continue; }
    if (seen.has(asin)) { issues.push({ level: 'error', row: line, asin, message: `Duplicate ASIN (also on line ${seen.get(asin)}).` }); continue; }
    seen.set(asin, line);

    const get = (name: string) => (col(name) >= 0 ? parseAmount(r[col(name)]) : null);
    const orderedRevenue = get('Ordered Revenue');
    const orderedUnits = get('Ordered Units');
    const numeric: Array<[string, number | null]> = [['Ordered Revenue', orderedRevenue], ['Ordered Units', orderedUnits], ['Shipped Revenue', get('Shipped Revenue')], ['Shipped Units', get('Shipped Units')], ['Customer Returns', get('Customer Returns')]];
    const bad = numeric.filter(([, v]) => v !== null && Number.isNaN(v));
    if (bad.length) { issues.push({ level: 'error', row: line, asin, message: `Not a number in ${bad.map(b => b[0]).join(', ')}.` }); continue; }
    if ((orderedUnits ?? 0) < 0 || (orderedRevenue ?? 0) < 0) netNegative.push(asin);

    rows.push({
      asin,
      title: r[col('Product Title')]?.trim() || null,
      brand: r[col('Brand')]?.trim() || null,
      orderedRevenue: orderedRevenue ?? 0,
      orderedUnits: orderedUnits ?? 0,
      shippedRevenue: get('Shipped Revenue'),
      shippedUnits: get('Shipped Units'),
      customerReturns: get('Customer Returns')
    });
  }

  if (!rows.length) issues.push({ level: 'error', message: 'No valid ASIN rows found.' });
  if (rows.length && rows.every(r => !r.shippedRevenue)) {
    issues.push({ level: 'warning', message: 'Shipped Revenue is zero for every ASIN; Ordered Revenue will be used as total sales.' });
  }
  const zeroSales = rows.filter(r => r.orderedUnits === 0).length;
  if (netNegative.length) {
    issues.push({ level: 'warning', message: `${netNegative.length} ASIN(s) have negative net sales (more returns or cancellations than orders in this period). They are imported as negative and reduce the totals.` });
  }
  if (zeroSales) issues.push({ level: 'warning', message: `${zeroSales} ASIN(s) have zero ordered units in this period.` });

  const totals = rows.reduce((t, r) => ({
    orderedRevenue: t.orderedRevenue + r.orderedRevenue,
    orderedUnits: t.orderedUnits + r.orderedUnits,
    shippedUnits: t.shippedUnits + (r.shippedUnits ?? 0),
    customerReturns: t.customerReturns + (r.customerReturns ?? 0),
    asins: t.asins + 1
  }), empty);
  totals.orderedRevenue = Math.round(totals.orderedRevenue * 100) / 100;

  return { meta, rows, issues, totals, hasErrors: issues.some(i => i.level === 'error') };
}
