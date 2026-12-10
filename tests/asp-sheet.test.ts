import { describe, expect, it } from 'vitest';
import { sheetRevenue } from '../src/modules/pnl/pnl-report.service';

describe('sheetRevenue', () => {
  it('uses the sheet ASP per ASIN, falling back to calculated ASP for ASINs not in the sheet', () => {
    const units = new Map([['A', 10], ['B', 5]]), rev = new Map([['A', 9000], ['B', 4000]]);
    expect(sheetRevenue(units, rev, new Map([['A', 1000], ['B', 700]]))).toEqual({ pnlRevenue: 13500, source: 'sheet' });
    expect(sheetRevenue(units, rev, new Map([['A', 1000]]))).toEqual({ pnlRevenue: 14000, source: 'mixed' });
    expect(sheetRevenue(units, rev, new Map())).toEqual({ pnlRevenue: 13000, source: 'calculated' });
  });
});
