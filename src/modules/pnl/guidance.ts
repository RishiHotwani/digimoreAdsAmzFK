import type { ModelPnl } from './pnl.service';

/**
 * Ads-manager view of profitability (Director decision 2026-12-07, "option 3"):
 *  - status (Scale / Maintain / Optimise / Reduce / Pause) and an ACOS ceiling rounded DOWN to 5 points;
 *  - never raw COGS, purchase cost, P&L ₹, margins, exact break-even ACOS/CPC, contribution or selling price.
 * Rounding down to 5 pts limits what can be inferred about cost (±2.5% of price) and keeps guidance conservative.
 */
export const CEILING_STEP = 0.05;

export function acosCeiling(breakEvenAcos: number | null): number | null {
  if (breakEvenAcos === null || !Number.isFinite(breakEvenAcos)) return null;
  if (breakEvenAcos <= 0) return 0;
  return Math.floor(breakEvenAcos / CEILING_STEP + 1e-9) * CEILING_STEP;
}

export type ModelGuidance = {
  modelCode: string;
  asins: string[];
  ad: { spend: number; sales: number; orders: number; clicks: number; acos: number | null; cpc: number | null; cvr: number | null };
  returnRate: number | null;
  status: string;
  acosCeiling: number | null;
  guidance: string;
};

export function toGuidance(m: ModelPnl): ModelGuidance {
  const be = m.pnl?.breakEvenAcos ?? null;
  const ceiling = m.hasCogs ? acosCeiling(be) : null;
  const status = m.pnl?.status ?? 'INSUFFICIENT_DATA';
  let guidance: string;
  if (!m.hasCogs) guidance = 'Costs not uploaded yet — work to the account target ACOS.';
  else if (ceiling === null) guidance = 'Not enough sales data for guidance yet.';
  else if (ceiling === 0) guidance = 'This product loses money even before advertising — keep ad spend minimal and raise it with the Director.';
  else guidance = `Keep ACOS under ${Math.round(ceiling * 100)}%.`;
  return {
    modelCode: m.modelCode,
    asins: m.asins,
    ad: { spend: m.ad.spend, sales: m.ad.sales, orders: m.ad.orders, clicks: m.ad.clicks, acos: m.ad.acos, cpc: m.ad.cpc, cvr: m.ad.cvr },
    returnRate: m.retail?.returnRate ?? null,
    status: ceiling === 0 ? 'PAUSE' : status,
    acosCeiling: ceiling,
    guidance
  };
}
