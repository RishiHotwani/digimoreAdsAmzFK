import { describe, expect, it } from 'vitest';
import { adKpis, businessKpis, pctChange, safeDiv } from '../src/modules/metrics/kpi';
import { clicksForZeroOrderConfidence, isZeroSaleWaste, robustZ, sameWeekdayBaseline } from '../src/modules/metrics/stats';
import { DEFAULT_PNL_SETTINGS, commissionRate, computePnl, profitabilityStatus, toSafePnl } from '../src/modules/pnl/cost-engine';

describe('KPIs return N.A. (null) instead of 0 or infinity', () => {
  it('handles zero denominators', () => {
    const k = adKpis({ impressions: 0, clicks: 0, spend: 0, orders: 0, sales: 0 });
    expect([k.ctr, k.cpc, k.cvr, k.acos, k.roas, k.costPerOrder]).toEqual([null, null, null, null, null, null]);
  });
  it('computes the brief formulas', () => {
    const k = adKpis({ impressions: 10000, clicks: 200, spend: 4000, orders: 10, sales: 20000 });
    expect(k.ctr).toBeCloseTo(0.02);
    expect(k.cpc).toBe(20);
    expect(k.cvr).toBeCloseTo(0.05);
    expect(k.acos).toBeCloseTo(0.2);
    expect(k.roas).toBe(5);
    expect(k.costPerOrder).toBe(400);
  });
  it('spend with no sales gives N.A. ACOS, not infinity', () => {
    expect(adKpis({ impressions: 1, clicks: 1, spend: 100, orders: 0, sales: 0 }).acos).toBeNull();
  });
  it('TACoS is N.A. when retail data does not cover the period', () => {
    expect(businessKpis({ spend: 100, sales: 500 }, { totalSales: null }).tacos).toBeNull();
    const b = businessKpis({ spend: 100, sales: 500 }, { totalSales: 2000, units: 100, returns: 20 });
    expect(b.tacos).toBe(0.05);
    expect(b.adSalesShare).toBe(0.25);
    expect(b.organicSales).toBe(1500);
    expect(b.returnRate).toBe(0.2);
  });
  it('organic sales never goes negative', () => {
    expect(businessKpis({ spend: 1, sales: 3000 }, { totalSales: 2000 }).organicSales).toBe(0);
  });
  it('pctChange and safeDiv guard bad input', () => {
    expect(pctChange(120, 100)).toBeCloseTo(0.2);
    expect(pctChange(5, 0)).toBeNull();
    expect(safeDiv(1, Number.NaN)).toBeNull();
  });
});

describe('commission slabs (brief §4.3) at the boundaries', () => {
  it.each([
    [499.99, 0.30], [500, 0.25], [1499.99, 0.25], [1500, 0.23], [5499.99, 0.23], [5500, 0.20],
    [9999.99, 0.20], [10000, 0.18], [20000, 0.15], [30000, 0.12], [39999.99, 0.12], [40000, 0.10], [90000, 0.10]
  ])('ASP ₹%s → %s', (asp, rate) => expect(commissionRate(asp)).toBe(rate));
});

describe('computePnl (brief §4.3–4.4)', () => {
  // ASP ₹1,180 → ex-GST ₹1,000; commission 25% of the GST-inclusive ₹1,180 = ₹295; COGS ₹300; logistics ₹100 → pre-ad ₹305/unit.
  const base = { revenue: 118000, units: 100, adSpend: 10000, adSales: 59000, adOrders: 50, adClicks: 1000, adUnits: 50, cogsPerUnit: 300 };

  it('follows the brief formulas', () => {
    const r = computePnl(base);
    expect(r.aspGross).toBe(1180);
    expect(r.aspExGst).toBeCloseTo(1000);
    expect(r.commissionRate).toBe(0.25);
    expect(r.preAdContributionPerUnit).toBeCloseTo(305);
    expect(r.adSpendPerUnit).toBe(100);
    expect(r.pnlPerUnit).toBeCloseTo(205);
    expect(r.totalPnl).toBeCloseTo(20500);
    expect(r.pnlMargin).toBeCloseTo(20500 / 118000);
    expect(r.breakEvenAcos).toBeCloseTo(305 / 1180);
    expect(r.acos).toBeCloseTo(10000 / 59000);
    expect(r.acosHeadroom).toBeCloseTo(305 / 1180 - 10000 / 59000);
    expect(r.breakEvenCpc).toBeCloseTo(0.05 * 305); // CVR × pre-ad contribution per order
    expect(r.status).toBe('MAINTAIN'); // headroom 25.8% − 16.9% = 8.9 pts: below the 10-pt SCALE threshold
  });

  it('return adjustment lowers break-even ACOS (feature N1)', () => {
    const settings = { ...DEFAULT_PNL_SETTINGS, returnLossFactor: 0.3, returnLogisticsPerUnit: 80 };
    const r = computePnl({ ...base, returnRate: 0.45 }, settings);
    // return cost = 0.45 × (1000 × 0.3 + 80) = ₹171/unit
    expect(r.returnCostPerUnit).toBeCloseTo(171);
    expect(r.breakEvenAcos).toBeCloseTo(305 / 1180); // gross unchanged
    expect(r.breakEvenAcosReturnAdjusted).toBeCloseTo(134 / 1180);
    expect(r.pnlPerUnit).toBeCloseTo(305 - 171 - 100);
    expect(r.acosHeadroom!).toBeLessThan(computePnl(base).acosHeadroom!);
  });

  it('uses units per order from ads data in break-even CPC', () => {
    expect(computePnl({ ...base, adUnits: 100 }).breakEvenCpc).toBeCloseTo(0.05 * 305 * 2);
  });

  it('reports NO_COST_DATA instead of a fake P&L when COGS is missing', () => {
    const r = computePnl({ ...base, cogsPerUnit: null });
    expect(r.status).toBe('NO_COST_DATA');
    expect(r.totalPnl).toBeNull();
  });

  it('PAUSE when a unit loses money before advertising', () => {
    expect(computePnl({ ...base, cogsPerUnit: 700 }).status).toBe('PAUSE');
  });

  it('toSafePnl removes every field that could reveal COGS', () => {
    const safe = toSafePnl(computePnl(base)) as Record<string, unknown>;
    for (const k of ['cogsPerUnit', 'preAdContributionPerUnit', 'commissionPerUnit', 'returnCostPerUnit']) expect(safe).not.toHaveProperty(k);
    expect(safe).toHaveProperty('totalPnl');
    expect(safe).toHaveProperty('breakEvenAcos');
  });
});

describe('profitabilityStatus minimum-data gate', () => {
  const t = { minClicks: 30, minSpend: 500, scaleHeadroom: 0.1, maintainHeadroom: 0.03, optimiseHeadroom: -0.03, reduceHeadroom: -0.15 };
  it('does not judge low-volume campaigns', () => {
    expect(profitabilityStatus({ preAdNet: 100, acosHeadroom: -0.5, clicks: 5, spend: 100, adOrders: 0 }, t)).toBe('INSUFFICIENT_DATA');
  });
  it.each([[0.2, 'SCALE'], [0.05, 'MAINTAIN'], [0, 'OPTIMISE'], [-0.1, 'REDUCE'], [-0.3, 'PAUSE']] as const)('headroom %s → %s', (h, s) => {
    expect(profitabilityStatus({ preAdNet: 100, acosHeadroom: h, clicks: 100, spend: 1000, adOrders: 5 }, t)).toBe(s);
  });
});

describe('statistical gates', () => {
  it('clicks needed for 95% confidence of zero-order waste', () => {
    expect(clicksForZeroOrderConfidence(0.05)).toBe(59);
    expect(clicksForZeroOrderConfidence(0.1)).toBe(29);
  });
  it('zero-sale waste fires on confidence or on the ₹ cap, never with orders', () => {
    const opts = { targetCvr: 0.05, maxSpendWithoutOrder: 1500 };
    expect(isZeroSaleWaste({ clicks: 31, orders: 0, spend: 400 }, opts)).toBe(false);
    expect(isZeroSaleWaste({ clicks: 60, orders: 0, spend: 900 }, opts)).toBe(true);
    expect(isZeroSaleWaste({ clicks: 20, orders: 0, spend: 1600 }, opts)).toBe(true);
    expect(isZeroSaleWaste({ clicks: 500, orders: 1, spend: 9000 }, opts)).toBe(false);
  });
  it('robust z ignores a single outlier in the baseline', () => {
    const baseline = [10, 11, 9, 10, 12, 10, 95, 11];
    expect(robustZ(baseline, 11)!).toBeLessThan(1);
    expect(robustZ(baseline, 20)!).toBeGreaterThan(3);
    expect(robustZ([1, 2], 3)).toBeNull();
  });
  it('same-weekday baseline picks matching weekdays before the target', () => {
    const series = ['2026-11-02', '2026-11-03', '2026-11-09', '2026-11-16', '2026-11-23'].map(date => ({ date, value: 1 }));
    expect(sameWeekdayBaseline(series, '2026-11-30')).toHaveLength(4); // the Mondays
  });
});

describe('matches the internal FY2026 dashboard formula', () => {
  // Internal sheet: P&L/unit = ASP ex-GST − commission − COGS − ad spend/unit − ₹100 logistics/unit (no return cost).
  it('default settings reproduce the sheet exactly', () => {
    const input = { revenue: 2_360_000, units: 1000, adSpend: 300_000, adSales: 1_200_000, adOrders: 500, adClicks: 20_000, cogsPerUnit: 900, returnRate: 0.45 };
    const r = computePnl(input);
    const aspExGst = 2360 / 1.18;                       // 2000
    const commission = 2360 * commissionRate(2360);     // 23% slab, on the GST-inclusive price
    const expected = aspExGst - commission - 900 - 300 - 100;
    expect(r.pnlPerUnit).toBeCloseTo(expected, 6);
    expect(r.totalPnl).toBeCloseTo(expected * 1000, 4);
    expect(r.returnCostPerUnit).toBe(0); // a high return rate does not change P&L unless return costs are configured
    expect(r.breakEvenAcosReturnAdjusted).toBeCloseTo(r.breakEvenAcos!, 10);
    expect(DEFAULT_PNL_SETTINGS).toMatchObject({ logisticsPerUnit: 100, gstRate: 0.18, returnLossFactor: 0, returnLogisticsPerUnit: 0 });
  });
});
