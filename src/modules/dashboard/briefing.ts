import type { Db } from '../../db/tx';

/**
 * Morning briefing (plan N10): a few plain sentences built from KPIs and active alerts.
 * Returned as segments so the UI can emphasise figures without parsing text. Contains no COGS-derived numbers.
 */
export type Segment = { text: string } | { value: string; tone?: 'good' | 'bad' | 'neutral' };
export type Briefing = { headline: Segment[]; lines: Segment[][] };

const inr = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `₹${(n / 1e5).toFixed(1)}L`;
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
};
/** "7 Dec, 15:16" in IST. */
const istStamp = (d: Date) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
/** Delivery state comes from the hourly campaign snapshot; older than this and it can't be called current. */
const STALE_MS = 2 * 3600_000;
const pct = (n: number, d = 1) => `${(n * 100).toFixed(d)}%`;
const change = (c: number | null, upIsGood: boolean): Segment[] => {
  if (c === null || !Number.isFinite(c)) return [];
  const good = upIsGood ? c >= 0 : c <= 0;
  return [{ text: ' (' }, { value: `${c >= 0 ? '+' : '−'}${pct(Math.abs(c), 0)}`, tone: Math.abs(c) < 0.03 ? 'neutral' : good ? 'good' : 'bad' }, { text: ')' }];
};

type Kpis = { spend: number; sales: number; acos: number | null; orders: number };
export async function buildBriefing(db: Db, input: {
  profileId: string; days: number; current: Kpis; change: { spend: number | null; sales: number | null; acos: number | null };
  targetAcos: number; maturingDays: number; tacos: number | null;
  /** For tests. */
  now?: Date;
}): Promise<Briefing> {
  const alerts = (await db.query(
    `SELECT rule_key, severity, entity_type, impact_inr::float8 impact, inputs FROM alerts WHERE profile_id=$1 AND status <> 'closed'
      ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'attention' THEN 1 ELSE 2 END, impact_inr DESC NULLS LAST`, [input.profileId])).rows;

  // When did the campaign snapshot (delivery status) and the sync as a whole last succeed?
  const sync = (await db.query(
    `SELECT MAX(last_success_at) FILTER (WHERE source = 'snapshot:campaigns') AS snapshot, MAX(last_success_at) AS any
       FROM sync_status WHERE profile_id=$1`, [input.profileId])).rows[0] as { snapshot: Date | null; any: Date | null } | undefined;
  const now = input.now ?? new Date();
  const checkedAt = sync?.snapshot ?? null;
  const stale = !checkedAt || now.getTime() - new Date(checkedAt).getTime() > STALE_MS;

  const account = alerts.find(a => a.rule_key === 'delivery' && a.entity_type === 'account');
  const c = input.current;
  let headline: Segment[];
  if (account) {
    const reasons: string[] = account.inputs?.reasons ?? [];
    const what = reasons.includes('ADVERTISER_PAYMENT_FAILURE') ? 'the payment on the advertising account failed.' : 'most campaigns were not delivering.';
    // A day-old check must not read as the current state: say when Amazon reported it.
    headline = !stale
      ? [{ text: reasons.includes('ADVERTISER_PAYMENT_FAILURE') ? 'Ads are stopped: the payment on the advertising account failed.' : 'Most campaigns are not delivering.' }]
      : [{ text: `At the last check (${checkedAt ? istStamp(new Date(checkedAt)) : 'unknown'}) ads were stopped: ${what}` }];
  } else if (c.acos !== null && c.acos > input.targetAcos) {
    headline = [{ text: 'ACOS is ' }, { value: pct(c.acos), tone: 'bad' }, { text: `, above the ${pct(input.targetAcos, 0)} target.` }];
  } else if (c.acos !== null) {
    headline = [{ text: 'Ads are on target at ' }, { value: pct(c.acos), tone: 'good' }, { text: ' ACOS.' }];
  } else {
    headline = [{ text: 'No ad activity in this period.' }];
  }

  const lines: Segment[][] = [];
  if (stale) {
    lines.push([{ value: `Data has not synced since ${sync?.any ? istStamp(new Date(sync.any)) : 'the start'}`, tone: 'bad' },
      { text: ', so delivery status and spend may be out of date. Start the background worker (npm run worker) to refresh.' }]);
  }
  if (account) {
    lines.push([{ text: `${account.inputs?.affectedCampaigns ?? 'All'} enabled campaigns ${stale ? 'were' : 'are'} not running. They normally bring ` },
      { value: `${inr((account.inputs?.dailySales as number) ?? 0)} of ad sales a day`, tone: 'bad' }, { text: '. Fix the payment method in the Ads console first.' }]);
  }
  lines.push([{ text: `Last ${input.days} days: ` }, { value: inr(c.spend) }, { text: ' spent' }, ...change(input.change.spend, false),
    { text: ' for ' }, { value: inr(c.sales) }, { text: ' of ad sales' }, ...change(input.change.sales, true),
    { text: input.change.spend !== null || input.change.sales !== null ? `, compared with the ${input.days === 1 ? 'day' : `${input.days} days`} before.` : '.' }]);

  const overCeiling = alerts.filter(a => a.rule_key === 'model_above_acos_ceiling');
  const waste = alerts.filter(a => a.rule_key === 'zero_sale_target');
  const crit = alerts.filter(a => a.severity === 'critical').length;
  const bits: Segment[] = [];
  if (crit) bits.push({ value: `${crit} critical`, tone: 'bad' }, { text: ' and ' });
  bits.push({ value: `${alerts.length - crit} other` }, { text: ' open items' });
  if (overCeiling.length) bits.push({ text: '; ' }, { value: `${overCeiling.length} products`, tone: 'bad' }, { text: ' are advertising above the ACOS they can afford' });
  if (waste.length) {
    const wk = waste.reduce((s, a) => s + (a.impact ?? 0), 0);
    bits.push({ text: '; keywords with clicks but no orders cost about ' }, { value: `${inr(wk)} a week`, tone: 'bad' });
  }
  lines.push([...bits, { text: '.' }]);

  if (input.tacos === null) lines.push([{ text: 'TACoS needs a retail upload covering these exact days.' }]);
  if (input.maturingDays) lines.push([{ text: `The last ${input.maturingDays} days are still collecting late orders, so their ACOS will improve.` }]);
  return { headline, lines };
}
