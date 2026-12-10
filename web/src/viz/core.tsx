import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

/**
 * Shared frame for every Digimore chart: measures its width, reveals once on screen, and owns
 * hover / click-to-pin / arrow keys, the glass tooltip that glides to the active item, and the
 * screen-reader table. Charts only draw SVG for a given width and height.
 */

export type Size = 'hero' | 'lg' | 'md' | 'sm' | 'xs';
export const HEIGHT: Record<Size, number> = { hero: 360, lg: 320, md: 280, sm: 240, xs: 132 };

export type Common = {
  label: string;
  size?: Size;
  height?: number;
  /** Reports only this chart's own hover / pin, never the externally lit item. */
  onActive?: (index: number | null, pinned: boolean) => void;
  /** Item lit from a linked chart; own hover still wins. */
  external?: number | null;
  tooltip?: (index: number) => ReactNode;
  interactive?: boolean;
  className?: string;
  children?: ReactNode;
};

export type St = {
  active: number | null;
  hover: (i: number | null) => void;
  pin: (i: number) => void;
  inView: boolean;
};

export type Point = { x: number; y: number };

export function Frame({
  label, size = 'md', height, onActive, external = null, tooltip, interactive = true, className, children,
  names, table, render, anchor
}: Common & {
  names: string[];
  table: ReactNode;
  render: (w: number, h: number, st: St) => ReactNode;
  anchor: (i: number, w: number, h: number) => Point | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [hh, setHh] = useState(0);
  const [inView, setInView] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const last = useRef<Point | null>(null);
  const n = names.length;
  const active = hover ?? external ?? pinned;
  const own = hover ?? pinned;
  const base = height ?? HEIGHT[size];
  const H = Math.max(base, hh);

  useEffect(() => { onActive?.(own, pinned !== null && own === pinned); }, [own, pinned, onActive]);
  useEffect(() => { setPinned(p => (p !== null && p >= n ? null : p)); setHover(null); }, [n]);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setW(Math.round(r.width));
    setHh(Math.round(r.height));
    const ro = new ResizeObserver(([e]) => { setW(Math.round(e.contentRect.width)); setHh(Math.round(e.contentRect.height)); });
    ro.observe(el);
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { setInView(true); io.disconnect(); } }, { threshold: 0.12 });
    io.observe(el);
    return () => { ro.disconnect(); io.disconnect(); };
  }, []);

  const st: St = {
    active,
    hover: i => { if (interactive) setHover(i); },
    pin: i => { if (interactive) setPinned(p => (p === i ? null : i)); },
    inView
  };

  const onKey = (e: KeyboardEvent) => {
    const cur = pinned ?? hover;
    let next: number | null | undefined;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = cur === null ? 0 : Math.min(n - 1, cur + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = cur === null ? n - 1 : Math.max(0, cur - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    else if (e.key === 'Escape') next = null;
    if (next === undefined) return;
    e.preventDefault();
    setHover(null);
    setPinned(next);
  };

  const on = active !== null && active < n && w > 0;
  const a = on ? anchor(active, w, H) : null;
  if (a) last.current = a;
  const p = a ?? last.current;
  const below = p !== null && p.y < 118;
  const tipX = p ? Math.min(Math.max(p.x, 104), Math.max(104, w - 104)) : 0;

  return (
    <div className={`viz viz--${size}${inView ? ' is-in' : ''}${active !== null ? ' has-active' : ''}${className ? ` ${className}` : ''}`}>
      <div
        ref={host}
        className={`viz__host${interactive ? '' : ' viz__host--static'}`}
        style={{ minHeight: base }}
        tabIndex={interactive ? 0 : -1}
        role={interactive ? 'group' : 'img'}
        aria-label={interactive ? `${label}. Arrow keys step through, Escape clears.` : label}
        onKeyDown={interactive ? onKey : undefined}
        onMouseLeave={() => setHover(null)}
      >
        {w > 0 && (
          <svg className="viz__svg" width={w} height={H} viewBox={`0 0 ${w} ${H}`} aria-hidden="true">
            {render(w, H, st)}
          </svg>
        )}
        {children}
        {tooltip && (
          <div className={`tip${a ? ' is-on' : ''}${below ? ' tip--below' : ''}`} style={p ? { left: tipX, top: p.y } : undefined} aria-hidden="true">
            {on ? tooltip(active) : null}
          </div>
        )}
      </div>
      <div className="sr-only">{table}</div>
      {interactive && on && <span className="sr-only" aria-live="polite">{names[active]}</span>}
    </div>
  );
}

/** Item state class: lit, dimmed (another item lit) or neutral. */
export const itemCls = (i: number, active: number | null) => (active === null ? '' : i === active ? ' is-active' : ' is-dim');

export function niceTicks(min: number, max: number, count = 4): number[] {
  if (max === min) return [min];
  const raw = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.floor(min / step + 1e-9) * step; v <= max + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-6 ? 0 : v);
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

/** Smooth path through points (monotone-ish Catmull-Rom), never overshooting badly between days. */
export function smooth(pts: Point[]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M${pts[0].x},${pts[0].y}`;
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] ?? p2;
    const t = 0.18;
    const c1 = { x: p1.x + (p2.x - p0.x) * t, y: p1.y + (p2.y - p0.y) * t };
    const c2 = { x: p2.x - (p3.x - p1.x) * t, y: p2.y - (p3.y - p1.y) * t };
    const lo = Math.min(p1.y, p2.y), hi = Math.max(p1.y, p2.y);
    c1.y = Math.min(Math.max(c1.y, lo), hi);
    c2.y = Math.min(Math.max(c2.y, lo), hi);
    d += ` C${c1.x},${c1.y} ${c2.x},${c2.y} ${p2.x},${p2.y}`;
  }
  return d;
}

export function DataTable({ head, rows }: { head: string[]; rows: Array<Array<ReactNode>> }) {
  return (
    <table className="table">
      <thead><tr>{head.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => (j === 0 ? <th key={j} scope="row">{c}</th> : <td key={j}>{c}</td>))}</tr>)}</tbody>
    </table>
  );
}

// ---------- Cards ----------

export type Row = { label: ReactNode; value: ReactNode; tone?: 'good' | 'bad' | 'muted' | 'accent'; swatch?: string };

/** Glass card that glides to the lit item. */
export function Tip({ title, sub, rows }: { title: ReactNode; sub?: ReactNode; rows: Row[] }) {
  return (
    <>
      <p className="tip__title">{title}</p>
      {sub && <p className="tip__sub">{sub}</p>}
      <dl className="tip__rows">
        {rows.map((r, i) => (
          <div key={i}><dt>{r.swatch && <i style={{ background: r.swatch }} />}{r.label}</dt><dd className={r.tone ? `tone-${r.tone}` : undefined}>{r.value}</dd></div>
        ))}
      </dl>
    </>
  );
}

/** Side panel with everything related to the lit item. */
export function Inspector({ title, sub, rows, note, pinned, empty, children }: {
  title: ReactNode; sub?: ReactNode; rows?: Row[]; note?: ReactNode; pinned?: boolean; empty?: ReactNode; children?: ReactNode;
}) {
  return (
    <aside className="inspector" aria-live="polite">
      <div className="inspector__head">
        <h3 className="inspector__title">{title}</h3>
        {pinned && <span className="pin">Pinned</span>}
      </div>
      {sub && <p className="inspector__sub">{sub}</p>}
      {rows && rows.length > 0 ? (
        <dl className="inspector__rows">
          {rows.map((r, i) => (
            <div key={i} style={{ ['--i' as string]: i }}>
              <dt>{r.swatch && <i style={{ background: r.swatch }} />}{r.label}</dt>
              <dd className={r.tone ? `tone-${r.tone}` : undefined}>{r.value}</dd>
            </div>
          ))}
        </dl>
      ) : empty}
      {children}
      {note && <p className="inspector__note">{note}</p>}
    </aside>
  );
}

export function Hint() {
  return <p className="hint">Hover to compare, click to pin, arrow keys to step through.</p>;
}
