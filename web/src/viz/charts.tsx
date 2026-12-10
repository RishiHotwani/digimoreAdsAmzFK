import { useId, type CSSProperties } from 'react';
import { DataTable, Frame, itemCls, niceTicks, smooth, type Common, type Point } from './core';

/**
 * Digimore charts, drawn as plain SVG in the Apple manner: rounded marks, hairline grids, one orange
 * accent. Every chart reads at rest (values printed on the marks) and comes alive on hover: the lit
 * item lifts and glows, the rest step back, a glass card glides over with the related figures.
 */

const useUid = () => useId().replace(/[^a-zA-Z0-9]/g, '');
const ok = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);
const vars = (o: Record<string, string | number>) => o as CSSProperties;
/** Rough rendered width of the widest 12px label, so labels only print where they fit. */
const labelW = (texts: string[]) => Math.max(0, ...texts.map(t => t.length)) * 6.8 + 10;

// =================================================================================================
// Columns: monthly P&L, status ladder, severity, KPI minis
// =================================================================================================

export type ColumnItem = { key: string; label: string; value: number | null; color: string; partial?: boolean; sub?: string };

export function BarChart({ items, format, valueText, reference, values = 'auto', axis = true, ...c }: Common & {
  items: ColumnItem[];
  format: (v: number) => string;
  valueText?: (item: ColumnItem) => string;
  reference?: { value: number; label: string };
  values?: 'all' | 'active' | 'auto';
  axis?: boolean;
}) {
  const uid = useUid();
  const n = items.length;
  const vals = items.map(i => i.value).filter(ok);
  const maxV = Math.max(0, ...vals, reference?.value ?? 0), minV = Math.min(0, ...vals);
  const ticks = niceTicks(minV, maxV || 1, 4);
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const geo = (w: number, h: number) => {
    const padL = axis ? 58 : 6, padR = 8, padT = 26, padB = 28;
    const pw = Math.max(1, w - padL - padR), ph = Math.max(1, h - padT - padB);
    const bw = pw / Math.max(n, 1);
    const barW = Math.max(4, Math.min(bw * 0.6, 54));
    const y = (v: number) => padT + ((hi - v) / (hi - lo || 1)) * ph;
    const cx = (i: number) => padL + bw * (i + 0.5);
    return { padL, padR, padT, padB, pw, ph, bw, barW, y, cx };
  };

  return (
    <Frame {...c} names={items.map(i => i.label)}
      table={<DataTable head={['Item', 'Value']} rows={items.map(i => [i.label, ok(i.value) ? format(i.value) : '—'])} />}
      anchor={(i, w, h) => {
        const g = geo(w, h), v = items[i]?.value;
        return { x: g.cx(i), y: (ok(v) ? g.y(Math.max(v, 0)) : g.y(0)) - 12 };
      }}
      render={(w, h, st) => {
        const g = geo(w, h);
        const texts = items.map(it => (ok(it.value) ? (valueText ? valueText(it) : format(it.value)) : ''));
        const valEvery = values === 'all' ? 1 : values === 'active' ? Infinity : Math.max(1, Math.ceil(labelW(texts) / g.bw));
        const step = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(g.pw / 58))));
        const y0 = g.y(0);
        return (
          <>
            <defs>
              {items.map((it, i) => (
                <linearGradient key={i} id={`${uid}b${i}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" style={{ stopColor: it.color, stopOpacity: 1 }} />
                  <stop offset="1" style={{ stopColor: it.color, stopOpacity: 0.78 }} />
                </linearGradient>
              ))}
            </defs>
            {axis && ticks.map(t => (
              <g key={t}>
                <line className={t === 0 && lo < 0 ? 'grid-zero' : 'grid-line'} x1={g.padL} x2={w - g.padR} y1={g.y(t)} y2={g.y(t)} />
                <text className="axis" x={g.padL - 10} y={g.y(t)} textAnchor="end" dominantBaseline="middle">{format(t)}</text>
              </g>
            ))}
            {!axis && <line className={lo < 0 ? 'grid-zero' : 'grid-base'} x1={g.padL} x2={w - g.padR} y1={y0} y2={y0} />}
            <rect className={`band${st.active !== null ? ' is-on' : ''}`} x={g.cx(st.active ?? 0) - g.bw / 2 + 2} y={4} width={Math.max(0, g.bw - 4)} height={h - 8} rx={14} />
            {items.map((it, i) => {
              const v = it.value;
              const cx = g.cx(i);
              const has = ok(v);
              const y1 = has ? g.y(v) : y0;
              const top = Math.min(y0, y1), hgt = has ? Math.max(Math.abs(y1 - y0), 2) : 0;
              const neg = has && v < 0;
              const lit = st.active === i;
              return (
                <g key={it.key} className={`item${itemCls(i, st.active)}`} style={vars({ '--i': i })}>
                  {has && (
                    <g className={`bar${neg ? ' bar--neg' : ''}`}>
                      <rect className={`bar__shape${neg ? ' bar__shape--neg' : ''}${it.partial ? ' is-partial' : ''}`} x={cx - g.barW / 2} y={top} width={g.barW} height={hgt}
                        rx={Math.min(8, g.barW / 3, hgt / 2)} fill={`url(#${uid}b${i})`} style={vars({ '--c': it.color })} />
                    </g>
                  )}
                  {has && (
                    <text className={`val${neg ? ' val--neg' : ''}${i % valEvery === 0 || lit ? '' : ' is-hidden'}`} x={cx} y={neg ? y0 - 8 : top - 8} textAnchor="middle">
                      {texts[i]}
                    </text>
                  )}
                  <text className={`xlab${i % step !== 0 && i !== n - 1 && !lit ? ' is-hidden' : ''}`} x={cx} y={h - 8} textAnchor="middle">{it.label}</text>
                  <rect className="hit" x={cx - g.bw / 2} y={0} width={g.bw} height={h} onMouseEnter={() => st.hover(i)} onClick={() => st.pin(i)} />
                </g>
              );
            })}
            {reference && (
              <g className="ref" pointerEvents="none">
                <line x1={g.padL} x2={w - g.padR} y1={g.y(reference.value)} y2={g.y(reference.value)} />
                <text x={w - g.padR} y={g.y(reference.value) - 6} textAnchor="end">{reference.label}</text>
              </g>
            )}
          </>
        );
      }} />
  );
}

// =================================================================================================
// Stacked columns: total sales split into ad sales (orange, at the base) and the rest (slate)
// =================================================================================================

export function StackBars({ categories, outer, inner, outerName, innerName, restName, ratioName, partial, format, ratioFormat, ...c }: Common & {
  categories: string[];
  outer: Array<number | null>;
  inner: Array<number | null>;
  outerName: string;
  innerName: string;
  restName: string;
  ratioName: string;
  partial?: boolean[];
  format: (v: number) => string;
  ratioFormat: (v: number) => string;
}) {
  const n = categories.length;
  const maxV = Math.max(1, ...outer.filter(ok), ...inner.filter(ok));
  const ticks = niceTicks(0, maxV, 4);
  const hi = ticks[ticks.length - 1];
  const geo = (w: number, h: number) => {
    const padL = 58, padR = 8, padT = 28, padB = 52;
    const pw = Math.max(1, w - padL - padR), ph = Math.max(1, h - padT - padB);
    const bw = pw / Math.max(n, 1);
    const gw = Math.max(6, Math.min(bw * 0.56, 48));
    const y = (v: number) => padT + (1 - v / hi) * ph;
    const cx = (i: number) => padL + bw * (i + 0.5);
    return { padL, padR, padT, padB, pw, ph, bw, gw, y, cx };
  };

  return (
    <Frame {...c} names={categories}
      table={<DataTable head={['Period', outerName, innerName, restName, ratioName]} rows={categories.map((cat, i) => [cat, ok(outer[i]) ? format(outer[i]!) : '—', ok(inner[i]) ? format(inner[i]!) : '—', ok(outer[i]) && ok(inner[i]) ? format(Math.max(0, outer[i]! - inner[i]!)) : '—', outer[i] && ok(inner[i]) ? ratioFormat(inner[i]! / outer[i]!) : '—'])} />}
      anchor={(i, w, h) => { const g = geo(w, h); return { x: g.cx(i), y: g.y(Math.max(outer[i] ?? 0, inner[i] ?? 0)) - 12 }; }}
      render={(w, h, st) => {
        const g = geo(w, h);
        const valEvery = Math.max(1, Math.ceil(labelW(outer.map(o => (ok(o) ? format(o) : ''))) / g.bw));
        const step = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(g.pw / 58))));
        const pillEvery = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(g.pw / 46))));
        const base = g.y(0);
        return (
          <>
            {ticks.map(t => (
              <g key={t}>
                <line className={`grid-line${t === 0 ? ' grid-line--zero' : ''}`} x1={g.padL} x2={w - g.padR} y1={g.y(t)} y2={g.y(t)} />
                <text className="axis" x={g.padL - 10} y={g.y(t)} textAnchor="end" dominantBaseline="middle">{format(t)}</text>
              </g>
            ))}
            <rect className={`band${st.active !== null ? ' is-on' : ''}`} x={g.cx(st.active ?? 0) - g.bw / 2 + 2} y={4} width={Math.max(0, g.bw - 4)} height={h - 8} rx={6} />
            {categories.map((cat, i) => {
              const o = outer[i], v = inner[i];
              const cx = g.cx(i), x = cx - g.gw / 2;
              const ad = ok(v) && v > 0 ? Math.min(v, ok(o) ? o : v) : 0;
              const ratio = o && ok(v) ? v / o : null;
              const p = !!partial?.[i];
              const lit = st.active === i;
              return (
                <g key={cat + i} className={`item${itemCls(i, st.active)}${p ? ' is-partial' : ''}`} style={vars({ '--i': i })}>
                  <g className="bar">
                    {ok(o) && o > ad && <rect className="stack stack--rest" x={x} y={g.y(o)} width={g.gw} height={Math.max(1, g.y(ad) - g.y(o))} />}
                    {ad > 0 && <rect className="stack stack--ad" x={x} y={g.y(ad)} width={g.gw} height={Math.max(1, base - g.y(ad))} />}
                    {ok(o) && o > 0 && <rect className="stack__edge" x={x} y={g.y(o)} width={g.gw} height={Math.max(1, base - g.y(o))} />}
                  </g>
                  {ok(o) && <text className={`val${i % valEvery === 0 || lit ? '' : ' is-hidden'}`} x={cx} y={g.y(o) - 8} textAnchor="middle">{format(o)}</text>}
                  {ratio !== null && (
                    <g className={`pill pill--flat${i % pillEvery !== 0 && !lit ? ' is-hidden' : ''}`} transform={`translate(${cx}, ${h - 40})`}>
                      <rect x={-21} y={-10} width={42} height={20} rx={4} />
                      <text x={0} y={0.5} textAnchor="middle" dominantBaseline="middle">{ratioFormat(ratio)}</text>
                    </g>
                  )}
                  <text className={`xlab${i % step !== 0 && i !== n - 1 && !lit ? ' is-hidden' : ''}`} x={cx} y={h - 9} textAnchor="middle">{cat}</text>
                  <rect className="hit" x={cx - g.bw / 2} y={0} width={g.bw} height={h} onMouseEnter={() => st.hover(i)} onClick={() => st.pin(i)} />
                </g>
              );
            })}
          </>
        );
      }} />
  );
}

// =================================================================================================
// Line: ACOS by day, green under the target line, red above it
// =================================================================================================

export function LineChart({ categories, values, target, maturingFrom, format, ...c }: Common & {
  categories: string[];
  values: Array<number | null>;
  target: number;
  maturingFrom: number;
  format: (v: number) => string;
}) {
  const uid = useUid();
  const n = categories.length;
  const maxV = Math.max(...values.filter(ok), 0);
  const ticks = niceTicks(0, Math.max(maxV * 1.12, target * 1.35, 0.01), 4);
  const hi = ticks[ticks.length - 1];
  const geo = (w: number, h: number) => {
    const padL = 50, padR = 12, padT = 28, padB = 30;
    const pw = Math.max(1, w - padL - padR), ph = Math.max(1, h - padT - padB);
    const bw = pw / Math.max(n, 1);
    const y = (v: number) => padT + (1 - v / hi) * ph;
    const cx = (i: number) => padL + bw * (i + 0.5);
    return { padL, padR, padT, padB, pw, ph, bw, y, cx };
  };
  const runs = (from: number, to: number, g: ReturnType<typeof geo>) => {
    const out: Point[][] = [];
    let cur: Point[] = [];
    for (let i = from; i < to; i++) {
      const v = values[i];
      if (ok(v)) cur.push({ x: g.cx(i), y: g.y(v) });
      else if (cur.length) { out.push(cur); cur = []; }
    }
    if (cur.length) out.push(cur);
    return out;
  };

  return (
    <Frame {...c} names={categories}
      table={<DataTable head={['Day', 'ACOS']} rows={categories.map((cat, i) => [cat, ok(values[i]) ? format(values[i]!) : '—'])} />}
      anchor={(i, w, h) => { const g = geo(w, h), v = values[i]; return { x: g.cx(i), y: (ok(v) ? g.y(v) : g.y(0)) - 14 }; }}
      render={(w, h, st) => {
        const g = geo(w, h);
        const ty = g.y(target);
        const settled = runs(0, Math.min(maturingFrom, n), g);
        const tail = runs(Math.max(0, Math.min(maturingFrom, n) - 1), n, g);
        const base = g.y(0);
        const showAll = n <= 16 && g.bw >= 34;
        const step = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(g.pw / 58))));
        const ax = st.active !== null ? g.cx(st.active) : 0;
        return (
          <>
            <defs>
              <clipPath id={`${uid}above`}><rect x={0} y={0} width={w} height={ty} /></clipPath>
              <clipPath id={`${uid}below`}><rect x={0} y={ty} width={w} height={h - ty} /></clipPath>
              <linearGradient id={`${uid}area`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#7D8899" stopOpacity={0.16} />
                <stop offset="1" stopColor="#7D8899" stopOpacity={0} />
              </linearGradient>
            </defs>
            <rect className="over-zone" x={g.padL} y={g.padT - 8} width={g.pw} height={Math.max(0, ty - g.padT + 8)} rx={8} />
            {ticks.map(t => (
              <g key={t}>
                <line className="grid-line" x1={g.padL} x2={w - g.padR} y1={g.y(t)} y2={g.y(t)} />
                <text className="axis" x={g.padL - 10} y={g.y(t)} textAnchor="end" dominantBaseline="middle">{format(t)}</text>
              </g>
            ))}
            <g className="ref" pointerEvents="none">
              <line x1={g.padL} x2={w - g.padR} y1={ty} y2={ty} />
              <text x={w - g.padR} y={ty - 7} textAnchor="end">Target {format(target)}</text>
            </g>
            <line className={`crosshair${st.active !== null ? ' is-on' : ''}`} x1={ax} x2={ax} y1={g.padT - 8} y2={base} />
            {settled.map((r, k) => (
              <g key={k}>
                <path className="area" d={`${smooth(r)} L${r[r.length - 1].x},${base} L${r[0].x},${base} Z`} fill={`url(#${uid}area)`} />
                <path className="line line--good draw" d={smooth(r)} pathLength={1} clipPath={`url(#${uid}below)`} />
                <path className="line line--bad draw" d={smooth(r)} pathLength={1} clipPath={`url(#${uid}above)`} />
              </g>
            ))}
            {tail.map((r, k) => r.length > 1 && <path key={k} className="line line--tail" d={smooth(r)} />)}
            {categories.map((cat, i) => {
              const v = values[i];
              const cx = g.cx(i);
              const lit = st.active === i;
              const maturing = i >= maturingFrom;
              const toneCls = maturing ? 'pt--muted' : ok(v) && v > target ? 'pt--bad' : 'pt--good';
              return (
                <g key={cat + i} className={`item${itemCls(i, st.active)}`} style={vars({ '--i': i })}>
                  {ok(v) && (
                    <g className="pt-wrap" transform={`translate(${cx}, ${g.y(v)})`}>
                      {lit && <circle className={`halo ${toneCls}`} r={9} />}
                      <circle className={`pt ${toneCls}`} r={lit ? 6.5 : 4.5} />
                    </g>
                  )}
                  {ok(v) && <text className={`val ${toneCls}-text${showAll || lit ? '' : ' is-hidden'}`} x={cx} y={g.y(v) - 12} textAnchor="middle">{format(v)}</text>}
                  <text className={`xlab${i % step !== 0 && i !== n - 1 && !lit ? ' is-hidden' : ''}`} x={cx} y={h - 9} textAnchor="middle">{cat}</text>
                  <rect className="hit" x={cx - g.bw / 2} y={0} width={g.bw} height={h} onMouseEnter={() => st.hover(i)} onClick={() => st.pin(i)} />
                </g>
              );
            })}
          </>
        );
      }} />
  );
}

// =================================================================================================
// Donut: shares, with the lit slice thickening and the centre switching to it
// =================================================================================================

export type RingSegment = { key: string; label: string; value: number; color: string };

export function Donut({ segments, format, totalLabel, onActive, external, ...c }: Common & {
  segments: RingSegment[];
  format: (v: number) => string;
  totalLabel: string;
}) {
  const shown = segments.filter(s => s.value > 0);
  const total = shown.reduce((t, s) => t + s.value, 0) || 1;
  const geo = (w: number, h: number) => {
    const roomy = w >= 400;
    const r = Math.max(36, Math.min(h / 2 - 22, (roomy ? w / 2 - 120 : w / 2 - 18)));
    const sw = Math.max(14, Math.min(30, r * 0.3));
    let start = 0;
    const C = 2 * Math.PI * r;
    const segs = shown.map(s => {
      const share = s.value / total;
      const len = share * C;
      const mid = ((start + len / 2) / C) * Math.PI * 2 - Math.PI / 2;
      const out = { s, share, len, start, mid };
      start += len;
      return out;
    });
    return { cx: w / 2, cy: h / 2, r, sw, C, segs, roomy };
  };
  return (
    <Frame size="sm" {...c} onActive={onActive} external={external} names={shown.map(s => s.label)}
      table={<DataTable head={['Part', 'Value', 'Share']} rows={shown.map(s => [s.label, format(s.value), `${Math.round((s.value / total) * 100)}%`])} />}
      anchor={(i, w, h) => { const g = geo(w, h), sg = g.segs[i]; return sg ? { x: g.cx + Math.cos(sg.mid) * g.r, y: g.cy + Math.sin(sg.mid) * g.r - g.sw / 2 - 6 } : null; }}
      render={(w, h, st) => {
        const g = geo(w, h);
        const gap = shown.length > 1 ? Math.min(4, g.C * 0.004) : 0;
        const cur = st.active !== null ? g.segs[st.active] : undefined;
        return (
          <>
            <circle className="donut-track" cx={g.cx} cy={g.cy} r={g.r} strokeWidth={g.sw} />
            {g.segs.map((sg, i) => (
              <g key={sg.s.key} className={`item${itemCls(i, st.active)}`} style={vars({ '--i': i })}>
                <circle className="seg" cx={g.cx} cy={g.cy} r={g.r}
                  strokeDasharray={`${Math.max(0.5, sg.len - gap)} ${g.C}`} strokeDashoffset={-sg.start}
                  transform={`rotate(-90 ${g.cx} ${g.cy})`} style={{ ...vars({ '--sw': g.sw, '--C': g.C }), stroke: sg.s.color }}
                  onMouseEnter={() => st.hover(i)} onClick={() => st.pin(i)} />
                {g.roomy && sg.share >= 0.04 && (() => {
                  const rr = g.r + g.sw / 2 + 12;
                  const x = g.cx + Math.cos(sg.mid) * rr, y = g.cy + Math.sin(sg.mid) * rr;
                  const right = Math.cos(sg.mid) >= 0;
                  return (
                    <g className="seg-label" pointerEvents="none">
                      <line x1={g.cx + Math.cos(sg.mid) * (g.r + g.sw / 2 + 3)} y1={g.cy + Math.sin(sg.mid) * (g.r + g.sw / 2 + 3)} x2={x} y2={y} />
                      <text x={x + (right ? 4 : -4)} y={y - 2} textAnchor={right ? 'start' : 'end'} className="seg-name">{sg.s.label}</text>
                      <text x={x + (right ? 4 : -4)} y={y + 12} textAnchor={right ? 'start' : 'end'} className="seg-pct">{Math.round(sg.share * 100)}%</text>
                    </g>
                  );
                })()}
              </g>
            ))}
            <g className="donut-centre" pointerEvents="none">
              <text key={cur?.s.key ?? 'total'} className="donut-centre__value" x={g.cx} y={g.cy - 2} textAnchor="middle">{format(cur ? cur.s.value : total)}</text>
              <text key={`${cur?.s.key ?? 'total'}l`} className="donut-centre__label" x={g.cx} y={g.cy + 16} textAnchor="middle">
                {cur ? `${cur.s.label.length > 18 ? `${cur.s.label.slice(0, 17)}…` : cur.s.label} · ${Math.round(cur.share * 100)}%` : totalLabel}
              </text>
            </g>
          </>
        );
      }} />
  );
}

// =================================================================================================
// Ranked horizontal bars (top models)
// =================================================================================================

export type RankItem = { key: string; label: string; value: number; color: string; sub?: string; subTone?: 'good' | 'bad' };

export function RankBars({ items, format, ...c }: Common & { items: RankItem[]; format: (v: number) => string }) {
  const uid = useUid();
  const n = items.length;
  const max = Math.max(1, ...items.map(i => i.value));
  const ROW = 38;
  const H = n * ROW + 8;
  const geo = (w: number) => {
    const labW = Math.min(170, Math.max(110, w * 0.24));
    const valW = 128;
    const barMax = Math.max(40, w - labW - valW - 12);
    return { labW, valW, barMax, rowY: (i: number) => 4 + i * ROW };
  };
  return (
    <Frame {...c} height={H} names={items.map(i => i.label)}
      table={<DataTable head={['Rank', 'Item', 'Value']} rows={items.map((it, i) => [String(i + 1), it.label, format(it.value)])} />}
      anchor={(i, w) => { const g = geo(w); return { x: g.labW + 12 + (items[i].value / max) * g.barMax / 2, y: g.rowY(i) + 6 }; }}
      render={(w, _h, st) => {
        const g = geo(w);
        return (
          <>
            <defs>
              {items.map((it, i) => (
                <linearGradient key={i} id={`${uid}r${i}`} x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" style={{ stopColor: it.color, stopOpacity: 0.8 }} />
                  <stop offset="1" style={{ stopColor: it.color, stopOpacity: 1 }} />
                </linearGradient>
              ))}
            </defs>
            {items.map((it, i) => {
              const y = g.rowY(i), bw = Math.max(4, (it.value / max) * g.barMax);
              const x0 = g.labW + 12;
              return (
                <g key={it.key} className={`item${itemCls(i, st.active)}`} style={vars({ '--i': i })}>
                  <rect className={`row-band${st.active === i ? ' is-on' : ''}`} x={0} y={y} width={w} height={ROW - 4} rx={12} />
                  <text className="rank" x={22} y={y + ROW / 2 - 2} textAnchor="end" dominantBaseline="middle">{i + 1}</text>
                  <text className="name" x={g.labW} y={y + ROW / 2 - 2} textAnchor="end" dominantBaseline="middle">{it.label}</text>
                  <rect className="track" x={x0} y={y + ROW / 2 - 10} width={g.barMax} height={16} rx={8} />
                  <g className="hbar"><rect className="hbar__shape" x={x0} y={y + ROW / 2 - 10} width={bw} height={16} rx={8} fill={`url(#${uid}r${i})`} style={vars({ '--c': it.color })} /></g>
                  <text className="val val--left" x={x0 + bw + 10} y={y + (it.sub ? ROW / 2 - 9 : ROW / 2 - 2)} dominantBaseline="middle">{format(it.value)}</text>
                  {it.sub && <text className={`sub${it.subTone ? ` sub--${it.subTone}` : ''}`} x={x0 + bw + 10} y={y + ROW / 2 + 6} dominantBaseline="middle">{it.sub}</text>}
                  <rect className="hit" x={0} y={y} width={w} height={ROW} onMouseEnter={() => st.hover(i)} onClick={() => st.pin(i)} />
                </g>
              );
            })}
          </>
        );
      }} />
  );
}

// =================================================================================================
// Waterfall: where each ₹100 of sales goes
// =================================================================================================

export type Step = { key: string; label: string; value: number; kind: 'start' | 'minus' | 'result'; color: string };

function twoLines(s: string): [string, string?] {
  if (s.length <= 12 || !s.includes(' ')) return [s];
  const mid = s.length / 2;
  let best = -1;
  for (let i = 0; i < s.length; i++) if (s[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return [s.slice(0, best), s.slice(best + 1)];
}

export function Waterfall({ steps, format, ...c }: Common & { steps: Step[]; format: (s: Step) => string }) {
  const uid = useUid();
  const n = steps.length;
  // Floating spans in ₹-per-100 units.
  let running = 100;
  const spans = steps.map(st => {
    let lo: number, hi: number;
    if (st.kind === 'start') { lo = 0; hi = st.value; running = st.value; }
    else if (st.kind === 'minus') { hi = running; lo = running - st.value; running = lo; }
    else { lo = Math.min(0, st.value); hi = Math.max(0, st.value); }
    return { lo, hi };
  });
  const minY = Math.min(0, ...spans.map(s => s.lo));
  const maxY = Math.max(100, ...spans.map(s => s.hi));
  const geo = (w: number, h: number) => {
    const padL = 8, padR = 8, padT = 30, padB = 44;
    const pw = Math.max(1, w - padL - padR), ph = Math.max(1, h - padT - padB);
    const bw = pw / Math.max(n, 1);
    const barW = Math.max(10, Math.min(bw * 0.58, 70));
    const y = (v: number) => padT + ((maxY - v) / (maxY - minY || 1)) * ph;
    const cx = (i: number) => padL + bw * (i + 0.5);
    return { padL, padR, padT, padB, bw, barW, y, cx };
  };
  return (
    <Frame {...c} names={steps.map(s => s.label)}
      table={<DataTable head={['Step', 'Per ₹100 of sales']} rows={steps.map(s => [s.label, format(s)])} />}
      anchor={(i, w, h) => { const g = geo(w, h); return { x: g.cx(i), y: g.y(spans[i].hi) - 26 }; }}
      render={(w, h, st) => {
        const g = geo(w, h);
        return (
          <>
            <defs>
              {steps.map((s, i) => (
                <linearGradient key={i} id={`${uid}w${i}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" style={{ stopColor: s.color, stopOpacity: 1 }} />
                  <stop offset="1" style={{ stopColor: s.color, stopOpacity: 0.8 }} />
                </linearGradient>
              ))}
            </defs>
            <line className="grid-base" x1={g.padL} x2={w - g.padR} y1={g.y(0)} y2={g.y(0)} />
            <rect className={`band${st.active !== null ? ' is-on' : ''}`} x={g.cx(st.active ?? 0) - g.bw / 2 + 2} y={4} width={Math.max(0, g.bw - 4)} height={h - 8} rx={14} />
            {steps.map((s, i) => {
              const { lo, hi } = spans[i];
              const cx = g.cx(i);
              const top = g.y(hi), hgt = Math.max(3, g.y(lo) - g.y(hi));
              const negResult = s.kind === 'result' && s.value < 0;
              const [l1, l2] = twoLines(s.label);
              const next = i < n - 1 && s.kind !== 'result' ? (s.kind === 'start' ? s.value : lo) : null;
              return (
                <g key={s.key} className={`item${itemCls(i, st.active)}`} style={vars({ '--i': i })}>
                  {next !== null && <line className="connector" x1={cx + g.barW / 2} x2={g.cx(i + 1) - g.barW / 2} y1={g.y(next)} y2={g.y(next)} />}
                  <g className="drop">
                    <rect className="bar__shape" x={cx - g.barW / 2} y={top} width={g.barW} height={hgt} rx={Math.min(8, g.barW / 4, hgt / 2)} fill={`url(#${uid}w${i})`} style={vars({ '--c': s.color })} />
                  </g>
                  <text className={`val val--lg${negResult ? ' val--neg' : s.kind === 'result' ? ' val--pos' : ''}`} x={cx} y={negResult ? g.y(lo) + 18 : top - 9} textAnchor="middle">{format(s)}</text>
                  <text className="xlab xlab--strong" x={cx} y={h - (l2 ? 24 : 12)} textAnchor="middle">
                    <tspan x={cx}>{l1}</tspan>
                    {l2 && <tspan x={cx} dy={14}>{l2}</tspan>}
                  </text>
                  <rect className="hit" x={cx - g.bw / 2} y={0} width={g.bw} height={h} onMouseEnter={() => st.hover(i)} onClick={() => st.pin(i)} />
                </g>
              );
            })}
          </>
        );
      }} />
  );
}

// =================================================================================================
// Paired columns: ad sales (slate) beside ad spend (orange). The dashed box behind the spend column is
// the spend the target allows (sales × target ACOS); spend rising past it turns brick red.
// =================================================================================================

/** Column with rounded top corners only, standing on the baseline. */
const colPath = (x: number, w: number, top: number, base: number) => {
  const h = base - top;
  const r = Math.max(0, Math.min(6, w / 2, h));
  return `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${base} Z`;
};

export function PairBars({ categories, outer, inner, outerName, innerName, ratioName, target, partial, format, ratioFormat, ...c }: Common & {
  categories: string[];
  outer: Array<number | null>;
  inner: Array<number | null>;
  outerName: string;
  innerName: string;
  ratioName: string;
  target: number;
  partial?: boolean[];
  format: (v: number) => string;
  ratioFormat: (v: number) => string;
}) {
  const uid = useUid();
  const n = categories.length;
  const maxV = Math.max(1, ...outer.filter(ok), ...inner.filter(ok));
  const ticks = niceTicks(0, maxV * 1.05, 4);
  const hi = ticks[ticks.length - 1];
  const geo = (w: number, h: number) => {
    const padL = 58, padR = 8, padT = 30, padB = 54;
    const pw = Math.max(1, w - padL - padR), ph = Math.max(1, h - padT - padB);
    const bw = pw / Math.max(n, 1);
    const pair = Math.max(10, Math.min(bw * 0.66, 84));
    const gap = Math.min(5, pair * 0.08);
    const col = (pair - gap) / 2;
    const y = (v: number) => padT + (1 - v / hi) * ph;
    const cx = (i: number) => padL + bw * (i + 0.5);
    return { padL, padR, padT, padB, pw, ph, bw, pair, gap, col, y, cx, base: y(0) };
  };

  return (
    <Frame {...c} names={categories}
      table={<DataTable head={['Day', outerName, innerName, ratioName]} rows={categories.map((cat, i) => [cat, ok(outer[i]) ? format(outer[i]!) : '—', ok(inner[i]) ? format(inner[i]!) : '—', outer[i] && ok(inner[i]) ? ratioFormat(inner[i]! / outer[i]!) : '—'])} />}
      anchor={(i, w, h) => { const g = geo(w, h); return { x: g.cx(i), y: g.y(Math.max(outer[i] ?? 0, inner[i] ?? 0)) - 18 }; }}
      render={(w, h, st) => {
        const g = geo(w, h);
        const valEvery = Math.max(1, Math.ceil(labelW(outer.map(o => (ok(o) ? format(o) : ''))) / g.bw));
        const step = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(g.pw / 58))));
        const pillEvery = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(g.pw / 46))));
        return (
          <>
            <defs>
              <linearGradient id={`${uid}s`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#B9C2CE" /><stop offset="1" stopColor="#9AA5B5" /></linearGradient>
              <linearGradient id={`${uid}p`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#F07B3F" /><stop offset="1" stopColor="#E0611F" /></linearGradient>
              <linearGradient id={`${uid}o`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#C4553C" /><stop offset="1" stopColor="#A63D28" /></linearGradient>
            </defs>
            {ticks.map(t => (
              <g key={t}>
                <line className="grid-line" x1={g.padL} x2={w - g.padR} y1={g.y(t)} y2={g.y(t)} />
                <text className="axis" x={g.padL - 10} y={g.y(t)} textAnchor="end" dominantBaseline="middle">{format(t)}</text>
              </g>
            ))}
            <rect className={`band${st.active !== null ? ' is-on' : ''}`} x={g.cx(st.active ?? 0) - g.bw / 2 + 2} y={4} width={Math.max(0, g.bw - 4)} height={h - 8} rx={14} />
            <line className="grid-base" x1={g.padL} x2={w - g.padR} y1={g.base} y2={g.base} />
            {categories.map((cat, i) => {
              const o = outer[i], v = inner[i];
              const cx = g.cx(i);
              const ratio = o && ok(v) ? v / o : null;
              const over = ratio !== null && ratio > target;
              const lit = st.active === i;
              const xs = cx - g.pair / 2, xp = xs + g.col + g.gap;
              const allowed = ok(o) ? o * target : 0;
              return (
                <g key={cat + i} className={`item${itemCls(i, st.active)}${partial?.[i] ? ' is-partial' : ''}`} style={vars({ '--i': i })}>
                  {ok(o) && o > 0 && (
                    <g className="bar"><path className="col col--sales" d={colPath(xs, g.col, g.y(o), g.base)} fill={`url(#${uid}s)`} /></g>
                  )}
                  {allowed > 0 && <path className="allow" d={colPath(xp, g.col, g.y(allowed), g.base)} />}
                  {ok(v) && v > 0 && (
                    <g className="bar bar--core"><path className={`col col--spend${over ? ' is-over' : ''}`} d={colPath(xp, g.col, g.y(v), g.base)} fill={`url(#${uid}${over ? 'o' : 'p'})`} /></g>
                  )}
                  {ok(o) && <text className={`val${i % valEvery === 0 || lit ? '' : ' is-hidden'}`} x={xs + g.col / 2} y={g.y(o) - 8} textAnchor="middle">{format(o)}</text>}
                  {ok(v) && <text className={`val val--spend${lit ? '' : ' is-hidden'}`} x={xp + g.col / 2} y={g.y(Math.max(v, allowed)) - 8} textAnchor="middle">{format(v)}</text>}
                  {ratio !== null && (
                    <g className={`pill${over ? ' pill--bad' : ' pill--good'}${i % pillEvery !== 0 && !lit ? ' is-hidden' : ''}`} transform={`translate(${cx}, ${h - 40})`}>
                      <rect x={-22} y={-10} width={44} height={20} rx={10} />
                      <text x={0} y={0.5} textAnchor="middle" dominantBaseline="middle">{ratioFormat(ratio)}</text>
                    </g>
                  )}
                  <text className={`xlab${i % step !== 0 && i !== n - 1 && !lit ? ' is-hidden' : ''}`} x={cx} y={h - 9} textAnchor="middle">{cat}</text>
                  <rect className="hit" x={cx - g.bw / 2} y={0} width={g.bw} height={h} onMouseEnter={() => st.hover(i)} onClick={() => st.pin(i)} />
                </g>
              );
            })}
          </>
        );
      }} />
  );
}
