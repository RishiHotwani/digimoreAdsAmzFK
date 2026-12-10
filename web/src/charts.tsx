/** 2D helpers. Colours: validated pair (CVD ΔE ≥ 19); orange is Digimore's own. */
export const SERIES = { spend: '#2F6FD0', sales: '#F26B1D' };

/** Tiny trend line for a KPI; maturing tail dashed. Decorative (the number beside it carries the meaning). */
export function Sparkline({ values, maturingFrom, active }: { values: Array<number | null>; maturingFrom: number; active?: number | null }) {
  const pts = values.map((v, i) => ({ i, v })).filter((p): p is { i: number; v: number } => p.v !== null && Number.isFinite(p.v));
  if (pts.length < 2) return <svg className="spark" aria-hidden="true" />;
  const w = 104, h = 28, min = Math.min(...pts.map(p => p.v)), max = Math.max(...pts.map(p => p.v));
  const x = (i: number) => (i / Math.max(values.length - 1, 1)) * (w - 6) + 3;
  const y = (v: number) => (max === min ? h / 2 : h - 4 - ((v - min) / (max - min)) * (h - 8));
  const line = (ps: typeof pts) => ps.map(p => `${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const cut = maturingFrom < 0 ? values.length : maturingFrom;
  const solid = pts.filter(p => p.i <= cut), dashed = pts.filter(p => p.i >= cut - 1);
  const dot = active !== null && active !== undefined ? pts.find(p => p.i === active) : undefined;
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <polyline points={line(solid)} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
      {maturingFrom >= 0 && dashed.length > 1 && <polyline points={line(dashed)} fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 3" opacity="0.5" />}
      {dot && <circle cx={x(dot.i)} cy={y(dot.v)} r="3" fill="var(--orange)" stroke="#fff" strokeWidth="1.5" />}
    </svg>
  );
}
