import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, GRAIN_LABEL, type PnlReport, type PnlTrend, type ReportModel, type ReportStatus, type TrendMonth } from './api';
import { BarChart, Donut, StackBars, RankBars, Waterfall, type ColumnItem, type RankItem, type RingSegment, type Step } from './viz/charts';
import { Hint, Inspector, Tip, type Row } from './viz/core';
import { P } from './viz/palette';
import { addDays, inr, istToday, monthLabel, NA, num, pct, rangeLabel, shortDate } from './format';
import { Band, type ShellProps } from './Shell';

/**
 * Director P&L, light and finance-clean. Every figure is for the days covered by imported retail files,
 * with ad spend for exactly those days. COGS-derived: only rendered for the Director; its endpoints refuse everyone else.
 */

const STATUS: Record<ReportStatus, { label: string; color: string }> = {
  SCALE: { label: 'Scale', color: P.ink }, MAINTAIN: { label: 'Maintain', color: P.slate }, OPTIMISE: { label: 'Optimise', color: P.steel },
  REDUCE: { label: 'Reduce', color: P.accent }, PAUSE: { label: 'Pause', color: P.loss }, INSUFFICIENT_DATA: { label: 'Too little data', color: P.fog },
  NO_COST_DATA: { label: 'No cost', color: P.haze }, NO_SALES: { label: 'No sales', color: P.loss }
};
const GOOD = P.gain, BAD = P.loss, BLUE = P.slate, ORANGE = P.accent;
const money = (n: number | null) => (n === null ? NA : inr(n));
const signed = (n: number | null) => (n === null ? NA : `${n < 0 ? '−' : ''}${inr(Math.abs(n))}`);
const tone = (n: number | null) => (n === null ? '' : n < 0 ? 'neg' : 'pos');
type Own = { i: number | null; pinned: boolean };

export function PnlPage({ shell }: { shell: ShellProps }) {
  const today = istToday();
  const trend = useQuery({ queryKey: ['pnl-trend'], queryFn: () => api<PnlTrend>('/pnl/trend?months=12') });
  const [choice, setChoice] = useState<string | null>(null); // a period option value or 'custom'
  const [custom, setCustom] = useState({ from: addDays(today, -30), to: addDays(today, -1) });

  const months = trend.data?.months ?? [];
  const periods = useMemo(() => periodOptions(months, trend.data?.reports ?? [], today), [months, trend.data?.reports, today]);
  // Default: the latest month that has any imported retail data, else the latest long report, else the latest month.
  const fallback = [...months].reverse().find(m => m.retailDays > 0)?.month
    ?? periods.find(p => p.group === 'Imported reports')?.value ?? months.at(-1)?.month ?? null;
  const selected = choice ?? fallback;
  const period = periods.find(p => p.value === selected);
  const range = selected === 'custom' ? custom : period ? { from: period.from, to: period.to } : null;
  const customInvalid = selected === 'custom' && (!custom.from || !custom.to || custom.from > custom.to);

  const report = useQuery({
    queryKey: ['pnl-report', range?.from, range?.to],
    queryFn: () => api<PnlReport>(`/pnl/report?from=${range!.from}&to=${range!.to}`),
    enabled: !!range && !customInvalid,
    placeholderData: keepPreviousData
  });

  return (
    <div className="page">
      <Band shell={shell}>
        <label className="select">
          <span className="sr-only">Period</span>
          <select value={selected ?? ''} onChange={e => setChoice(e.target.value)} disabled={!months.length}>
            {GROUPS.map(g => {
              const opts = periods.filter(p => p.group === g);
              return opts.length ? <optgroup key={g} label={g}>{opts.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}</optgroup> : null;
            })}
            <option value="custom">Custom range</option>
          </select>
        </label>
        {selected === 'custom' && (
          <span className="dates">
            <input type="date" aria-label="From" value={custom.from} max={addDays(today, -1)} onChange={e => setCustom(c => ({ ...c, from: e.target.value }))} />
            <input type="date" aria-label="To" value={custom.to} max={addDays(today, -1)} onChange={e => setCustom(c => ({ ...c, to: e.target.value }))} />
          </span>
        )}
      </Band>

      <main className="content" aria-busy={report.isFetching}>
        {customInvalid && <p className="notice">Choose a start date on or before the end date.</p>}
        {(trend.isError || report.isError) && <p className="notice notice--error" role="alert">{((trend.error ?? report.error) as Error).message}</p>}
        {report.isPending && !report.data
          ? <div className="skeleton" aria-hidden="true"><div className="sk sk--head" /><div className="sk sk--stage" /><div className="sk sk--tray" /></div>
          : report.data && <PnlBody r={report.data} months={months} label={selected === 'custom' ? rangeLabel(custom.from, custom.to) : period?.heading ?? ''} onUpload={shell.onUpload} />}
      </main>
    </div>
  );
}

const mLabel = (ym: string) => { const [y, m] = ym.split('-'); return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]} ${y.slice(2)}`; };
const coverageLine = (d: TrendMonth) => d.retailDays === 0
  ? (d.insideReports.length ? 'Only inside a longer report (quarter or year to date): upload this month’s Monthly report' : 'No retail data imported')
  : d.retailDays < d.daysInMonth ? `Retail data for ${d.retailDays} of ${d.daysInMonth} days` : 'Whole month imported';
const partialMonth = (d: TrendMonth) => d.retailDays < d.daysInMonth || !d.adComplete;

function PnlBody({ r, months, label, onUpload }: { r: PnlReport; months: TrendMonth[]; label: string; onUpload: () => void }) {
  const [pnlOwn, setPnlOwn] = useState<Own>({ i: null, pinned: false });
  const [salesOwn, setSalesOwn] = useState<Own>({ i: null, pinned: false });
  const onPnl = useCallback((i: number | null, pinned: boolean) => setPnlOwn({ i, pinned }), []);
  const onSales = useCallback((i: number | null, pinned: boolean) => setSalesOwn({ i, pinned }), []);
  const month = pnlOwn.i ?? salesOwn.i;
  const monthPinned = pnlOwn.i !== null ? pnlOwn.pinned : salesOwn.pinned;

  const pnlItems = useMemo<ColumnItem[]>(() => months.map(m => ({ key: m.month, label: mLabel(m.month), value: m.pnl, color: (m.pnl ?? 0) >= 0 ? GOOD : BAD, partial: partialMonth(m) })), [months]);
  const cats = useMemo(() => months.map(m => mLabel(m.month)), [months]);
  const revenue = useMemo(() => months.map(m => m.revenue), [months]);
  const adSales = useMemo(() => months.map(m => (m.revenue === null || m.adSource === 'statement' ? null : m.adSalesCovered)), [months]);
  const salesPartial = useMemo(() => months.map(m => m.retailDays < m.daysInMonth), [months]);
  const hasPnl = months.some(m => m.pnl !== null), hasSales = months.some(m => m.revenue !== null);
  const withPnl = months.filter(m => m.pnl !== null);
  const profitable = withPnl.filter(m => m.pnl! >= 0).length;

  return (
    <>
      <StatementHeader r={r} label={label} onUpload={onUpload} />
      <SummaryTiles r={r} />
      <WhereItGoes r={r} />

      <section className="card card--stage" aria-label="Monthly P&L">
        <div className="stage__chart">
          <header className="card__head">
            <div>
              <h2 className="card__title">Net profit after ads, by month</h2>
              <p className="card__take">{withPnl.length ? <><b>{profitable} of {withPnl.length}</b> months with data made a profit.</> : 'Upload each month’s report to build the trend.'}</p>
            </div>
            <p className="legend-line"><i style={{ background: GOOD }} />Profit <i style={{ background: BAD }} />Loss <i className="legend-line__ghost" />Part of month</p>
          </header>
          {hasPnl
            ? <BarChart size="lg" label="Net profit or loss by month" items={pnlItems} format={v => signed(v)} onActive={onPnl} external={salesOwn.i}
              tooltip={i => { const m = months[i]; return <Tip title={monthLabel(m.month, true)} sub={coverageLine(m)} rows={m.pnl === null ? [{ label: 'P&L', value: 'No retail data' }] : [{ label: m.pnl >= 0 ? 'Profit' : 'Loss', value: inr(Math.abs(m.pnl)), tone: m.pnl >= 0 ? 'good' : 'bad' }, { label: 'Margin', value: pct(m.margin) }, { label: 'Sales', value: inr(m.revenue) }]} />; }} />
            : <EmptyTrend onUpload={onUpload} />}
          {hasPnl && <Hint />}
        </div>
        <MonthInspector months={months} index={month} pinned={monthPinned} />
      </section>

      <section className="grid">
        <article className="card">
          <header className="card__head">
            <div>
              <h2 className="card__title">Sales trend</h2>
              <p className="card__take">Each bar is total sales: orange is the part that came from ads, grey is the rest. The figure below is the share from ads.</p>
            </div>
          </header>
          {hasSales
            ? <StackBars size="md" label="Total sales with ad sales inside, by month" categories={cats} outer={revenue} inner={adSales} partial={salesPartial}
              outerName="Total sales" innerName="Ad sales" restName="Other sales" ratioName="From ads" format={v => inr(v)} ratioFormat={v => pct(v, 0)} onActive={onSales} external={pnlOwn.i}
              tooltip={i => { const m = months[i]; return <Tip title={monthLabel(m.month, true)} rows={[{ label: 'Total sales', value: inr(m.revenue) }, { label: 'Ad sales', value: m.adSource === 'statement' ? 'Not known' : inr(m.adSalesCovered), swatch: ORANGE }, { label: 'TACoS', value: pct(m.tacos) }]} />; }} />
            : <EmptyTrend onUpload={onUpload} />}
        </article>
        <Categories r={r} />
      </section>

      <TopModels models={r.models} />
      <LossMakers models={r.models} />
      <AllModels models={r.models} period={r.period} />
    </>
  );
}

function PanelHead({ title, note, take }: { title: string; note?: string; take?: ReactNode }) {
  return (
    <header className="card__head">
      <div><h2 className="card__title">{title}</h2>{take && <p className="card__take">{take}</p>}</div>
      {note && <p className="card__note">{note}</p>}
    </header>
  );
}

function EmptyTrend({ onUpload }: { onUpload: () => void }) {
  return (
    <div className="empty-chart">
      <p>The trend needs each month’s own report. In Vendor Central, download the Sales report with Reporting Range = Monthly for each month (a year-to-date or quarterly file can’t be split into months).</p>
      <button type="button" className="link-accent" onClick={onUpload}>Upload retail data</button>
    </div>
  );
}

/** The bottom line first, the way a finance statement opens. */
function StatementHeader({ r, label, onUpload }: { r: PnlReport; label: string; onUpload: () => void }) {
  const c = r.coverage, s = r.summary;
  const days = c.segments.length ? c.segments.map(x => `${rangeLabel(x.from, x.to)} (${GRAIN_LABEL[x.grain].toLowerCase()})`).join(', ') : null;
  return (
    <header className="statement">
      <div className="statement__main">
        <p className="statement__period">Profit and loss, {label}</p>
        {days ? (
          <>
            <p className={`statement__figure ${s.pnl >= 0 ? 'tone-good' : 'tone-bad'}`}>{s.pnl < 0 ? '−' : ''}{inr(Math.abs(s.pnl), { compact: false })}</p>
            <p className="statement__line">
              <span className={`chip-tone chip-tone--${s.pnl >= 0 ? 'good' : 'bad'}`}>{s.pnl >= 0 ? 'Profit' : 'Loss'} after ads</span>
              <span className="chip-tone">{pct(s.margin)} margin</span>
              {s.lossModels > 0 && <span className="chip-tone chip-tone--bad">{s.lossModels} models lost money</span>}
            </p>
            <p className="statement__basis">Based on retail sales for {days}{c.retailDays < c.totalDays ? ` (${c.retailDays} of ${c.totalDays} days)` : ''} and the ad spend on those same days.</p>
          </>
        ) : (
          <>
            <p className="statement__figure">No retail data yet</p>
            <p className="statement__basis">P&L needs a retail sales report whose dates fall inside this period (for a month: that month’s Monthly report). <button type="button" className="link-accent" onClick={onUpload}>Upload retail data</button></p>
          </>
        )}
        {r.notes.length > 0 && <ul className="statement__notes">{r.notes.map(n => <li key={n}>{n}</li>)}</ul>}
      </div>
    </header>
  );
}

function SummaryTiles({ r }: { r: PnlReport }) {
  const s = r.summary;
  const items: Array<{ label: string; value: string; cls?: string; hint?: string }> = [
    { label: 'Sales', value: inr(s.revenue), hint: 'incl. GST' },
    { label: 'Units', value: num(s.units), hint: `${num(s.returns)} returned` },
    { label: 'Ad spend', value: inr(s.adSpend), hint: s.adSpendFromStatements > 0 ? `${inr(s.adSpendFromStatements)} from statements` : `ACOS ${pct(s.acos)}` },
    { label: 'TACoS', value: pct(s.tacos), hint: 'ad spend ÷ sales' },
    { label: 'Product cost', value: inr(s.cogs) },
    { label: 'Net P&L', value: signed(s.pnl), cls: tone(s.pnl) },
    { label: 'Margin', value: pct(s.margin), cls: tone(s.margin) },
    { label: 'Loss-making models', value: num(s.lossModels), cls: s.lossModels ? 'neg' : undefined }
  ];
  return (
    <section className="tray tray--flat" aria-label="P&L summary">
      {items.map(k => (
        <div className="kpi" key={k.label}>
          <span className="kpi__label">{k.label}</span>
          <span className={`kpi__value${k.cls ? ` val--${k.cls}` : ''}`}>{k.value}</span>
          <span className="kpi__meta">{k.hint && <span className="kpi__hint">{k.hint}</span>}</span>
        </div>
      ))}
    </section>
  );
}

/** Where each ₹100 of sales goes: a waterfall beside the income statement it is drawn from. */
function WhereItGoes({ r }: { r: PnlReport }) {
  const [own, setOwn] = useState<Own>({ i: null, pinned: false });
  const [rowHover, setRowHover] = useState<number | null>(null);
  const onOwn = useCallback((i: number | null, pinned: boolean) => setOwn({ i, pinned }), []);
  const s = r.summary;
  const sales = s.revenue - s.revenueWithoutCost;
  const lines = useMemo(() => {
    if (sales <= 0) return null;
    const gst = sales - sales / 1.18;
    const per = (x: number) => (x / sales) * 100;
    return [
      { key: 'sales', label: 'Sales (incl. GST)', amount: sales, kind: 'start' as const, color: P.ink },
      { key: 'gst', label: 'GST', amount: gst, kind: 'minus' as const, color: P.fog },
      { key: 'commission', label: 'Amazon commission', amount: s.commission, kind: 'minus' as const, color: P.mist },
      { key: 'cogs', label: 'Product cost', amount: s.cogs, kind: 'minus' as const, color: BLUE },
      { key: 'logistics', label: 'Logistics', amount: s.logistics, kind: 'minus' as const, color: P.steel },
      { key: 'ads', label: 'Advertising', amount: s.adSpendInPnl, kind: 'minus' as const, color: ORANGE },
      { key: 'net', label: s.pnl >= 0 ? 'Profit' : 'Loss', amount: s.pnl, kind: 'result' as const, color: s.pnl >= 0 ? GOOD : BAD }
    ].map(l => ({ ...l, per: per(l.amount) }));
  }, [s, sales]);
  if (!lines) return <section className="card"><PanelHead title="Where each ₹100 of sales goes" /><p className="empty">Needs retail data with product costs.</p></section>;

  const steps: Step[] = lines.map(l => ({ key: l.key, label: l.kind === 'start' ? 'Sales' : l.label.replace('Amazon ', ''), value: l.per, kind: l.kind, color: l.color }));
  const active = rowHover ?? own.i;
  const biggest = [...lines].filter(l => l.kind === 'minus').sort((a, b) => b.per - a.per)[0];
  const net = lines[lines.length - 1];

  return (
    <section className="card card--waterfall" aria-label="Where each ₹100 of sales goes">
      <PanelHead title="Where each ₹100 of sales goes"
        take={<>Of every ₹100 a customer pays, <b>₹{biggest.per.toFixed(1)}</b> goes to {biggest.label.toLowerCase()} and <b className={net.per >= 0 ? 'tone-good' : 'tone-bad'}>₹{Math.abs(net.per).toFixed(1)}</b> is left as {net.per >= 0 ? 'profit' : 'loss'}.</>}
        note="Products with a cost only, so the parts add up to ₹100" />
      <div className="waterfall">
        <Waterfall size="lg" label="Waterfall from ₹100 of sales to net profit" steps={steps} external={rowHover} onActive={onOwn}
          format={st => (st.kind === 'minus' ? `−₹${st.value.toFixed(1)}` : `${st.value < 0 ? '−' : ''}₹${Math.abs(st.value).toFixed(1)}`)}
          tooltip={i => <Tip title={lines[i].label} rows={[{ label: 'Per ₹100 of sales', value: `₹${Math.abs(lines[i].per).toFixed(1)}` }, { label: 'For the period', value: signed(lines[i].kind === 'minus' ? -lines[i].amount : lines[i].amount) }]} />} />
        <table className="statement-table">
          <thead><tr><th scope="col">Line</th><th scope="col" className="r">For the period</th><th scope="col" className="r">Per ₹100</th></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.key} className={`${l.kind === 'result' ? 'is-total' : ''}${active === i ? ' is-on' : ''}`} onMouseEnter={() => setRowHover(i)} onMouseLeave={() => setRowHover(null)}>
                <th scope="row"><i style={{ background: l.color }} aria-hidden="true" />{l.label}</th>
                <td className={`r${l.kind === 'result' ? ` val--${tone(l.amount)}` : ''}`}>{l.kind === 'minus' ? `−${inr(l.amount)}` : signed(l.amount)}</td>
                <td className={`r${l.kind === 'result' ? ` val--${tone(l.amount)}` : ''}`}>{l.kind === 'minus' ? '−' : l.per < 0 ? '−' : ''}₹{Math.abs(l.per).toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Everything about the lit month, or a summary of the year when nothing is lit. */
function MonthInspector({ months, index, pinned }: { months: TrendMonth[]; index: number | null; pinned: boolean }) {
  const d = index !== null ? months[index] : null;
  if (!d) {
    const withPnl = months.filter(m => m.pnl !== null);
    const best = [...withPnl].sort((a, b) => b.pnl! - a.pnl!)[0], worst = [...withPnl].sort((a, b) => a.pnl! - b.pnl!)[0];
    const total = withPnl.reduce((t, m) => t + m.pnl!, 0);
    const rows: Row[] = [];
    if (withPnl.length) rows.push({ label: 'Total over these months', value: signed(total), tone: total >= 0 ? 'good' : 'bad' });
    if (best) rows.push({ label: 'Best month', value: <>{monthLabel(best.month)}<small> {signed(best.pnl)}</small></>, tone: best.pnl! >= 0 ? 'good' : 'bad' });
    if (worst && worst !== best) rows.push({ label: 'Weakest month', value: <>{monthLabel(worst.month)}<small> {signed(worst.pnl)}</small></>, tone: worst.pnl! >= 0 ? 'good' : 'bad' });
    rows.push({ label: 'Months with P&L', value: `${withPnl.length} of ${months.length}` });
    return <Inspector title="Last 12 months" sub="Hover or click a month in either chart" rows={rows} />;
  }
  const billed = d.adSource === 'statement' ? ' (billed)' : '';
  const rows: Row[] = d.pnl === null
    ? [{ label: 'Ad spend in month', value: `${inr(d.adSpendMonth)}${billed}` }, { label: 'Ad sales in month', value: d.adSalesMonth === null ? 'Not known' : inr(d.adSalesMonth) }]
    : [
      { label: d.pnl >= 0 ? 'Profit' : 'Loss', value: inr(Math.abs(d.pnl), { compact: false }), tone: d.pnl >= 0 ? 'good' : 'bad' },
      { label: 'Margin', value: pct(d.margin), tone: (d.margin ?? 0) >= 0 ? 'good' : 'bad' },
      { label: 'Sales', value: inr(d.revenue, { compact: false }) },
      { label: 'Units', value: num(d.units) },
      { label: 'Ad spend', value: `${inr(d.adSpendCovered)}${billed}` },
      { label: 'Ad sales', value: d.adSource === 'statement' ? 'Not known' : inr(d.adSalesCovered), swatch: ORANGE },
      { label: 'TACoS', value: pct(d.tacos) }
    ];
  return (
    <Inspector pinned={pinned} title={monthLabel(d.month, true)} sub={coverageLine(d)} rows={rows}
      note={d.pnl !== null && !d.adComplete ? 'Ad data is incomplete for this month, so the P&L is overstated.' : d.adSource === 'statement' ? 'Ad spend comes from the billing statement, which has no ad sales.' : undefined} />
  );
}

/** Ordinal palette for categories: Digimore orange first, then blue, graphite and their tints. */
const CAT_COLORS = [P.accent, P.ink, P.slate, P.accentSoft, P.steel, P.mist, P.fog, P.accentDeep];

function Categories({ r }: { r: PnlReport }) {
  const [own, setOwn] = useState<Own>({ i: null, pinned: false });
  const onOwn = useCallback((i: number | null, pinned: boolean) => setOwn({ i, pinned }), []);
  const sorted = useMemo(() => [...r.categories].sort((a, b) => b.revenue - a.revenue), [r.categories]);
  const segments = useMemo<RingSegment[]>(() => {
    const top = sorted.slice(0, 7), rest = sorted.slice(7);
    const segs = top.map((c, i) => ({ key: c.category, label: c.category, value: c.revenue, color: CAT_COLORS[i] }));
    const other = rest.reduce((t, c) => t + c.revenue, 0);
    if (other > 0) segs.push({ key: '__other', label: `${rest.length} more`, value: other, color: CAT_COLORS[7] });
    return segs;
  }, [sorted]);
  const shownSegs = segments.filter(s => s.value > 0);
  const c = own.i !== null ? r.categories.find(x => x.category === shownSegs[own.i!]?.key) : undefined;
  const topModels = c ? r.models.filter(m => m.category === c.category).sort((a, b) => b.revenue - a.revenue).slice(0, 3) : [];
  const lead = sorted[0];

  return (
    <section className="card">
      <PanelHead title="Categories" take={lead ? <>{lead.category} leads with <b>{pct(lead.share, 0)}</b> of sales at a {pct(lead.margin)} margin.</> : undefined} />
      {r.categories.length === 0 ? <p className="empty">No sales in the imported days.</p> : (
        <div className="stack">
          <Donut label="Sales by category" segments={segments} format={v => inr(v)} totalLabel="Sales" onActive={onOwn} />
          {c ? (
            <Inspector pinned={own.pinned} title={c.category} sub={`${pct(c.share, 0)} of sales, ${c.models} models`} rows={[
              { label: 'Sales', value: inr(c.revenue) },
              { label: 'P&L', value: signed(c.pnl), tone: c.pnl < 0 ? 'bad' : 'good' },
              { label: 'Margin', value: pct(c.margin), tone: (c.margin ?? 0) < 0 ? 'bad' : 'good' },
              { label: 'TACoS', value: pct(c.tacos) },
              { label: 'Units', value: num(c.units) },
              { label: 'Losing money', value: c.lossModels ? `${c.lossModels} of ${c.models} models` : 'None', tone: c.lossModels ? 'bad' : undefined },
              ...topModels.map((m, i) => ({ label: i === 0 ? `Biggest: ${m.modelCode}` : m.modelCode, value: <>{inr(m.revenue)}<small> {signed(m.pnl)}</small></>, tone: 'muted' as const }))
            ]} />
          ) : (
            <div className="scroll-x"><table className="table table--compact">
              <thead><tr><th scope="col">Category</th><th scope="col" className="r">Sales</th><th scope="col" className="r">P&L</th><th scope="col" className="r">Margin</th></tr></thead>
              <tbody>
                {sorted.slice(0, 8).map((x, i) => (
                  <tr key={x.category}>
                    <th scope="row" className="truncate"><i className="swatch" style={{ background: CAT_COLORS[Math.min(i, 7)] }} aria-hidden="true" />{x.category}</th>
                    <td className="r">{inr(x.revenue)}</td>
                    <td className={`r val--${tone(x.pnl)}`}>{signed(x.pnl)}</td>
                    <td className={`r val--${tone(x.margin)}`}>{pct(x.margin)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </div>
      )}
    </section>
  );
}

function TopModels({ models }: { models: ReportModel[] }) {
  const top = models.filter(m => m.revenue > 0).slice(0, 10);
  const items = useMemo<RankItem[]>(() => top.map(m => ({ key: m.modelCode, label: m.modelCode, value: m.revenue, color: BLUE, sub: `${signed(m.pnl)}  ${pct(m.margin)}`, subTone: (m.pnl ?? 0) < 0 ? 'bad' : 'good' })), [models]); // eslint-disable-line react-hooks/exhaustive-deps
  const share = top.reduce((t, m) => t + m.revenue, 0) / Math.max(1, models.reduce((t, m) => t + m.revenue, 0));
  return (
    <section className="card">
      <PanelHead title="Top 10 models by sales" take={top.length ? <>These ten bring in <b>{pct(share, 0)}</b> of sales. Next to each bar: P&L after ads and margin.</> : undefined} />
      {top.length === 0 ? <p className="empty">No sales in the imported days.</p> : (
        <RankBars size="lg" label="Top 10 models by sales" items={items} format={v => inr(v)}
          tooltip={i => { const m = top[i]; return <Tip title={m.modelCode} sub={m.category} rows={[{ label: 'Sales', value: inr(m.revenue) }, { label: 'P&L', value: signed(m.pnl), tone: (m.pnl ?? 0) < 0 ? 'bad' : 'good' }, { label: 'Margin', value: pct(m.margin) }, { label: 'Units', value: num(m.units) }, { label: 'ACOS', value: pct(m.acos) }]} />; }} />
      )}
    </section>
  );
}

const GROUPS = ['Months', 'Quarters', 'Year', 'Imported reports'] as const;
type PeriodOption = { group: (typeof GROUPS)[number]; value: string; label: string; heading: string; from: string; to: string };

/** Months, calendar quarters and the year to date over the trend window, plus every quarter / year / custom report imported. */
function periodOptions(months: TrendMonth[], reports: PnlTrend['reports'], today: string): PeriodOption[] {
  const out: PeriodOption[] = [...months].reverse().map(m => ({
    group: 'Months', value: m.month, from: m.from, to: m.to, heading: monthLabel(m.month, true),
    label: `${monthLabel(m.month)}${m.retailDays ? (m.retailDays < m.daysInMonth ? ` (${m.retailDays} of ${m.daysInMonth} days)` : '') : m.insideReports.length ? ' (only in a longer report)' : ' (no retail data)'}`
  }));
  const quarters = new Map<string, { from: string; to: string }>();
  for (const m of months) {
    const [y, mo] = m.month.split('-').map(Number);
    const q = Math.floor((mo - 1) / 3);
    const from = `${y}-${String(q * 3 + 1).padStart(2, '0')}-01`;
    const end = new Date(Date.UTC(y, q * 3 + 3, 0)).toISOString().slice(0, 10);
    quarters.set(`Q${q + 1} ${y}`, { from, to: end < today ? end : addDays(today, -1) });
  }
  for (const [label, r] of [...quarters].reverse()) out.push({ group: 'Quarters', value: `q:${r.from}`, label, heading: label, ...r });
  const y = today.slice(0, 4);
  out.push({ group: 'Year', value: `y:${y}`, label: `${y} to date`, heading: `1 Jan – ${shortDate(addDays(today, -1))} ${y}`, from: `${y}-01-01`, to: addDays(today, -1) });
  for (const r of [...reports].reverse()) {
    const label = `${GRAIN_LABEL[r.grain]}: ${rangeLabel(r.from, r.to)} ${r.to.slice(0, 4)}`;
    out.push({ group: 'Imported reports', value: `r:${r.id}`, label, heading: `${rangeLabel(r.from, r.to)} ${r.to.slice(0, 4)}`, from: r.from, to: r.to });
  }
  return out;
}

function why(m: ReportModel): { text: string; action: string } {
  if (m.lossReason === 'no_sales') return { text: `${inr(m.adSpend)} of ads, no units sold`, action: 'Pause the ads' };
  if (m.lossReason === 'before_ads') return { text: `Loses ${inr(-(m.preAdPerUnit ?? 0))} a unit before any advertising`, action: 'Fix price or cost' };
  // ACOS is unknown when part of the spend is billed (statement) spend: compare per unit instead.
  if (m.acos === null && m.adSpendPerUnit !== null && m.preAdPerUnit !== null) {
    return { text: `Ads cost ${inr(m.adSpendPerUnit)} a unit against ${inr(m.preAdPerUnit)} earned before ads`, action: 'Cut ad spend' };
  }
  return { text: `ACOS ${pct(m.acos)} against a break-even of ${pct(m.breakEvenAcos)}`, action: m.adSpend > 0 ? 'Cut ad spend' : 'Review' };
}

function LossMakers({ models }: { models: ReportModel[] }) {
  const [all, setAll] = useState(false);
  const losing = models.filter(m => (m.pnl ?? 0) < 0).sort((a, b) => (a.pnl ?? 0) - (b.pnl ?? 0));
  const shown = all ? losing : losing.slice(0, 12);
  const total = losing.reduce((s, m) => s + (m.pnl ?? 0), 0);
  return (
    <section className="card">
      <PanelHead title="Loss-making models" note={losing.length ? `${losing.length} models, ${signed(total)} in total` : undefined} />
      {losing.length === 0 ? <p className="empty">No model lost money in these days.</p> : (
        <>
          <div className="scroll-x">
            <table className="table table--tight">
              <thead><tr><th scope="col">Model</th><th scope="col">Category</th><th scope="col" className="r">Sales</th><th scope="col" className="r">Ad spend</th><th scope="col" className="r">P&L</th><th scope="col" className="r">Margin</th><th scope="col">Why</th><th scope="col">Next step</th></tr></thead>
              <tbody>
                {shown.map(m => {
                  const w = why(m);
                  return (
                    <tr key={m.modelCode}>
                      <th scope="row">{m.modelCode}</th>
                      <td>{m.category}</td>
                      <td className="r">{inr(m.revenue)}</td>
                      <td className="r">{inr(m.adSpend)}</td>
                      <td className="r val--neg">{signed(m.pnl)}</td>
                      <td className="r val--neg">{pct(m.margin)}</td>
                      <td className="wrap">{w.text}</td>
                      <td>{w.action}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {losing.length > 12 && <button type="button" className="inline-link more" onClick={() => setAll(a => !a)}>{all ? 'Show the 12 biggest' : `Show all ${losing.length}`}</button>}
        </>
      )}
    </section>
  );
}

type SortKey = 'modelCode' | 'category' | 'revenue' | 'units' | 'asp' | 'returnRate' | 'adSpend' | 'acos' | 'tacos' | 'cogsPerUnit' | 'pnlPerUnit' | 'pnl' | 'margin' | 'breakEvenAcos';
const COLS: Array<{ key: SortKey; label: string; num?: boolean; fmt: (m: ReportModel) => string; cls?: (m: ReportModel) => string }> = [
  { key: 'modelCode', label: 'Model', fmt: m => m.modelCode },
  { key: 'category', label: 'Category', fmt: m => m.category },
  { key: 'revenue', label: 'Sales', num: true, fmt: m => inr(m.revenue) },
  { key: 'units', label: 'Units', num: true, fmt: m => num(m.units) },
  { key: 'asp', label: 'ASP', num: true, fmt: m => money(m.asp) },
  { key: 'returnRate', label: 'Returns', num: true, fmt: m => pct(m.returnRate, 0) },
  { key: 'adSpend', label: 'Ad spend', num: true, fmt: m => inr(m.adSpend) },
  { key: 'acos', label: 'ACOS', num: true, fmt: m => pct(m.acos), cls: m => (m.acos !== null && m.breakEvenAcos !== null && m.acos > m.breakEvenAcos ? 'val--neg' : '') },
  { key: 'tacos', label: 'TACoS', num: true, fmt: m => pct(m.tacos) },
  { key: 'cogsPerUnit', label: 'Cost/unit', num: true, fmt: m => money(m.cogsPerUnit) },
  { key: 'pnlPerUnit', label: 'P&L/unit', num: true, fmt: m => signed(m.pnlPerUnit), cls: m => `val--${tone(m.pnlPerUnit)}` },
  { key: 'pnl', label: 'P&L', num: true, fmt: m => signed(m.pnl), cls: m => `val--${tone(m.pnl)}` },
  { key: 'margin', label: 'Margin', num: true, fmt: m => pct(m.margin), cls: m => `val--${tone(m.margin)}` },
  { key: 'breakEvenAcos', label: 'Break-even ACOS', num: true, fmt: m => (m.breakEvenAcos !== null && m.breakEvenAcos <= 0 ? 'Loss before ads' : pct(m.breakEvenAcos)) }
];

function AllModels({ models, period }: { models: ReportModel[]; period: { from: string; to: string } }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [onlyLoss, setOnlyLoss] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'revenue', dir: -1 });
  const cats = useMemo(() => [...new Set(models.map(m => m.category))].sort(), [models]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = models.filter(m => (!needle || m.modelCode.toLowerCase().includes(needle) || (m.title ?? '').toLowerCase().includes(needle))
      && (!cat || m.category === cat) && (!onlyLoss || (m.pnl ?? 0) < 0));
    const v = (m: ReportModel) => m[sort.key] as string | number | null;
    return list.sort((a, b) => {
      const x = v(a), y = v(b);
      if (x === null && y === null) return 0;
      if (x === null) return 1; // missing values last, whatever the direction
      if (y === null) return -1;
      return (typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number)) * sort.dir;
    });
  }, [models, q, cat, onlyLoss, sort]);

  function download() {
    const head = [...COLS.map(c => c.label), 'Status'];
    const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const raw = (m: ReportModel) => [m.modelCode, m.category, m.revenue, m.units, m.asp, m.returnRate, m.adSpend, m.acos, m.tacos, m.cogsPerUnit, m.pnlPerUnit, m.pnl, m.margin, m.breakEvenAcos, STATUS[m.status].label]
      .map(x => (x === null ? '' : typeof x === 'number' ? String(Math.round(x * 10000) / 10000) : esc(x)));
    const csv = [head.join(','), ...rows.map(m => raw(m).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' }));
    a.download = `digimore-pnl-${period.from}-to-${period.to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <section className="card">
      <PanelHead title="All models" note={`${rows.length} of ${models.length}`} />
      <div className="table-tools">
        <input type="search" placeholder="Search model or title" aria-label="Search models" value={q} onChange={e => setQ(e.target.value)} />
        <label className="select select--light">
          <span className="sr-only">Category</span>
          <select value={cat} onChange={e => setCat(e.target.value)}>
            <option value="">All categories</option>
            {cats.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="check-inline"><input type="checkbox" checked={onlyLoss} onChange={e => setOnlyLoss(e.target.checked)} /> Loss-making only</label>
        <button type="button" className="btn btn--quiet btn--small" onClick={download} disabled={!rows.length}>Download CSV</button>
      </div>
      <div className="scroll-x scroll-y">
        <table className="table table--tight table--models">
          <thead>
            <tr>
              {COLS.map(c => (
                <th key={c.key} scope="col" className={c.num ? 'r' : undefined} aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                  <button type="button" className="sort" onClick={() => setSort(s => ({ key: c.key, dir: s.key === c.key ? (s.dir === 1 ? -1 : 1) : c.num ? -1 : 1 }))}>
                    {c.label}{sort.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                  </button>
                </th>
              ))}
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(m => (
              <tr key={m.modelCode}>
                {COLS.map((c, i) => i === 0
                  ? <th key={c.key} scope="row" title={m.title ?? undefined}>{c.fmt(m)}</th>
                  : <td key={c.key} className={[c.num ? 'r' : '', c.cls?.(m) ?? ''].join(' ').trim() || undefined}>{c.fmt(m)}</td>)}
                <td><span className="status-pill"><i style={{ background: STATUS[m.status].color }} />{STATUS[m.status].label}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
