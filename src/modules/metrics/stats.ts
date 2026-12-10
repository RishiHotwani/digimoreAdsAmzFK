/**
 * Statistical gates for alerts (plan §3): replace fixed thresholds with confidence-based ones so that
 * low-volume noise does not raise false alerts and genuine waste is caught as early as the data allows.
 */

/**
 * Clicks with zero orders needed to be `confidence` sure the true CVR is below `targetCvr`.
 * P(0 orders in n clicks | CVR = p) = (1 − p)^n ≤ 1 − confidence  ⇒  n ≥ ln(1 − confidence) / ln(1 − p).
 * e.g. target CVR 5%, 95% confidence → 59 clicks.
 */
export function clicksForZeroOrderConfidence(targetCvr: number, confidence = 0.95): number {
  if (!(targetCvr > 0 && targetCvr < 1)) throw new RangeError('targetCvr must be in (0, 1)');
  if (!(confidence > 0 && confidence < 1)) throw new RangeError('confidence must be in (0, 1)');
  return Math.ceil(Math.log(1 - confidence) / Math.log(1 - targetCvr));
}

/**
 * Zero-sale waste: zero orders AND (enough clicks to be confident CVR is below target, OR spend above a hard ₹ cap).
 * The ₹ cap protects against expensive clicks where waiting for statistical confidence costs too much.
 */
export function isZeroSaleWaste(x: { clicks: number; orders: number; spend: number }, opts: { targetCvr: number; confidence?: number; maxSpendWithoutOrder: number }): boolean {
  if (x.orders > 0) return false;
  return x.clicks >= clicksForZeroOrderConfidence(opts.targetCvr, opts.confidence) || x.spend >= opts.maxSpendWithoutOrder;
}

export function median(values: number[]): number | null {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * Robust z-score using median and MAD (scaled to σ for normal data). Resistant to the outliers that make a
 * plain "7-day average + X%" rule fire on noise. Returns null with fewer than `minPoints` baseline values
 * or when the baseline has no spread.
 */
export function robustZ(baseline: number[], value: number, minPoints = 7): number | null {
  const clean = baseline.filter(Number.isFinite);
  if (clean.length < minPoints || !Number.isFinite(value)) return null;
  const med = median(clean)!;
  const mad = median(clean.map(x => Math.abs(x - med)))!;
  if (mad === 0) return null;
  return (value - med) / (1.4826 * mad);
}

/**
 * Same-weekday baseline: for a series of daily values (oldest first, ending the day before `targetDow`),
 * returns the values that fall on the same weekday, to absorb weekly seasonality.
 */
export function sameWeekdayBaseline(series: Array<{ date: string; value: number }>, targetDate: string): number[] {
  const dow = new Date(`${targetDate}T00:00:00Z`).getUTCDay();
  return series.filter(p => p.date < targetDate && new Date(`${p.date}T00:00:00Z`).getUTCDay() === dow).map(p => p.value);
}
