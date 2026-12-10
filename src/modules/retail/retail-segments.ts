import type { Db } from '../../db/tx';

/**
 * Retail data is kept the way Vendor Central produces it: one layer per report type (Daily, Weekly, Monthly, Quarterly,
 * Yearly, Custom). Layers may overlap — a monthly August file sits alongside a Q3 file and a year-to-date file — but a
 * file is never split or double counted. For any period, readers take the set of non-overlapping files lying fully
 * inside it that covers the most days (ties: fewer files, i.e. Amazon's own larger totals; then the newest uploads).
 *
 * Within one layer a newer file replaces an older overlapping one (a refreshed August, a month-to-date that is now
 * complete). Custom ranges only replace a Custom file with the same start date (a re-pulled year-to-date).
 */

export type Grain = 'day' | 'week' | 'month' | 'quarter' | 'year' | 'custom';
export const GRAINS: Grain[] = ['day', 'week', 'month', 'quarter', 'year', 'custom'];
export type Range = { from: string; to: string };
export type Segment = Range & { id: number; grain: Grain };

const DAY = 86_400_000;
const ms = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
export const daysIn = (r: Range) => Math.round((ms(r.to) - ms(r.from)) / DAY) + 1;

function bucket(from: string, months: number): Range {
  const d = new Date(ms(from));
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  const startMonth = Math.floor(m / months) * months;
  return { from: iso(Date.UTC(y, startMonth, 1)), to: iso(Date.UTC(y, startMonth + months, 0)) };
}

const LABELS: Record<string, Grain> = {
  day: 'day', daily: 'day', week: 'week', weekly: 'week', month: 'month', monthly: 'month',
  quarter: 'quarter', quarterly: 'quarter', year: 'year', yearly: 'year'
};

/**
 * Report type of a file. Amazon's "Reporting Range" label is trusted when the dates fit it (a month-to-date export is
 * still the month's report); otherwise the dates decide, so a "Custom" export of 1–30 Nov counts as the November report.
 */
export function classifyGrain(label: string | undefined | null, from: string, to: string): Grain {
  const fits = (g: Grain, exact: boolean): boolean => {
    if (g === 'day') return from === to;
    if (g === 'week') return exact ? daysIn({ from, to }) === 7 : daysIn({ from, to }) <= 7;
    if (g === 'custom') return true;
    const b = bucket(from, g === 'month' ? 1 : g === 'quarter' ? 3 : 12);
    return from === b.from && (exact ? to === b.to : to <= b.to);
  };
  const hinted = LABELS[(label ?? '').trim().toLowerCase()];
  if (hinted && fits(hinted, false)) return hinted;
  for (const g of ['day', 'week', 'month', 'quarter', 'year'] as Grain[]) if (fits(g, true)) return g;
  return 'custom';
}

/** True when a new file must replace an existing live one (same report type, overlapping dates). */
export function replaces(a: Segment | (Range & { grain: Grain }), b: Range & { grain: Grain }): boolean {
  if (a.grain !== b.grain) return false;
  if (a.from > b.to || a.to < b.from) return false;
  return a.grain !== 'custom' || a.from === b.from;
}

/**
 * Weighted interval scheduling: the non-overlapping subset with the most covered days; ties → fewer files → newer ids.
 * O(n log n + n²) worst case on n live files, which stays in the hundreds.
 */
export function chooseSegments<T extends Segment>(candidates: T[]): T[] {
  const xs = [...candidates].sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : a.from < b.from ? -1 : a.from > b.from ? 1 : a.id - b.id));
  type Score = { days: number; files: number; ids: number; pick: number[] };
  const better = (a: Score, b: Score) => a.days !== b.days ? a.days > b.days : a.files !== b.files ? a.files < b.files : a.ids > b.ids;
  const best: Score[] = [{ days: 0, files: 0, ids: 0, pick: [] }]; // best[i] = best over the first i files
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    let j = i; // number of earlier files that end strictly before x starts
    while (j > 0 && xs[j - 1].to >= x.from) j--;
    const prev = best[j];
    const take: Score = { days: prev.days + daysIn(x), files: prev.files + 1, ids: prev.ids + x.id, pick: [...prev.pick, i] };
    best.push(better(take, best[i]) ? take : best[i]);
  }
  return best[xs.length].pick.map(i => xs[i]);
}

const LIVE = `status IN ('success','warning')`;
const toSeg = (r: { id: string | number; from: string; to: string; grain: Grain }): Segment => ({ id: Number(r.id), from: r.from, to: r.to, grain: r.grain });

/** The live files that make up a period: the best non-overlapping set lying fully inside it, in date order. */
export async function selectRetailSegments(db: Db, r: Range): Promise<Segment[]> {
  const rows = (await db.query(
    `SELECT id, range_from::text AS "from", range_to::text AS "to", grain FROM retail_uploads
      WHERE ${LIVE} AND range_from >= $1 AND range_to <= $2`, [r.from, r.to])).rows;
  return chooseSegments(rows.map(toSeg)).sort((a, b) => (a.from < b.from ? -1 : 1));
}

/** Like selectRetailSegments but over files that merely overlap the window (used for a reference selling price). */
export async function selectOverlappingSegments(db: Db, r: Range): Promise<Segment[]> {
  const rows = (await db.query(
    `SELECT id, range_from::text AS "from", range_to::text AS "to", grain FROM retail_uploads
      WHERE ${LIVE} AND range_from <= $2 AND range_to >= $1`, [r.from, r.to])).rows;
  return chooseSegments(rows.map(toSeg));
}

export async function liveConflicts(db: Db, x: Range & { grain: Grain }, excludeId?: number) {
  const rows = (await db.query(
    `SELECT id, range_from::text AS "from", range_to::text AS "to", grain, file_name FROM retail_uploads
      WHERE ${LIVE} AND range_from <= $2 AND range_to >= $1 AND ($3::bigint IS NULL OR id <> $3) ORDER BY range_from`,
    [x.from, x.to, excludeId ?? null])).rows as Array<{ id: string; from: string; to: string; grain: Grain; file_name: string }>;
  const all = rows.map(o => ({ id: Number(o.id), range_from: o.from, range_to: o.to, grain: o.grain, file_name: o.file_name }));
  return {
    replaced: all.filter(o => replaces({ ...x }, { from: o.range_from, to: o.range_to, grain: o.grain })),
    alongside: all.filter(o => !replaces({ ...x }, { from: o.range_from, to: o.range_to, grain: o.grain }))
  };
}

/**
 * What is imported, month by month, for the Data page / upload dialog: which report types cover each month and how
 * many days of it a month-level view can use. Coarser reports that contain the month are listed separately.
 */
export async function retailCalendar(db: Db, months: Range[]) {
  if (!months.length) return { months: [], reports: [] };
  const all = (await db.query(
    `SELECT id, range_from::text AS "from", range_to::text AS "to", grain, file_name, total_ordered_revenue::float8 AS revenue,
            meta->>'reportUpdated' AS "reportUpdated"
       FROM retail_uploads WHERE ${LIVE} AND range_from <= $2 AND range_to >= $1 ORDER BY range_from, range_to`,
    [months[0].from, months.at(-1)!.to])).rows as Array<Segment & { id: string; file_name: string; revenue: number; reportUpdated: string | null }>;
  const segs = all.map(r => ({ ...toSeg(r), fileName: r.file_name, revenue: Number(r.revenue), reportUpdated: r.reportUpdated }));
  const out = months.map(m => {
    const inside = segs.filter(s => s.from >= m.from && s.to <= m.to);
    const chosen = chooseSegments(inside);
    const containing = segs.filter(s => s.from <= m.from && s.to >= m.to && !(s.from === m.from && s.to === m.to)).map(s => s.id);
    return {
      month: m.from.slice(0, 7), from: m.from, to: m.to, days: daysIn(m),
      coveredDays: chosen.reduce((n, s) => n + daysIn(s), 0),
      grains: [...new Set(chosen.map(s => s.grain))] as Grain[],
      insideReports: containing
    };
  });
  return { months: out, reports: segs.filter(s => s.grain === 'quarter' || s.grain === 'year' || s.grain === 'custom') };
}
