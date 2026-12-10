import { createHash } from 'node:crypto';
import type { Db } from '../../db/tx';
import { withTx } from '../../db/tx';
import { parseStatementPdf, type AdProduct, type ParsedStatement, type StatementIssue } from './statement-parser';
import { apiCompleteFor, apiCoverage, apiMissing, statementSpendByModel, type Allocation } from './statement-spend';

/**
 * Billing statement import. A statement is self-checking (its campaign rows must add up to the statement total), so
 * there is no preview step: a valid file is stored straight away, and a file for a month that already has one replaces
 * it (the same month can only be billed once). Nothing here reveals COGS.
 */

export type ImportResult = {
  fileName: string;
  status: 'imported' | 'replaced' | 'duplicate' | 'failure';
  statementId: number | null;
  spendMonth: string | null;
  period: { from: string; to: string } | null;
  totalInr: number | null;
  campaigns: number;
  byProduct: Record<AdProduct, number>;
  replacedFile: string | null;
  issues: StatementIssue[];
};

const emptyByProduct = (): Record<AdProduct, number> => ({ SP: 0, SB: 0, SD: 0 });

export async function importStatement(
  db: Db,
  input: { profileId: string; fileName: string; buffer: Buffer; userId: number | null },
  parse: (b: Buffer) => Promise<ParsedStatement> = parseStatementPdf
): Promise<ImportResult> {
  const sha = createHash('sha256').update(input.buffer).digest('hex');
  let st: ParsedStatement;
  try {
    st = await parse(input.buffer);
  } catch {
    st = { accountId: null, statementNumber: null, statementDate: null, period: null, invoices: [], spendMonth: null, totalInr: null, totalUsd: null,
      campaigns: [], issues: [{ level: 'error', message: 'The PDF could not be read.' }], hasErrors: true };
  }
  const byProduct = emptyByProduct();
  for (const c of st.campaigns) byProduct[c.adProduct] = round2(byProduct[c.adProduct] + c.inr);
  const base = {
    fileName: input.fileName, spendMonth: st.spendMonth, period: st.period, totalInr: st.totalInr,
    campaigns: st.campaigns.length, byProduct, issues: st.issues
  };
  if (st.hasErrors || !st.spendMonth || !st.period) return { ...base, status: 'failure', statementId: null, replacedFile: null };
  const total = st.totalInr ?? round2(st.campaigns.reduce((s, c) => s + c.inr, 0));

  return withTx(db, async (client) => {
    // Lock the month so two uploads of it can't interleave.
    const prev = (await client.query(
      `SELECT id, file_name, file_sha256 FROM ad_statements WHERE profile_id=$1 AND spend_month=$2 FOR UPDATE`, [input.profileId, st.spendMonth])).rows[0];
    if (prev && prev.file_sha256 === sha) {
      return { ...base, totalInr: total, status: 'duplicate' as const, statementId: Number(prev.id), replacedFile: null };
    }
    if (prev) await client.query(`DELETE FROM ad_statements WHERE id=$1`, [prev.id]);
    const id = Number((await client.query(
      `INSERT INTO ad_statements (profile_id, spend_month, statement_number, account_id, statement_date, period_from, period_to, invoices,
                                  total_inr, total_usd, campaigns, file_name, file_sha256, issues, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14::jsonb,$15) RETURNING id`,
      [input.profileId, st.spendMonth, st.statementNumber, st.accountId, st.statementDate, st.period!.from, st.period!.to, JSON.stringify(st.invoices),
        total, st.totalUsd, st.campaigns.length, input.fileName.slice(0, 255), sha, JSON.stringify(st.issues), input.userId])).rows[0].id);
    await client.query(
      `INSERT INTO ad_statement_campaigns (statement_id, campaign_id, ad_product, campaign_name, cost_inr, cost_usd, invoice_id)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::numeric[], $6::numeric[], $7::text[])`,
      [id, st.campaigns.map(c => c.campaignId), st.campaigns.map(c => c.adProduct), st.campaigns.map(c => c.name.slice(0, 300)),
        st.campaigns.map(c => c.inr), st.campaigns.map(c => c.usd), st.campaigns.map(c => c.invoiceId)]);
    await client.query(`INSERT INTO audit_log (user_id, action, target, details) VALUES ($1,'ad_statement.import',$2,$3::jsonb)`,
      [input.userId, String(id), JSON.stringify({ spendMonth: st.spendMonth, totalInr: total, fileName: input.fileName, replaced: prev ? Number(prev.id) : null })]);
    return { ...base, totalInr: total, status: prev ? 'replaced' as const : 'imported' as const, statementId: id, replacedFile: prev?.file_name ?? null };
  });
}

export async function deleteStatement(db: Db, profileId: string, id: number, userId: number | null): Promise<boolean> {
  return withTx(db, async (client) => {
    const r = await client.query(`DELETE FROM ad_statements WHERE id=$1 AND profile_id=$2 RETURNING spend_month::text m, file_name`, [id, profileId]);
    if (!r.rowCount) return false;
    await client.query(`INSERT INTO audit_log (user_id, action, target, details) VALUES ($1,'ad_statement.delete',$2,$3::jsonb)`,
      [userId, String(id), JSON.stringify({ spendMonth: r.rows[0].m, fileName: r.rows[0].file_name })]);
    return true;
  });
}

export type MonthRow = {
  month: string;
  daysInMonth: number;
  statement: null | {
    id: number; fileName: string; statementDate: string | null; period: { from: string; to: string }; totalInr: number; campaigns: number;
    byProduct: Record<AdProduct, number>; importedAt: string;
    /** How the billed spend is split across models (₹ per method). */
    allocation: Record<Allocation, number>;
  };
  api: {
    spend: number;
    byProduct: Record<AdProduct, { spend: number; days: number }>;
    /** API has every day of the month for every ad type. */
    complete: boolean;
  };
  /** For campaigns present in both: billed vs API spend over the same month. Only meaningful when the API is complete. */
  matched: null | { campaigns: number; billed: number; api: number };
  /** Source the P&L uses for the month: 'statement' = API where it has data plus the statement for what it lacks. */
  source: 'api' | 'statement' | 'api_partial' | 'none';
  /** Whole-month spend the P&L uses: API cost plus the statement top-up. */
  used: number;
  /** Part of `used` from the statement. */
  fromStatement: number;
};

/** One row per month from the earliest statement (or 12 months back) to the current month, newest first. */
export async function statementMonthsReport(db: Db, profileId: string, today: string): Promise<{ months: MonthRow[] }> {
  const cov = await apiCoverage(db, profileId);
  const stmts = (await db.query(
    `SELECT id, spend_month::text AS month, file_name, statement_date::text sd, period_from::text pf, period_to::text pt, total_inr::float8 total,
            campaigns, created_at FROM ad_statements WHERE profile_id=$1`, [profileId])).rows;
  const [ty, tm] = today.split('-').map(Number);
  const back12 = new Date(Date.UTC(ty, tm - 12, 1)).toISOString().slice(0, 10);
  const first = stmts.reduce((a, s) => (s.month < a ? s.month : a), back12);

  const months: string[] = [];
  for (let d = new Date(`${first}T00:00:00Z`); d.toISOString().slice(0, 10) <= today; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
    months.push(d.toISOString().slice(0, 10));
  }

  const apiRows = (await db.query(
    `SELECT date_trunc('month', date)::date::text m, ad_product, SUM(cost)::float8 spend, COUNT(DISTINCT date)::int days
       FROM fact_campaign_daily WHERE profile_id=$1 AND date >= $2 GROUP BY 1, 2`, [profileId, first])).rows;
  const byProd = await db.query(
    `SELECT s.spend_month::text m, c.ad_product, SUM(c.cost_inr)::float8 v FROM ad_statement_campaigns c JOIN ad_statements s ON s.id=c.statement_id
      WHERE s.profile_id=$1 GROUP BY 1, 2`, [profileId]);
  const matched = (await db.query(
    `SELECT s.spend_month::text m, COUNT(*)::int n, SUM(c.cost_inr)::float8 billed, SUM(api.cost)::float8 api
       FROM ad_statements s JOIN ad_statement_campaigns c ON c.statement_id=s.id
       JOIN LATERAL (SELECT SUM(f.cost) cost FROM fact_campaign_daily f
                      WHERE f.profile_id=s.profile_id AND f.campaign_id=c.campaign_id
                        AND f.date BETWEEN s.spend_month AND (s.spend_month + INTERVAL '1 month - 1 day')::date) api ON api.cost IS NOT NULL
      WHERE s.profile_id=$1 GROUP BY 1`, [profileId])).rows;

  const out: MonthRow[] = [];
  for (const m of months.reverse()) {
    const [y, mo] = m.split('-').map(Number);
    const end = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
    const s = stmts.find(x => x.month === m);
    const api = { spend: 0, byProduct: { SP: { spend: 0, days: 0 }, SB: { spend: 0, days: 0 }, SD: { spend: 0, days: 0 } } as MonthRow['api']['byProduct'], complete: false };
    for (const r of apiRows.filter(r => r.m === m)) {
      api.byProduct[r.ad_product as AdProduct] = { spend: round2(r.spend), days: r.days };
      api.spend = round2(api.spend + r.spend);
    }
    api.complete = apiCompleteFor(cov, { from: m, to: end < today ? end : today }) && end < today;
    let statement: MonthRow['statement'] = null;
    if (s) {
      const bp = emptyByProduct();
      for (const r of byProd.rows.filter(r => r.m === m)) bp[r.ad_product as AdProduct] = round2(r.v);
      const alloc = await statementSpendByModel(db, profileId, [{ month: m, factor: 1 }]);
      statement = {
        id: Number(s.id), fileName: s.file_name, statementDate: s.sd, period: { from: s.pf, to: s.pt }, totalInr: s.total, campaigns: s.campaigns,
        byProduct: bp, importedAt: new Date(s.created_at).toISOString(),
        allocation: Object.fromEntries(Object.entries(alloc.byMethod).map(([k, v]) => [k, round2(v)])) as Record<Allocation, number>
      };
    }
    const mm = matched.find(r => r.m === m);
    const topUp = s && !api.complete ? (await statementSpendByModel(db, profileId, [{ month: m, factor: 1, fill: apiMissing(cov, { from: m, to: end }) }])).total : 0;
    out.push({
      month: m, daysInMonth: Number(end.slice(8, 10)), statement, api,
      matched: mm ? { campaigns: mm.n, billed: round2(mm.billed), api: round2(mm.api) } : null,
      source: api.complete ? 'api' : statement ? 'statement' : api.spend > 0 ? 'api_partial' : 'none',
      used: round2(api.spend + topUp), fromStatement: round2(topUp)
    });
  }
  return { months: out };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
