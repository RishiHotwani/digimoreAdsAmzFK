import { useCallback, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, type AdKpis, type AttentionItem, type CommandCenter as CC, type GuidanceResponse, type PnlResponse, type ProfitStatus, type Segment, type User } from './api';
import { Sparkline } from './charts';
import { BarChart, Donut, LineChart, PairBars, type ColumnItem, type RingSegment } from './viz/charts';
import { Hint, Inspector, Tip, type Row } from './viz/core';
import { P } from './viz/palette';

const COLOR = { orange: P.accent };
import { Band, Segmented, type ShellProps } from './Shell';
import { addDays, ago, inr, istToday, NA, num, pct, rangeLabel, shortDate, signedPct } from './format';

type AdType = 'SP' | 'SB' | 'SD';
type Preset = 'yesterday' | '7' | '14' | '30' | 'mtd' | 'custom';
type Own = { i: number | null; pinned: boolean };
const NONE: Own = { i: null, pinned: false };
const PRESETS: Array<{ id: Preset; label: string; title: string }> = [
  { id: 'yesterday', label: '1D', title: 'Yesterday' }, { id: '7', label: '7D', title: 'Last 7 days' }, { id: '14', label: '14D', title: 'Last 14 days' },
  { id: '30', label: '30D', title: 'Last 30 days' }, { id: 'mtd', label: 'MTD', title: 'Month to date' }, { id: 'custom', label: 'Custom', title: 'Choose dates' }
];
const AD_NAME = { SP: 'Sponsored Products', SB: 'Sponsored Brands', SD: 'Sponsored Display' } as const;
/** Ad types: Digimore orange, then cool blue and silver so the three never blur together on black. */
const AD_COLOR: Record<AdType, string> = { SP: P.accent, SB: P.slate, SD: P.mist };
const GREEN = P.gain, RED = P.loss, AMBER = P.accent;

function presetRange(p: Preset, today: string): { from: string; to: string } | null {
  const y = addDays(today, -1);
  switch (p) {
    case 'yesterday': return { from: y, to: y };
    case '7': return { from: addDays(today, -7), to: y };
    case '14': return { from: addDays(today, -14), to: y };
    case '30': return { from: addDays(today, -30), to: y };
    case 'mtd': return today.endsWith('-01') ? { from: addDays(today, -1).slice(0, 8) + '01', to: y } : { from: today.slice(0, 8) + '01', to: y };
    default: return null;
  }
}

export function CommandCenter({ shell }: { shell: ShellProps }) {
  const today = istToday();
  const [preset, setPreset] = useState<Preset>('7');
  const [custom, setCustom] = useState(() => presetRange('7', today)!);
  const [adTypes, setAdTypes] = useState<AdType[]>(['SP', 'SB', 'SD']);
  const range = preset === 'custom' ? custom : presetRange(preset, today)!;
  const customInvalid = preset === 'custom' && (!custom.from || !custom.to || custom.from > custom.to);

  const qs = new URLSearchParams({ from: range.from, to: range.to });
  if (adTypes.length < 3) qs.set('adProduct', adTypes.join(','));
  const cc = useQuery({
    queryKey: ['command-center', range.from, range.to, adTypes.join(',')],
    queryFn: () => api<CC>(`/dashboard/command-center?${qs}`),
    enabled: !customInvalid && adTypes.length > 0,
    placeholderData: keepPreviousData
  });
  const toggleAd = (t: AdType) => setAdTypes(cur => (cur.includes(t) ? cur.filter(x => x !== t) : [...cur, t].sort() as AdType[]));

  return (
    <div className="page">
      <Band shell={shell}>
        <Segmented label="Date range" options={PRESETS} value={preset} onChange={setPreset} />
        {preset === 'custom' && (
          <span className="dates">
            <input type="date" aria-label="From" value={custom.from} max={addDays(today, -1)} onChange={e => setCustom(c => ({ ...c, from: e.target.value }))} />
            <input type="date" aria-label="To" value={custom.to} max={addDays(today, -1)} onChange={e => setCustom(c => ({ ...c, to: e.target.value }))} />
          </span>
        )}
        <span className="chips" role="group" aria-label="Ad types">
          {(['SP', 'SB', 'SD'] as AdType[]).map(t => (
            <button key={t} type="button" className="chip" aria-pressed={adTypes.includes(t)} onClick={() => toggleAd(t)} title={AD_NAME[t]}>
              <i style={{ background: AD_COLOR[t] }} aria-hidden="true" />{t}
            </button>
          ))}
        </span>
      </Band>

      <main className="content" aria-busy={cc.isFetching}>
        {customInvalid && <p className="notice">Choose a start date on or before the end date.</p>}
        {adTypes.length === 0 && <p className="notice">Select at least one ad type.</p>}
        {cc.isError && <p className="notice notice--error" role="alert">{(cc.error as Error).message}. The numbers below may be out of date.</p>}
        {cc.isPending && !cc.data ? <Skeleton /> : cc.data && <Dashboard data={cc.data} role={shell.user.role} range={range} onUpload={shell.onUpload} />}
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
function Dashboard({ data, role, range, onUpload }: { data: CC; role: User['role']; range: { from: string; to: string }; onUpload: () => void }) {
  const [spendOwn, setSpendOwn] = useState<Own>(NONE);
  const [acosOwn, setAcosOwn] = useState<Own>(NONE);
  const onSpend = useCallback((i: number | null, pinned: boolean) => setSpendOwn({ i, pinned }), []);
  const onAcos = useCallback((i: number | null, pinned: boolean) => setAcosOwn({ i, pinned }), []);
  const [statDay, setStatDay] = useState<number | null>(null);
  const day = spendOwn.i ?? acosOwn.i ?? statDay;
  const dayPinned = spendOwn.i !== null ? spendOwn.pinned : acosOwn.pinned;

  const d = data.daily;
  const categories = useMemo(() => d.map(x => shortDate(x.date)), [d]);
  const outer = useMemo(() => d.map(x => x.sales), [d]);
  const inner = useMemo(() => d.map(x => x.spend), [d]);
  const partial = useMemo(() => d.map(x => x.maturing), [d]);
  const acos = useMemo(() => d.map(x => x.acos), [d]);
  const maturingFrom = d.findIndex(x => x.maturing);

  const k = data.kpis.current.ad;
  const settled = d.filter(x => !x.maturing && x.acos !== null);
  const overDays = settled.filter(x => x.acos! > data.targetAcos).length;
  const best = settled.length ? settled.reduce((a, b) => (b.acos! < a.acos! ? b : a)) : null;
  const worst = settled.length ? settled.reduce((a, b) => (b.acos! > a.acos! ? b : a)) : null;
  const acosOver = k.acos !== null && k.acos > data.targetAcos;
  const meter = k.acos === null ? 0 : Math.min(1, k.acos / (data.targetAcos * 2));

  return (
    <>
      <section className="hero">
        <div className="hero__glow" aria-hidden="true" />
        <Briefing data={data} />
        <DataHealth data={data} onUpload={onUpload} />
      </section>

      <section className="stage" aria-label="Spend and ad sales">
        <div className="stage__chart">
          <header className="chart-head">
            <div>
              <h2 className="chart-head__title">Spend and ad sales</h2>
              <p className="chart-head__take">
                Every ₹1 of ads brought back <b>{k.roas === null ? NA : `₹${k.roas.toFixed(2)}`}</b> in ad sales.
                {settled.length > 0 && <> {overDays === 0 ? 'No settled day' : <b className={overDays ? 'tone-bad' : undefined}>{overDays} of {settled.length} settled days</b>} went over the {pct(data.targetAcos, 0)} ACOS target.</>}
              </p>
            </div>
          </header>
          <div className="stats">
            <div className="stat">
              <span className="stat__k">Ad sales</span><span className="stat__v">{inr(k.sales)}</span>
              <span className="stat__sub">{inr(k.sales / Math.max(data.period.days, 1))} a day</span>
            </div>
            <div className="stat">
              <span className="stat__k">Ad spend</span><span className="stat__v tone-accent">{inr(k.spend)}</span>
              <span className="stat__sub">{inr(k.spend / Math.max(data.period.days, 1))} a day</span>
            </div>
            <div className="stat">
              <span className="stat__k">ACOS</span><span className={`stat__v ${acosOver ? 'tone-bad' : 'tone-good'}`}>{pct(k.acos)}</span>
              <span className="meter" aria-hidden="true"><i className={acosOver ? 'is-over' : undefined} style={{ width: `${meter * 100}%` }} /><b /></span>
              <span className="stat__sub">{acosOver ? 'Over' : 'Under'} the {pct(data.targetAcos, 0)} target</span>
            </div>
            {best && (
              <button type="button" className="stat stat--day" onMouseEnter={() => setStatDay(d.indexOf(best))} onMouseLeave={() => setStatDay(null)}
                onFocus={() => setStatDay(d.indexOf(best))} onBlur={() => setStatDay(null)}>
                <span className="stat__k">Best day</span><span className="stat__v tone-good">{shortDate(best.date)}</span>
                <span className="stat__sub">{pct(best.acos, 0)} ACOS, {inr(best.sales)} sales</span>
              </button>
            )}
            {worst && worst !== best && (
              <button type="button" className="stat stat--day" onMouseEnter={() => setStatDay(d.indexOf(worst))} onMouseLeave={() => setStatDay(null)}
                onFocus={() => setStatDay(d.indexOf(worst))} onBlur={() => setStatDay(null)}>
                <span className="stat__k">Worst day</span><span className="stat__v tone-bad">{shortDate(worst.date)}</span>
                <span className="stat__sub">{pct(worst.acos, 0)} ACOS, {inr(worst.spend)} spent</span>
              </button>
            )}
          </div>
          <ul className="key-list">
            <li><span className="key-sw key-sw--sales" aria-hidden="true" />Ad sales</li>
            <li><span className="key-sw key-sw--spend" aria-hidden="true" />Ad spend</li>
            <li><span className="key-sw key-sw--allow" aria-hidden="true" />Spend allowed at {pct(data.targetAcos, 0)} ACOS</li>
            <li><span className="key-sw key-sw--over" aria-hidden="true" />Over the allowance</li>
          </ul>
          <PairBars size="hero" label="Daily ad sales with ad spend inside, against the ACOS target"
            categories={categories} outer={outer} inner={inner} partial={partial} target={data.targetAcos}
            outerName="Ad sales" innerName="Ad spend" ratioName="ACOS" format={v => inr(v)} ratioFormat={v => pct(v, 0)}
            onActive={onSpend} external={acosOwn.i ?? statDay}
            tooltip={i => {
              const x = d[i];
              const over = x.acos !== null && x.acos > data.targetAcos;
              return <Tip title={shortDate(x.date)} sub={x.maturing ? 'Orders still arriving' : undefined} rows={[
                { label: 'Ad sales', value: inr(x.sales) }, { label: 'Ad spend', value: inr(x.spend), swatch: COLOR.orange },
                { label: 'ACOS', value: pct(x.acos), tone: over ? 'bad' : 'good' }, { label: 'ROAS', value: x.roas === null ? NA : `${x.roas.toFixed(2)}×` }
              ]} />;
            }} />
          <div className="chart-foot">
            <Hint />
            {maturingFrom >= 0 && <p className="hint"><span className="key-ghost" aria-hidden="true" />Faded days are still collecting late orders; their ACOS will come down.</p>}
          </div>
        </div>
        <DayInspector data={data} index={day} pinned={dayPinned} />
      </section>

      <KpiTray data={data} day={day} onUpload={onUpload} />

      <section className="grid grid--wide grid--stretch">
        <article className="card card--fill">
          <CardHead title="ACOS by day" take={acosTake(data)} />
          <LineChart size="lg" label="Daily ACOS against target" categories={categories} values={acos} target={data.targetAcos}
            maturingFrom={maturingFrom} format={v => pct(v, 0)} onActive={onAcos} external={spendOwn.i}
            tooltip={i => <Tip title={shortDate(d[i].date)} rows={[
              { label: 'ACOS', value: pct(d[i].acos), tone: d[i].acos !== null && d[i].acos! > data.targetAcos ? 'bad' : 'good' },
              { label: 'Target', value: pct(data.targetAcos, 0) }, { label: 'Spend', value: inr(d[i].spend) }
            ]} />} />
          <p className="legend-line"><i style={{ background: GREEN }} />Within target <i style={{ background: RED }} />Over target <i className="legend-line__plane" />Target line</p>
        </article>
        <Attention data={data} />
      </section>

      <section className="grid">
        <AdTypes data={data} />
        <Profitability role={role} from={range.from} to={range.to} />
      </section>
    </>
  );
}

function acosTake(data: CC) {
  const s = data.daily.filter(x => !x.maturing && x.acos !== null);
  if (!s.length) return 'No settled days in this range yet.';
  const over = s.filter(x => x.acos! > data.targetAcos);
  const worst = [...s].sort((a, b) => b.acos! - a.acos!)[0];
  return over.length === 0 ? `Every settled day stayed within the ${pct(data.targetAcos, 0)} target.`
    : `Over target on ${over.length} of ${s.length} settled days. Highest: ${pct(worst.acos, 0)} on ${shortDate(worst.date)}.`;
}

function CardHead({ title, take, right }: { title: string; take?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <header className="card__head">
      <div><h2 className="card__title">{title}</h2>{take && <p className="card__take">{take}</p>}</div>
      {right}
    </header>
  );
}

function Seg({ s }: { s: Segment }) {
  if ('text' in s) return <>{s.text}</>;
  return <span className={`figure figure--${s.tone ?? 'neutral'}`}>{s.value}</span>;
}

function Briefing({ data }: { data: CC }) {
  return (
    <div className="briefing">
      <p className="eyebrow-date">{rangeLabel(data.period.from, data.period.to)}, compared with {rangeLabel(data.period.compare.from, data.period.compare.to)}</p>
      <h1 className="headline">{data.briefing.headline.map((s, i) => <Seg key={i} s={s} />)}</h1>
      <div className="briefing__lines">
        {data.briefing.lines.map((line, i) => <p key={i}>{line.map((s, j) => <Seg key={j} s={s} />)}</p>)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
const SOURCES: Record<string, { label: string; cadenceH: number }> = {
  reports: { label: 'Performance reports', cadenceH: 24 }, budget_usage: { label: 'Budget pacing', cadenceH: 2 },
  'snapshot:campaigns': { label: 'Campaign settings', cadenceH: 24 }, 'snapshot:adGroups': { label: 'Ad groups', cadenceH: 24 },
  'snapshot:targets': { label: 'Keywords and targets', cadenceH: 24 }, 'snapshot:ads': { label: 'Ads', cadenceH: 24 }
};

/** Data health: how many feeds are fresh, each feed's age against how often it should refresh, retail coverage. */
function DataHealth({ data, onUpload }: { data: CC; onUpload: () => void }) {
  const f = data.freshness;
  const cov = data.kpis.current.business.coverage;
  const rows = f.sources.filter(s => SOURCES[s.source]).map(s => {
    const meta = SOURCES[s.source];
    const ageH = s.last_success_at ? (Date.now() - new Date(s.last_success_at).getTime()) / 3_600_000 : Infinity;
    const state = s.has_error || !s.last_success_at ? 'bad' : ageH > meta.cadenceH * 1.5 ? 'warn' : 'ok';
    return { ...s, meta, ageH, state };
  });
  const ok = rows.filter(r => r.state === 'ok').length;
  const C = 2 * Math.PI * 26;
  const [open, setOpen] = useState(false);
  const summary = ok === rows.length ? 'All feeds are up to date' : `${rows.length - ok} feed${rows.length - ok === 1 ? '' : 's'} need${rows.length - ok === 1 ? 's' : ''} a look`;
  const state = rows.some(r => r.state === 'bad') ? 'bad' : ok === rows.length ? 'ok' : 'warn';
  return (
    <div className={`orb orb--${state}${open ? ' is-open' : ''}`} onMouseLeave={() => setOpen(false)}
      onKeyDown={e => { if (e.key === 'Escape') { setOpen(false); (e.currentTarget.querySelector('button') as HTMLButtonElement | null)?.blur(); } }}>
      <button type="button" className="orb__ring" aria-expanded={open} aria-controls="health-panel" onClick={() => setOpen(o => !o)}
        aria-label={`Data health: ${ok} of ${rows.length} feeds up to date. ${summary}.`}>
        <svg viewBox="0 0 64 64" aria-hidden="true">
          <circle cx="32" cy="32" r="26" className="orb__track" />
          <circle cx="32" cy="32" r="26" className="orb__fill" strokeDasharray={`${(ok / Math.max(rows.length, 1)) * C} ${C}`} />
        </svg>
        <span className="orb__score">{ok}/{rows.length}</span>
      </button>
      <span className="orb__caption" aria-hidden="true">{ok === rows.length ? 'All synced' : 'Data health'}</span>
    <aside id="health-panel" className="health orb__panel" aria-label="Data health">
      <div className="health__top">
        <svg className="health__ring" viewBox="0 0 64 64" aria-hidden="true">
          <circle cx="32" cy="32" r="26" className="health__track" />
          <circle cx="32" cy="32" r="26" className="health__fill" strokeDasharray={`${(ok / Math.max(rows.length, 1)) * C} ${C}`} />
        </svg>
        <div>
          <h2 className="health__title">Data health</h2>
          <p className="health__sum">{summary}. Ad data through <b>{f.latestReportDate ? shortDate(f.latestReportDate) : NA}</b>.</p>
        </div>
        <span className="health__score">{ok}/{rows.length}</span>
      </div>
      <ul className="health__rows">
        {rows.map(r => (
          <li key={r.source}>
            <span className={`dot dot--${r.state}`} aria-hidden="true" />
            <span className="health__name">{r.meta.label}</span>
            <span className={`health__age${r.state === 'bad' ? ' tone-bad' : ''}`}>{r.has_error ? 'Last attempt failed' : ago(r.last_success_at)}</span>
            <span className="health__bar" aria-hidden="true"><span className={`health__barfill health__barfill--${r.state}`} style={{ width: `${Math.min(1, r.ageH / r.meta.cadenceH) * 100}%` }} /></span>
          </li>
        ))}
      </ul>
      <div className="coverage-strip">
        <div className="coverage-strip__head">
          <span>Retail data</span>
          <span className={cov.complete ? undefined : 'tone-warn'}>{cov.coveredDays} of {cov.totalDays} days imported</span>
        </div>
        <div className="coverage-strip__cells" aria-hidden="true">
          {Array.from({ length: Math.min(cov.totalDays, 62) }, (_, i) => <i key={i} className={i < cov.coveredDays ? 'on' : undefined} />)}
        </div>
        {!cov.complete && <button type="button" className="link-accent" onClick={onUpload}>Upload retail data</button>}
      </div>
      {(f.pendingReportJobs > 0 || f.failedReportJobs7d > 0) && (
        <p className="health__jobs">
          {f.pendingReportJobs > 0 && <span className="badge">{f.pendingReportJobs} reports downloading</span>}
          {f.failedReportJobs7d > 0 && <span className="badge badge--bad">{f.failedReportJobs7d} failed in 7 days</span>}
        </p>
      )}
    </aside>
    </div>
  );
}

/** Everything known about the lit day, or the whole period when nothing is lit. */
function DayInspector({ data, index, pinned }: { data: CC; index: number | null; pinned: boolean }) {
  const d = index !== null ? data.daily[index] : null;
  const k: AdKpis = d ?? data.kpis.current.ad;
  const over = k.acos !== null ? k.acos - data.targetAcos : null;
  const rows: Row[] = [
    { label: 'Ad sales', value: inr(k.sales, { compact: false }) },
    { label: 'Ad spend', value: inr(k.spend, { compact: false }), swatch: COLOR.orange },
    { label: 'ACOS', value: <>{pct(k.acos)}<small>{over === null ? '' : over > 0 ? ` +${(over * 100).toFixed(1)} pts` : ' on target'}</small></>, tone: over === null ? undefined : over > 0 ? 'bad' : 'good' },
    { label: 'ROAS', value: k.roas === null ? NA : `${k.roas.toFixed(2)}×` },
    { label: 'Orders', value: num(k.orders) },
    { label: 'Clicks', value: num(k.clicks) },
    { label: 'Cost per click', value: k.cpc === null ? NA : `₹${k.cpc.toFixed(2)}` },
    { label: 'Conversion', value: pct(k.cvr, 2) },
    { label: 'Impressions', value: num(k.impressions) },
    { label: 'Click-through', value: pct(k.ctr, 2) }
  ];
  if (d) rows.push({ label: 'Share of period spend', value: pct(data.kpis.current.ad.spend ? d.spend / data.kpis.current.ad.spend : null, 0), tone: 'muted' });
  return (
    <Inspector pinned={pinned} title={d ? shortDate(d.date) : 'Whole period'}
      sub={d ? (d.maturing ? 'Orders still arriving' : 'Settled day') : rangeLabel(data.period.from, data.period.to)} rows={rows}
      note={d?.maturing ? 'Late orders are still being attributed, so this ACOS will come down.' : !d ? 'Hover or click a day in either chart.' : undefined} />
  );
}

// ---------------------------------------------------------------------------------------------------------------
type KpiDef = {
  key: string; label: string; value: (d: CC) => string; change: (d: CC) => number | null; upIsGood: boolean | null;
  series?: (k: AdKpis) => number | null; fmt?: (v: number) => string; prev?: (d: CC) => number | null; sum?: boolean; hint?: (d: CC) => string | null;
};
const KPIS: KpiDef[] = [
  { key: 'spend', label: 'Ad spend', value: d => inr(d.kpis.current.ad.spend), change: d => d.kpis.change.ad.spend, upIsGood: null, series: k => k.spend, fmt: v => inr(v), prev: d => d.kpis.previous.ad?.spend ?? null, sum: true },
  { key: 'sales', label: 'Ad sales', value: d => inr(d.kpis.current.ad.sales), change: d => d.kpis.change.ad.sales, upIsGood: true, series: k => k.sales, fmt: v => inr(v), prev: d => d.kpis.previous.ad?.sales ?? null, sum: true },
  { key: 'acos', label: 'ACOS', value: d => pct(d.kpis.current.ad.acos), change: d => d.kpis.change.ad.acos, upIsGood: false, series: k => k.acos, fmt: v => pct(v, 0), prev: d => d.kpis.previous.ad?.acos ?? null, hint: d => `Target ${pct(d.targetAcos, 0)}` },
  { key: 'roas', label: 'ROAS', value: d => (d.kpis.current.ad.roas === null ? NA : `${d.kpis.current.ad.roas.toFixed(2)}×`), change: d => d.kpis.change.ad.roas, upIsGood: true, series: k => k.roas, fmt: v => `${v.toFixed(1)}×`, prev: d => d.kpis.previous.ad?.roas ?? null },
  { key: 'orders', label: 'Ad orders', value: d => num(d.kpis.current.ad.orders), change: d => d.kpis.change.ad.orders, upIsGood: true, series: k => k.orders, fmt: v => num(v), prev: d => d.kpis.previous.ad?.orders ?? null, sum: true },
  { key: 'cpc', label: 'Cost per click', value: d => (d.kpis.current.ad.cpc === null ? NA : `₹${d.kpis.current.ad.cpc.toFixed(2)}`), change: d => d.kpis.change.ad.cpc, upIsGood: false, series: k => k.cpc, fmt: v => `₹${v.toFixed(1)}`, prev: d => d.kpis.previous.ad?.cpc ?? null },
  { key: 'cvr', label: 'Conversion', value: d => pct(d.kpis.current.ad.cvr, 2), change: d => d.kpis.change.ad.cvr, upIsGood: true, series: k => k.cvr, fmt: v => pct(v, 1), prev: d => d.kpis.previous.ad?.cvr ?? null },
  {
    key: 'tacos', label: 'TACoS', value: d => pct(d.kpis.current.business.tacos), change: d => d.kpis.change.tacos, upIsGood: false,
    hint: d => (d.kpis.current.business.tacos === null ? 'Needs retail data for these days' : d.kpis.current.business.coverage.complete ? null : `${d.kpis.current.business.coverage.coveredDays} of ${d.kpis.current.business.coverage.totalDays} days`)
  }
];

function KpiTray({ data, day, onUpload }: { data: CC; day: number | null; onUpload: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const show = (key: string) => { clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(key), 140); };
  const hide = () => { clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(null), 80); };
  const maturingFrom = data.daily.findIndex(d => d.maturing);
  return (
    <section className="tray" aria-label="Key figures">
      {KPIS.map((k, idx) => {
        const c = k.change(data);
        const toneC = c === null || k.upIsGood === null || Math.abs(c) < 0.02 ? 'flat' : (c > 0) === k.upIsGood ? 'good' : 'bad';
        const hint = k.hint?.(data);
        return (
          <div key={k.key} className={`kpi${open === k.key ? ' is-open' : ''}`} tabIndex={k.series ? 0 : -1}
            onMouseEnter={() => k.series && show(k.key)} onMouseLeave={hide} onFocus={() => k.series && show(k.key)} onBlur={hide}
            aria-describedby={open === k.key ? `kpi-pop-${k.key}` : undefined}>
            <span className="kpi__label">{k.label}</span>
            <span className="kpi__value">{k.value(data)}</span>
            <span className="kpi__meta">
              {c !== null && <span className={`delta delta--${toneC}`}>{signedPct(c)}</span>}
              {hint && <span className="kpi__hint">{hint}</span>}
              {k.key === 'tacos' && !data.kpis.current.business.coverage.complete && <button type="button" className="link-accent" onClick={onUpload}>Upload</button>}
            </span>
            {k.series && <Sparkline values={data.daily.map(k.series)} maturingFrom={maturingFrom} active={day} />}
            {open === k.key && k.series && <KpiPopover id={`kpi-pop-${k.key}`} data={data} def={k} day={day} alignRight={idx >= KPIS.length - 3} />}
          </div>
        );
      })}
    </section>
  );
}

/** The KPI's own daily columns, against the previous period's level. */
function KpiPopover({ id, data, def, day, alignRight }: { id: string; data: CC; def: KpiDef; day: number | null; alignRight: boolean }) {
  const items = useMemo<ColumnItem[]>(() => data.daily.map(d => ({ key: d.date, label: shortDate(d.date), value: def.series!(d), color: COLOR.orange, partial: d.maturing })), [data.daily, def]);
  const prev = def.prev?.(data) ?? null;
  const prevLevel = prev === null ? null : def.sum ? prev / Math.max(data.period.days, 1) : prev;
  const c = def.change(data);
  return (
    <div id={id} role="tooltip" className={`kpi-pop${alignRight ? ' kpi-pop--right' : ''}`}>
      <div className="kpi-pop__head">
        <b>{def.label} by day</b>
        <span>{c !== null ? `${signedPct(c)} vs previous period` : 'No previous period'}</span>
      </div>
      <BarChart size="xs" interactive={false} values="active" axis={false} label={`${def.label} by day`}
        items={items} format={def.fmt!} external={day}
        reference={prevLevel !== null ? { value: prevLevel, label: `Previous ${def.sum ? 'daily average' : 'period'} ${def.fmt!(prevLevel)}` } : undefined} />
      <dl className="kpi-pop__facts">
        <div><dt>This period</dt><dd>{def.value(data)}</dd></div>
        <div><dt>Previous</dt><dd>{prev === null ? NA : def.sum ? def.fmt!(prev) : def.fmt!(prev)}</dd></div>
      </dl>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
const SEV = {
  critical: { label: 'Critical', color: RED },
  attention: { label: 'Attention', color: AMBER },
  opportunity: { label: 'Opportunity', color: P.slate }
} as const;
type Sev = keyof typeof SEV;

function Attention({ data }: { data: CC }) {
  const [sel, setSel] = useState<Own>(NONE);
  const onSel = useCallback((i: number | null, pinned: boolean) => setSel({ i, pinned }), []);
  const [open, setOpen] = useState<number | null>(null);
  const order: Sev[] = ['critical', 'attention', 'opportunity'];
  const items = useMemo<ColumnItem[]>(() => order.map(s => {
    const list = data.attention.items.filter(a => a.severity === s);
    const v = list.reduce((t, a) => t + Math.max(a.impact_inr_per_week ?? 0, 0), 0);
    return { key: s, label: SEV[s].label, value: v, color: SEV[s].color, sub: `${data.attention.counts[s] ?? list.length} open` };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [data.attention]);
  const atRisk = data.attention.items.filter(a => a.severity !== 'opportunity').reduce((t, a) => t + Math.max(a.impact_inr_per_week ?? 0, 0), 0);
  const total = Object.values(data.attention.counts).reduce((s, n) => s + (n ?? 0), 0);
  const filter = sel.pinned && sel.i !== null ? order[sel.i] : null;
  const shown = filter ? data.attention.items.filter(a => a.severity === filter) : data.attention.items;

  return (
    <article className="card" aria-label="Needs attention">
      <CardHead title="Needs attention" take={total ? <><b className="tone-bad">{inr(atRisk)}</b> a week at risk across {total} open issues.</> : 'Nothing needs attention right now.'} />
      {total > 0 && (
        <BarChart size="sm" label="Weekly ₹ impact by severity" items={items} format={v => inr(v)} valueText={it => `${inr(it.value ?? 0)}/wk`}
          axis={false} values="all" onActive={onSel}
          tooltip={i => <Tip title={items[i].label} rows={[{ label: 'Weekly impact', value: inr(items[i].value ?? 0) }, { label: 'Open issues', value: items[i].sub ?? '' }]} />} />
      )}
      {filter && <p className="filter-note">Showing {SEV[filter].label.toLowerCase()} only. <button type="button" className="link-accent" onClick={() => setSel(NONE)}>Show all</button></p>}
      {shown.length === 0 ? <p className="empty">New issues appear here within the hour.</p> : (
        <ol className="issues-list">
          {shown.map(a => <Issue key={a.id} a={a} open={open === a.id} onToggle={() => setOpen(o => (o === a.id ? null : a.id))} />)}
        </ol>
      )}
    </article>
  );
}

function Issue({ a, open, onToggle }: { a: AttentionItem; open: boolean; onToggle: () => void }) {
  return (
    <li className={`issue issue--${a.severity}`}>
      <div className="issue__top">
        <span className="issue__sev" style={{ color: SEV[a.severity].color }}>{SEV[a.severity].label}</span>
        {a.first_seen_at && <span className="issue__age">since {ago(a.first_seen_at)}</span>}
        {a.impact_inr_per_week !== null && a.impact_inr_per_week > 0 && <span className="issue__impact">{inr(a.impact_inr_per_week)}<small>/wk</small></span>}
      </div>
      <p className="issue__entity">{a.entity_label ?? a.entity_type}</p>
      <p className={`issue__text${open ? ' is-open' : ''}`}>{a.explanation}</p>
      {a.explanation.length > 110 && <button type="button" className="link-quiet" aria-expanded={open} onClick={onToggle}>{open ? 'Less' : 'More'}</button>}
    </li>
  );
}

// ---------------------------------------------------------------------------------------------------------------
/** ACOS against a limit: bar fill, limit tick, red when over. */
function Bullet({ value, limit, max }: { value: number | null; limit: number | null; max: number }) {
  if (value === null) return <span className="bullet bullet--empty" />;
  const over = limit !== null && value > limit;
  return (
    <span className="bullet" aria-hidden="true">
      <span className={`bullet__fill${over ? ' is-over' : ''}`} style={{ width: `${Math.min(1, value / max) * 100}%` }} />
      {limit !== null && limit > 0 && <span className="bullet__tick" style={{ left: `${Math.min(1, limit / max) * 100}%` }} />}
    </span>
  );
}

function AdTypes({ data }: { data: CC }) {
  const [sel, setSel] = useState<Own>(NONE);
  const onSel = useCallback((i: number | null, pinned: boolean) => setSel({ i, pinned }), []);
  const total = data.kpis.current.ad.spend || 0;
  const rows = data.byAdProduct.filter(r => r.spend > 0);
  const segments = useMemo<RingSegment[]>(() => rows.map(r => ({ key: r.adProduct, label: r.adProduct, value: r.spend, color: AD_COLOR[r.adProduct] })), [data.byAdProduct]); // eslint-disable-line react-hooks/exhaustive-deps
  const r = sel.i !== null ? rows[sel.i] : null;
  const top = [...rows].sort((a, b) => b.spend - a.spend)[0];
  const max = Math.max(data.targetAcos * 1.6, ...rows.map(x => x.acos ?? 0));

  return (
    <article className="card">
      <CardHead title="By ad type" take={top ? <>{AD_NAME[top.adProduct]} takes <b>{pct(total ? top.spend / total : null, 0)}</b> of spend at {pct(top.acos, 0)} ACOS.</> : undefined} />
      <div className="split">
        <Donut label="Ad spend by ad type" segments={segments} format={v => inr(v)} totalLabel="Ad spend" onActive={onSel} />
        {r ? (
          <Inspector pinned={sel.pinned} title={AD_NAME[r.adProduct]} sub={`${pct(total ? r.spend / total : null, 0)} of ad spend`} rows={[
            { label: 'Ad spend', value: inr(r.spend), swatch: AD_COLOR[r.adProduct] },
            { label: 'Ad sales', value: inr(r.sales) },
            { label: 'ACOS', value: pct(r.acos), tone: r.acos !== null && r.acos > data.targetAcos ? 'bad' : 'good' },
            { label: 'ROAS', value: r.roas === null ? NA : `${r.roas.toFixed(2)}×` },
            { label: 'Orders', value: num(r.orders) },
            { label: 'Cost per click', value: r.cpc === null ? NA : `₹${r.cpc.toFixed(2)}` },
            { label: 'Conversion', value: pct(r.cvr, 2) }
          ]} />
        ) : (
          <ul className="bars-list bars-list--compact">
            {rows.map(x => (
              <li key={x.adProduct}>
                <span className="bars-list__name" title={AD_NAME[x.adProduct]}><i style={{ background: AD_COLOR[x.adProduct] }} />{AD_NAME[x.adProduct].replace('Sponsored ', '')}</span>
                <span className="bars-list__val">{inr(x.spend)}</span>
                <Bullet value={x.acos} limit={data.targetAcos} max={max} />
                <span className={`bars-list__pct${x.acos !== null && x.acos > data.targetAcos ? ' tone-bad' : ''}`}>{pct(x.acos, 0)}</span>
              </li>
            ))}
            <li className="bars-list__note">Bars show ACOS; the tick marks the {pct(data.targetAcos, 0)} target.</li>
          </ul>
        )}
      </div>
    </article>
  );
}

const STATUS: Array<{ id: ProfitStatus; label: string; color: string; meaning: string }> = [
  { id: 'SCALE', label: 'Scale', color: P.ink, meaning: 'Well inside the limit: room to spend more' },
  { id: 'MAINTAIN', label: 'Maintain', color: P.slate, meaning: 'Inside the limit: keep as is' },
  { id: 'OPTIMISE', label: 'Optimise', color: P.steel, meaning: 'Close to the limit: tune bids and targets' },
  { id: 'REDUCE', label: 'Reduce', color: P.accent, meaning: 'Over the limit: cut bids' },
  { id: 'PAUSE', label: 'Pause', color: P.loss, meaning: 'Losing money on every ad sale' },
  { id: 'INSUFFICIENT_DATA', label: 'Low data', color: P.fog, meaning: 'Not enough clicks or orders to judge' },
  { id: 'NO_COST_DATA', label: 'No cost', color: P.haze, meaning: 'Product cost not entered yet' }
];
type PRow = { model: string; spend: number; acos: number | null; limit: number | null; status: ProfitStatus };

function Profitability({ role, from, to }: { role: User['role']; from: string; to: string }) {
  const director = role === 'director';
  const [sel, setSel] = useState<Own>(NONE);
  const onSel = useCallback((i: number | null, pinned: boolean) => setSel({ i, pinned }), []);
  const q = useQuery({
    queryKey: ['profitability', role, from, to],
    queryFn: async (): Promise<{ rows: PRow[]; unallocated: number }> => {
      if (director) {
        const r = await api<PnlResponse>(`/pnl/models?from=${from}&to=${to}`);
        return { unallocated: r.unallocated.spend, rows: r.models.map(m => ({ model: m.modelCode, spend: m.ad.spend, acos: m.ad.acos, limit: m.pnl?.breakEvenAcos ?? null, status: m.pnl?.status ?? 'INSUFFICIENT_DATA' })) };
      }
      const r = await api<GuidanceResponse>(`/pnl/guidance?from=${from}&to=${to}`);
      return { unallocated: r.unallocatedSpend, rows: r.models.map(m => ({ model: m.modelCode, spend: m.ad.spend, acos: m.ad.acos, limit: m.acosCeiling, status: m.status })) };
    },
    placeholderData: keepPreviousData
  });

  const view = useMemo(() => {
    if (!q.data) return null;
    const total = q.data.rows.reduce((s, r) => s + r.spend, 0) + q.data.unallocated;
    const steps = STATUS.map(s => ({ ...s, spend: q.data!.rows.filter(r => r.status === s.id).reduce((t, r) => t + r.spend, 0) })).filter(s => s.spend > 0);
    const shares = steps.map(s => pct(total ? s.spend / total : null, 0));
    const items: ColumnItem[] = steps.map(s => ({ key: s.id, label: s.label, value: s.spend, color: s.color }));
    const over = q.data.rows.filter(r => r.limit !== null && r.acos !== null && r.acos > r.limit && r.spend > 0)
      .sort((a, b) => (b.acos! - b.limit!) * b.spend - (a.acos! - a.limit!) * a.spend).slice(0, 6);
    const losing = steps.filter(s => s.id === 'REDUCE' || s.id === 'PAUSE').reduce((t, s) => t + s.spend, 0);
    return { total, steps, items, shares, over, losing };
  }, [q.data]);

  const st = view && sel.i !== null ? view.steps[sel.i] : null;
  const inStatus = st && q.data ? q.data.rows.filter(r => r.status === st.id && r.spend > 0).sort((a, b) => b.spend - a.spend) : [];
  const maxAcos = view ? Math.max(0.1, ...view.over.map(r => Math.max(r.acos ?? 0, r.limit ?? 0))) * 1.1 : 1;

  return (
    <article className="card">
      <CardHead title="Product profitability" take={view ? <><b className={view.losing ? 'tone-bad' : undefined}>{pct(view.total ? view.losing / view.total : null, 0)}</b> of ad spend is on products to reduce or pause.</> : undefined} />
      {q.isPending ? <p className="empty">Loading…</p> : q.isError ? <p className="empty">{(q.error as Error).message}</p> : view && (
        <>
          <div className="stack">
            <BarChart size="sm" label="Ad spend by profitability status, best to worst" items={view.items} format={v => inr(v)}
              valueText={it => view.shares[view.items.indexOf(it)] ?? ''} axis={false} values="all" onActive={onSel}
              tooltip={i => <Tip title={view.steps[i].label} sub={view.steps[i].meaning} rows={[{ label: 'Ad spend', value: inr(view.steps[i].spend) }, { label: 'Share of spend', value: view.shares[i] }]} />} />
            {st ? (
              <Inspector pinned={sel.pinned} title={st.label} sub={st.meaning}
                rows={inStatus.slice(0, 6).map(r => ({ label: r.model, value: <>{inr(r.spend)}<small> {pct(r.acos, 0)}</small></> }))}
                note={inStatus.length > 6 ? `${inStatus.length - 6} more models in this group` : `${inStatus.length} model${inStatus.length === 1 ? '' : 's'}`} />
            ) : (
              <Inspector title="Best to worst" sub="Columns run from Scale to Pause; height is ad spend, the label its share. Click one to list its models." rows={view.steps.map(s => ({ label: s.label, value: inr(s.spend), swatch: s.color }))} />
            )}
          </div>
          <h3 className="sub-title">Most over the limit</h3>
          {view.over.length === 0 ? <p className="empty">Every product with costs is within its ACOS limit.</p> : (
            <ul className="bars-list bars-list--models">
              {view.over.map(r => {
                const s = STATUS.find(x => x.id === r.status);
                return (
                  <li key={r.model}>
                    <span className="bars-list__name"><i style={{ background: s?.color }} />{r.model}</span>
                    <span className="bars-list__val">{inr(r.spend)}</span>
                    <Bullet value={r.acos} limit={r.limit} max={maxAcos} />
                    <span className="bars-list__pct tone-bad">{pct(r.acos, 0)}<small>{r.limit !== null && r.limit <= 0 ? ' loss before ads' : director ? ` vs ${pct(r.limit, 0)}` : ` limit under ${pct(r.limit, 0)}`}</small></span>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </article>
  );
}

function Skeleton() {
  return (
    <div className="skeleton" aria-hidden="true">
      <div className="sk sk--head" /><div className="sk sk--stage" /><div className="sk sk--tray" />
    </div>
  );
}
