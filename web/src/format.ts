/** Indian number formats: lakh/crore for money, explicit N.A. for missing ratios. */
export const NA = 'N.A.';

export function inr(n: number | null | undefined, opts: { compact?: boolean } = {}): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return NA;
  const a = Math.abs(n);
  if (opts.compact !== false) {
    if (a >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
    if (a >= 1e5) return `₹${(n / 1e5).toFixed(a >= 1e6 ? 1 : 2)}L`;
  }
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
}
export const pct = (n: number | null | undefined, d = 1) => (n === null || n === undefined || !Number.isFinite(n) ? NA : `${(n * 100).toFixed(d)}%`);
export const num = (n: number | null | undefined, d = 0) => (n === null || n === undefined || !Number.isFinite(n) ? NA : n.toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d }));
export const signedPct = (n: number | null) => (n === null || !Number.isFinite(n) ? '' : `${n >= 0 ? '+' : '−'}${Math.abs(n * 100).toFixed(Math.abs(n) < 0.1 ? 1 : 0)}%`);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const shortDate = (iso: string) => { const [, m, d] = iso.split('-'); return `${Number(d)} ${MONTHS[Number(m) - 1]}`; };
export const rangeLabel = (from: string, to: string) => (from === to ? shortDate(from) : `${shortDate(from)} – ${shortDate(to)}`);

export function ago(iso: string | null): string {
  if (!iso) return 'never';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Today in India (the account timezone), as YYYY-MM-DD. */
export function istToday(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}
export function addDays(iso: string, n: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
}
/** "2026-12" → "Dec 2026" (long: "December 2026"). */
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthLabel = (ym: string, long = false) => { const [y, m] = ym.split('-'); return `${(long ? MONTHS_LONG : MONTHS)[Number(m) - 1]} ${y}`; };
