import { describe, expect, it } from 'vitest';
import { normaliseModelCode, parseCostRecords } from '../src/modules/cogs/cogs.service';
import { weightedModelCogs } from '../src/modules/pnl/pnl.service';
import { hashPassword, verifyPassword } from '../src/modules/auth/password';
import { parseCookies } from '../src/modules/auth/session';

describe('parseCostRecords (Cost Master layout)', () => {
  const header = ['ASIN', 'Model', 'Selling Price', 'Cost', 'Legacy Net Payout (Unused)'];
  it('reads ASIN, model and cost; ignores price and payout columns', () => {
    const r = parseCostRecords([header, ['b0c8b5v1cs', 'D-100', '299', '210', '0'], ['B0DJFKX9BR', 'd‑1000', '1999', '₹ 750', '0']]);
    expect(r.mode).toBe('asin');
    expect(r.issues).toEqual([]);
    expect(r.rows.map(x => [x.key, x.model, x.cost])).toEqual([['B0C8B5V1CS', 'D-100', 210], ['B0DJFKX9BR', 'D-1000', 750]]);
    expect(JSON.stringify(r.rows)).not.toMatch(/299|1999/); // selling price is not carried
  });
  it('duplicates: same cost kept once with a warning; conflicting cost rejected, never guessed', () => {
    const r = parseCostRecords([header,
      ['B0D7SLR74D', 'D-1500', '5999', '1800'], ['B0D7SLR74D', 'D-1500 2', '5999', '1800'],
      ['B0G3B3834L', 'D-455', '1499', '520'], ['B0G3B3834L', 'D-455 Lite', '1499', '450']]);
    expect(r.rows.map(x => x.key)).toEqual(['B0D7SLR74D']);
    expect(r.issues.find(i => i.level === 'error')?.asin).toBe('B0G3B3834L');
    expect(r.issues.some(i => i.level === 'warning' && /B0D7SLR74D/.test(i.message))).toBe(true);
  });
  it('rejects bad ASINs and costs; flags zero cost; model layout still works', () => {
    const r = parseCostRecords([header, ['XYZ', 'D-1', '1', '5'], ['B0AAAAAAA1', 'D-2', '1', 'abc'], ['B0AAAAAAA2', 'D-3', '1', '0']]);
    expect(r.issues.filter(i => i.level === 'error')).toHaveLength(2);
    expect(r.issues.some(i => i.level === 'warning' && /cost is 0/.test(i.message))).toBe(true);
    const m = parseCostRecords([['model_code', 'cogs_per_unit'], ['d-460 lite', '450']]);
    expect(m).toMatchObject({ mode: 'model', rows: [{ key: 'D-460 LITE', cost: 450 }] });
    expect(parseCostRecords([['sku', 'price'], ['x', '1']]).issues[0].level).toBe('error');
  });
  it('normaliseModelCode handles unicode hyphens and spacing', () => {
    expect(normaliseModelCode(' d‑670  pro ')).toBe('D-670 PRO');
  });
});

describe('weightedModelCogs', () => {
  it('weights by units and refuses when a selling ASIN has no cost', () => {
    expect(weightedModelCogs(new Map([['A', 30], ['B', 10]]), new Map([['A', 800], ['B', 1050]])).cogs).toBeCloseTo(862.5);
    expect(weightedModelCogs(new Map([['A', 30], ['B', 10]]), new Map([['A', 800]]))).toEqual({ cogs: null, missingAsins: ['B'] });
    expect(weightedModelCogs(new Map([['A', 30], ['B', 0]]), new Map([['A', 800]])).cogs).toBe(800); // unsold ASIN doesn't matter
  });
});

describe('password + cookies', () => {
  it('scrypt round-trip, rejects wrong password and short passwords', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
    await expect(hashPassword('short')).rejects.toThrow();
  });
  it('parseCookies', () => {
    expect(parseCookies('a=1; dm_session=abc%3D; bad')).toEqual({ a: '1', dm_session: 'abc=' });
  });
});

import { acosCeiling, toGuidance } from '../src/modules/pnl/guidance';
describe('ads-manager guidance (option 3)', () => {
  it('rounds the break-even ACOS down to 5 points', () => {
    expect(acosCeiling(0.324)).toBeCloseTo(0.30);
    expect(acosCeiling(0.35)).toBeCloseTo(0.35);
    expect(acosCeiling(0.049)).toBe(0);
    expect(acosCeiling(-0.1)).toBe(0);
    expect(acosCeiling(null)).toBeNull();
  });
  it('exposes only allow-listed fields', () => {
    const g = toGuidance({
      modelCode: 'D-1', asins: ['A'], asinsMissingCost: [], hasCogs: true, periodPnlAvailable: true,
      ad: { spend: 100, sales: 400, orders: 2, clicks: 50, units: 2, acos: 0.25, cpc: 2, cvr: 0.04 },
      retail: { revenue: 1000, units: 10, returns: 1, returnRate: 0.1, basis: 'period' },
      pnl: { aspGross: 100, aspExGst: 84.7, commissionRate: 0.3, commissionPerUnit: 30, preAdContributionPerUnit: 20, returnCostPerUnit: 0, adSpendPerUnit: 10, pnlPerUnit: 10, totalPnl: 100, pnlMargin: 0.1, acos: 0.25, breakEvenAcos: 0.337, breakEvenAcosReturnAdjusted: 0.337, acosHeadroom: 0.087, breakEvenCpc: 0.8, unitsPerOrder: 1, status: 'MAINTAIN' }
    });
    expect(g).toMatchObject({ status: 'MAINTAIN', acosCeiling: expect.closeTo(0.30), guidance: 'Keep ACOS under 30%.' });
    expect(JSON.stringify(g)).not.toMatch(/pnl|breakEven|asp|commission|preAd|revenue|0\.337/i);
  });
});
