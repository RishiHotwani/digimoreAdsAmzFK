import { safeDiv } from '../metrics/kpi';

/**
 * Private P&L engine (brief §4.3–4.4).
 * Default settings match the internal FY2026 dashboard: P&L = ASP ex-GST − commission (on GST-inclusive ASP) − COGS − ad spend/unit − ₹100 logistics/unit.
 * Return costs are an optional extension (N1), off by default (both return settings = 0).
 *
 * SECURITY: inputs include COGS. Only derived outputs (P&L, margins, break-even metrics) may leave the backend
 * for non-director users; use `toSafePnl` before returning results from any ads_manager-accessible route.
 */

export type CommissionSlab = { minAsp: number; rate: number };

export type PnlSettings = {
  gstRate: number; // 0.18 → ASP ex-GST = ASP / 1.18
  logisticsPerUnit: number; // ₹100 in the brief
  commissionSlabs: CommissionSlab[]; // selected by gross ASP
  /** Fraction of ex-GST ASP lost per returned unit (refund leakage, damage, unsellable stock). 0 disables. */
  returnLossFactor: number;
  /** Extra ₹ per returned unit (reverse logistics / processing). */
  returnLogisticsPerUnit: number;
};

export const DEFAULT_COMMISSION_SLABS: CommissionSlab[] = [
  { minAsp: 0, rate: 0.30 },
  { minAsp: 500, rate: 0.25 },
  { minAsp: 1500, rate: 0.23 },
  { minAsp: 5500, rate: 0.20 },
  { minAsp: 10000, rate: 0.18 },
  { minAsp: 20000, rate: 0.15 },
  { minAsp: 30000, rate: 0.12 },
  { minAsp: 40000, rate: 0.10 }
];

export const DEFAULT_PNL_SETTINGS: PnlSettings = {
  gstRate: 0.18,
  logisticsPerUnit: 100,
  commissionSlabs: DEFAULT_COMMISSION_SLABS,
  returnLossFactor: 0,
  returnLogisticsPerUnit: 0
};

export function commissionRate(aspGross: number, slabs: CommissionSlab[] = DEFAULT_COMMISSION_SLABS): number {
  const sorted = [...slabs].sort((a, b) => a.minAsp - b.minAsp);
  let rate = sorted[0]?.rate ?? 0;
  for (const s of sorted) if (aspGross >= s.minAsp) rate = s.rate;
  return rate;
}

export type PnlInput = {
  revenue: number; // retail ordered revenue, GST-inclusive
  units: number; // retail ordered units
  adSpend: number;
  adSales: number;
  adOrders: number;
  adClicks: number;
  adUnits?: number | null; // ads-attributed units, for units-per-order in break-even CPC
  cogsPerUnit: number | null; // PRIVATE
  returnRate?: number | null; // trailing return rate for the model (returns ÷ units)
};

export type ProfitabilityStatus = 'SCALE' | 'MAINTAIN' | 'OPTIMISE' | 'REDUCE' | 'PAUSE' | 'INSUFFICIENT_DATA' | 'NO_COST_DATA';

export type StatusThresholds = {
  minClicks: number;
  minSpend: number;
  scaleHeadroom: number; // headroom ≥ this → SCALE (e.g. 0.10 = 10 points below break-even)
  maintainHeadroom: number; // ≥ this → MAINTAIN
  optimiseHeadroom: number; // ≥ this (usually negative, near break-even) → OPTIMISE
  reduceHeadroom: number; // ≥ this → REDUCE, below → PAUSE
};

export const DEFAULT_STATUS_THRESHOLDS: StatusThresholds = {
  minClicks: 30, minSpend: 500, scaleHeadroom: 0.10, maintainHeadroom: 0.03, optimiseHeadroom: -0.03, reduceHeadroom: -0.15
};

export type PnlResult = {
  aspGross: number | null;
  aspExGst: number | null;
  commissionRate: number | null;
  commissionPerUnit: number | null;
  cogsPerUnit: number | null; // PRIVATE — stripped by toSafePnl
  preAdContributionPerUnit: number | null;
  returnCostPerUnit: number | null;
  adSpendPerUnit: number | null;
  pnlPerUnit: number | null;
  totalPnl: number | null;
  pnlMargin: number | null;
  acos: number | null;
  breakEvenAcos: number | null;
  breakEvenAcosReturnAdjusted: number | null;
  acosHeadroom: number | null;
  breakEvenCpc: number | null;
  unitsPerOrder: number | null;
  status: ProfitabilityStatus;
};

export function computePnl(input: PnlInput, settings: PnlSettings = DEFAULT_PNL_SETTINGS, thresholds: StatusThresholds = DEFAULT_STATUS_THRESHOLDS): PnlResult {
  const aspGross = safeDiv(input.revenue, input.units);
  const aspExGst = aspGross === null ? null : aspGross / (1 + settings.gstRate);
  const rate = aspGross === null ? null : commissionRate(aspGross, settings.commissionSlabs);
  // Commission is charged on the GST-inclusive selling price (matches the internal FY2026 dashboard).
  const commissionPerUnit = aspGross === null || rate === null ? null : aspGross * rate;
  const acos = safeDiv(input.adSpend, input.adSales);
  const adSpendPerUnit = safeDiv(input.adSpend, input.units);
  // Units per order from the ads report (unitsSoldClicks14d ÷ purchases14d); default 1 when unknown.
  const unitsPerOrder = safeDiv(input.adUnits ?? null, input.adOrders) ?? 1;

  const returnRate = input.returnRate ?? 0;
  const returnCostPerUnit = aspExGst === null ? null : returnRate * (aspExGst * settings.returnLossFactor + settings.returnLogisticsPerUnit);

  const base = {
    aspGross, aspExGst, commissionRate: rate, commissionPerUnit, cogsPerUnit: input.cogsPerUnit,
    returnCostPerUnit, adSpendPerUnit, acos, unitsPerOrder
  };

  if (input.cogsPerUnit === null || aspExGst === null || commissionPerUnit === null || aspGross === null) {
    return { ...base, preAdContributionPerUnit: null, pnlPerUnit: null, totalPnl: null, pnlMargin: null, breakEvenAcos: null, breakEvenAcosReturnAdjusted: null, acosHeadroom: null, breakEvenCpc: null, status: input.cogsPerUnit === null ? 'NO_COST_DATA' : 'INSUFFICIENT_DATA' };
  }

  const preAd = aspExGst - commissionPerUnit - input.cogsPerUnit - settings.logisticsPerUnit;
  const preAdNet = preAd - (returnCostPerUnit ?? 0);
  const pnlPerUnit = preAdNet - (adSpendPerUnit ?? 0);
  const totalPnl = pnlPerUnit * input.units;
  const breakEvenAcos = preAd / aspGross;
  const breakEvenAcosReturnAdjusted = preAdNet / aspGross;
  // Headroom uses the return-adjusted break-even: that is the real limit when returns are configured.
  const acosHeadroom = acos === null ? null : breakEvenAcosReturnAdjusted - acos;
  const cvr = safeDiv(input.adOrders, input.adClicks);
  const breakEvenCpc = cvr === null ? null : cvr * preAdNet * unitsPerOrder;

  return {
    ...base, preAdContributionPerUnit: preAd, pnlPerUnit, totalPnl, pnlMargin: safeDiv(totalPnl, input.revenue),
    breakEvenAcos, breakEvenAcosReturnAdjusted, acosHeadroom, breakEvenCpc,
    status: profitabilityStatus({ preAdNet, acosHeadroom, clicks: input.adClicks, spend: input.adSpend, adOrders: input.adOrders }, thresholds)
  };
}

export function profitabilityStatus(
  x: { preAdNet: number; acosHeadroom: number | null; clicks: number; spend: number; adOrders: number },
  t: StatusThresholds = DEFAULT_STATUS_THRESHOLDS
): ProfitabilityStatus {
  if (x.preAdNet <= 0) return 'PAUSE'; // loses money on every unit even before advertising
  if (x.clicks < t.minClicks && x.spend < t.minSpend) return 'INSUFFICIENT_DATA';
  if (x.acosHeadroom === null) return x.adOrders === 0 ? 'REDUCE' : 'INSUFFICIENT_DATA'; // spend with no sales
  if (x.acosHeadroom >= t.scaleHeadroom) return 'SCALE';
  if (x.acosHeadroom >= t.maintainHeadroom) return 'MAINTAIN';
  if (x.acosHeadroom >= t.optimiseHeadroom) return 'OPTIMISE';
  if (x.acosHeadroom >= t.reduceHeadroom) return 'REDUCE';
  return 'PAUSE';
}

export type SafePnl = Omit<PnlResult, 'cogsPerUnit' | 'preAdContributionPerUnit' | 'commissionPerUnit' | 'returnCostPerUnit'>;

/**
 * Removes every field from which COGS could be reconstructed (COGS itself and pre-ad contribution, which is
 * ASP − commission − COGS − logistics). Use for every non-director response.
 */
export function toSafePnl(r: PnlResult): SafePnl {
  const { cogsPerUnit: _c, preAdContributionPerUnit: _p, commissionPerUnit: _m, returnCostPerUnit: _r, ...safe } = r;
  return safe;
}
