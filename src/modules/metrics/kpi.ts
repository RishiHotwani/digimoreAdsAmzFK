/**
 * KPI calculations (brief §4.1–4.2). Every ratio returns null when its denominator is 0 or missing,
 * so the UI shows "N.A." instead of a misleading 0 or infinity.
 */

export function safeDiv(num: number | null | undefined, den: number | null | undefined): number | null {
  if (num === null || num === undefined || den === null || den === undefined) return null;
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  return num / den;
}

export type AdTotals = { impressions: number; clicks: number; spend: number; orders: number; sales: number };

export type AdKpis = AdTotals & {
  ctr: number | null; cpc: number | null; cvr: number | null; acos: number | null; roas: number | null; costPerOrder: number | null;
};

export function adKpis(t: AdTotals): AdKpis {
  return {
    ...t,
    ctr: safeDiv(t.clicks, t.impressions),
    cpc: safeDiv(t.spend, t.clicks),
    cvr: safeDiv(t.orders, t.clicks),
    acos: safeDiv(t.spend, t.sales),
    roas: safeDiv(t.sales, t.spend),
    costPerOrder: safeDiv(t.spend, t.orders)
  };
}

export type BusinessKpis = {
  totalSales: number | null;
  tacos: number | null;
  adSalesShare: number | null;
  /** Directional only: ads attribution and retail timing differ. */
  organicSales: number | null;
  returnRate: number | null;
};

/** totalSales is null when retail data does not cover the period: TACoS must then be N.A., not computed on partial data. */
export function businessKpis(ad: Pick<AdTotals, 'spend' | 'sales'>, retail: { totalSales: number | null; units?: number | null; returns?: number | null }): BusinessKpis {
  const total = retail.totalSales;
  return {
    totalSales: total,
    tacos: safeDiv(ad.spend, total),
    adSalesShare: safeDiv(ad.sales, total),
    organicSales: total === null ? null : Math.max(total - ad.sales, 0),
    returnRate: safeDiv(retail.returns ?? null, retail.units ?? null)
  };
}

export function sumAdTotals(rows: Iterable<Partial<AdTotals>>): AdTotals {
  const t: AdTotals = { impressions: 0, clicks: 0, spend: 0, orders: 0, sales: 0 };
  for (const r of rows) {
    t.impressions += r.impressions ?? 0;
    t.clicks += r.clicks ?? 0;
    t.spend += r.spend ?? 0;
    t.orders += r.orders ?? 0;
    t.sales += r.sales ?? 0;
  }
  return t;
}

/** Relative change vs comparison period; null when the base is 0/unknown. */
export function pctChange(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null) return null;
  return safeDiv(current - previous, Math.abs(previous));
}
