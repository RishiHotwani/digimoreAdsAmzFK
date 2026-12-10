import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAmount, parseDdMmYy, parseRetailCsv } from '../src/modules/retail/retail-parser';

const SAMPLE = join(__dirname, '..', 'docs', 'Sales_ASIN_Manufacturing_Retail_India_Custom_1-1-2026_1-12-2026.csv');

describe('parseDdMmYy', () => {
  it('reads en_IN DD/MM/YY dates', () => {
    expect(parseDdMmYy('01/12/26')).toBe('2026-12-01');
    expect(parseDdMmYy('31/01/26')).toBe('2026-01-31');
  });
  it('rejects impossible dates', () => {
    expect(parseDdMmYy('31/02/26')).toBeNull();
    expect(parseDdMmYy('2026-01-01')).toBeNull();
  });
});

describe('parseAmount', () => {
  it('strips thousands separators and treats blank as null', () => {
    expect(parseAmount('30,097,685.39')).toBe(30097685.39);
    expect(parseAmount('')).toBeNull();
    expect(Number.isNaN(parseAmount('abc'))).toBe(true);
  });

  it('reads rupee prefixes, Indian grouping and negatives', () => {
    expect(parseAmount('₹ 3,07,487.40')).toBe(307487.4);
    expect(parseAmount('₹ 0.00')).toBe(0);
    expect(parseAmount('₹ -1,863.56')).toBe(-1863.56);
    expect(parseAmount('-3')).toBe(-3);
    expect(parseAmount('(1,234.00)')).toBe(-1234);
    expect(parseAmount('Rs. 500')).toBe(500);
    expect(Number.isNaN(parseAmount('₹ 12abc'))).toBe(true);
  });
});

describe('parseRetailCsv with rupee amounts and net-negative rows', () => {
  const csv = [
    'Programme=[Retail],View By=[ASIN],Locale=[en_IN],Currency=[INR],Viewing Range=[02/12/26 - 05/12/26]',
    'ASIN,Product Title,Brand,Ordered Revenue,Ordered Units,Shipped Revenue,Shipped COGS,Shipped Units,Customer Returns,',
    'B0DPT2ZP69,"Amplifier (D-1200 WL)",DIGIMORE,"₹ 3,07,487.40",165,₹ 0.00,₹ 0.00,170,23,',
    'B0CTTLXPVJ,"Wireless Mic (D-341)",DIGIMORE,"₹ -1,863.56",-1,,,,,'
  ].join('\n');
  const r = parseRetailCsv(csv);

  it('imports every row, keeps negatives and warns about them', () => {
    expect(r.hasErrors).toBe(false);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[1]).toMatchObject({ asin: 'B0CTTLXPVJ', orderedRevenue: -1863.56, orderedUnits: -1 });
    expect(r.totals.orderedRevenue).toBe(305623.84);
    expect(r.totals.orderedUnits).toBe(164);
    expect(r.issues.some(i => i.level === 'warning' && /negative net sales/.test(i.message))).toBe(true);
  });
});

describe('parseRetailCsv on the real Digimore export', () => {
  const result = parseRetailCsv(readFileSync(SAMPLE, 'utf8'));

  it('reads metadata including the DD/MM/YY viewing range', () => {
    expect(result.meta.programme).toBe('Retail');
    expect(result.meta.currency).toBe('INR');
    expect(result.meta.viewBy).toBe('ASIN');
    expect(result.meta.range).toEqual({ from: '2026-01-01', to: '2026-12-01' });
    expect(result.meta.reportUpdated).toBe('2026-12-02');
  });

  it('parses every ASIN row and matches independently computed totals', () => {
    // Totals cross-checked with Python's csv module.
    expect(result.rows).toHaveLength(168);
    expect(result.totals.orderedRevenue).toBeCloseTo(253056728.84, 2);
    expect(result.totals.orderedUnits).toBe(139193);
    expect(result.totals.customerReturns).toBe(27267);
    expect(result.hasErrors).toBe(false);
  });

  it('warns that Shipped Revenue is zero and flags zero-sales ASINs', () => {
    const msgs = result.issues.map(i => i.message).join('\n');
    expect(msgs).toMatch(/Shipped Revenue is zero/);
    expect(msgs).toMatch(/zero ordered units/);
  });

  it('keeps blank returns as null rather than zero', () => {
    const row = result.rows.find(r => r.asin === 'B0GVPMGPSL');
    expect(row?.orderedUnits).toBe(5);
    expect(row?.customerReturns).toBeNull();
  });
});

describe('parseRetailCsv validation', () => {
  const head = '"Programme=[Retail]","View By=[ASIN]","Currency=[INR]","Viewing Range=[05/12/26 - 05/12/26]"\n\nASIN,Product Title,Brand,Ordered Revenue,Ordered Units,Shipped Revenue,Shipped COGS,Shipped Units,Customer Returns,\n';

  it('rejects duplicates and bad numbers without dropping valid rows', () => {
    const r = parseRetailCsv(head + 'B0CSW9C5HG,A,DIGIMORE,"1,000.00",2,0,0,2,0,\nB0CSW9C5HG,A,DIGIMORE,10,1,0,0,1,0,\nB0DPT2ZP69,B,DIGIMORE,abc,1,0,0,1,0,\n');
    expect(r.rows).toHaveLength(1);
    expect(r.hasErrors).toBe(true);
    expect(r.issues.some(i => /Duplicate ASIN/.test(i.message))).toBe(true);
    expect(r.issues.some(i => /Not a number in Ordered Revenue/.test(i.message))).toBe(true);
    expect(r.meta.range).toEqual({ from: '2026-12-05', to: '2026-12-05' });
  });

  it('fails clearly when the file is not a Retail ASIN export', () => {
    const r = parseRetailCsv('foo,bar\n1,2\n');
    expect(r.hasErrors).toBe(true);
    expect(r.issues[0].message).toMatch(/Header row/);
  });

  it('rejects non-INR currency', () => {
    const r = parseRetailCsv(head.replace('INR', 'USD') + 'B0CSW9C5HG,A,DIGIMORE,10,1,0,0,1,0,\n');
    expect(r.hasErrors).toBe(true);
  });
});
