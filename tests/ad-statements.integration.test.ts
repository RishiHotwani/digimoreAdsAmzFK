import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { getPool } from '../src/db/database';
import { importStatement, statementMonthsReport } from '../src/modules/ad-statements/ad-statements.service';
import type { ParsedStatement, StatementCampaign } from '../src/modules/ad-statements/statement-parser';
import { pnlReport } from '../src/modules/pnl/pnl-report.service';

// Synthetic data in 2020 under a test profile, inside a transaction that is always rolled back.
const run = env.DATABASE_URL ? describe : describe.skip;
const P = 'stmt-test-profile';

const statement = (campaigns: StatementCampaign[], spendMonth = '2020-01-01'): ParsedStatement => ({
  accountId: 'acct', statementNumber: 'monthly_statement_2020_02', statementDate: '2020-02-12',
  period: { from: '2020-02-01', to: '2020-02-29' }, invoices: [{ id: 'INV', issued: '2020-02-02' }], spendMonth,
  totalInr: campaigns.reduce((s, c) => s + c.inr, 0), totalUsd: null, campaigns, issues: [], hasErrors: false
});
const camp = (campaignId: string, adProduct: 'SP' | 'SB' | 'SD', name: string, inr: number): StatementCampaign =>
  ({ campaignId, adProduct, name, inr, usd: inr / 85, invoiceId: 'INV' });

run('ad billing statements (integration, rolled back)', () => {
  let db: PoolClient;
  beforeEach(async () => {
    db = await getPool().connect();
    await db.query('BEGIN');
    await db.query(`INSERT INTO product_master (asin, title, model_code, model_source) VALUES ('TSTAAAAAA1','A','D-9001','admin'),('TSTBBBBBB2','B','D-9002','admin')`);
    for (const [from, to] of [['2020-01-01', '2020-01-31'], ['2020-02-01', '2020-02-29']]) {
      const id = (await db.query(
        `INSERT INTO retail_uploads (file_name, file_sha256, range_from, range_to, status, grain) VALUES ('m.csv','x',$1,$2,'success','month') RETURNING id`, [from, to])).rows[0].id;
      await db.query(`INSERT INTO fact_retail_period (upload_id, asin, range_from, range_to, ordered_revenue, ordered_units) VALUES ($1,'TSTAAAAAA1',$2,$3,118000,50),($1,'TSTBBBBBB2',$2,$3,59000,25)`, [id, from, to]);
    }
    // The API holds every day of February 2020 (SP only for this profile), and nothing for January.
    await db.query(`INSERT INTO fact_campaign_daily (profile_id, date, ad_product, campaign_id, cost, sales)
                    SELECT $1, d, 'SP', 'C1', 0, 0 FROM generate_series('2020-02-01'::date, '2020-02-29'::date, '1 day') d`, [P]);
    await db.query(`INSERT INTO fact_adv_product_daily (profile_id, date, ad_product, campaign_id, ad_group_id, ad_id, asin, clicks, cost, purchases, sales, units)
                    VALUES ($1,'2020-02-10','SP','C1','G1','AD1','TSTAAAAAA1',50,2000,4,8000,4)`, [P]);
  });
  afterEach(async () => { await db.query('ROLLBACK'); db.release(); });
  afterAll(async () => { await getPool().end(); });

  it('imports, skips an identical file and replaces a corrected one', async () => {
    const one = statement([camp('C1', 'SP', 'x', 100)]);
    const a = await importStatement(db, { profileId: P, fileName: 'a.pdf', buffer: Buffer.from('a'), userId: null }, async () => one);
    expect(a).toMatchObject({ status: 'imported', spendMonth: '2020-01-01', totalInr: 100, campaigns: 1 });
    const again = await importStatement(db, { profileId: P, fileName: 'a.pdf', buffer: Buffer.from('a'), userId: null }, async () => one);
    expect(again).toMatchObject({ status: 'duplicate', statementId: a.statementId });
    const b = await importStatement(db, { profileId: P, fileName: 'b.pdf', buffer: Buffer.from('b'), userId: null },
      async () => statement([camp('C1', 'SP', 'x', 250)]));
    expect(b).toMatchObject({ status: 'replaced', replacedFile: 'a.pdf', totalInr: 250 });
    const n = await db.query(`SELECT COUNT(*)::int n FROM ad_statements WHERE profile_id=$1`, [P]);
    expect(n.rows[0].n).toBe(1);
  });

  it('refuses a statement that failed validation', async () => {
    const bad = { ...statement([]), hasErrors: true, issues: [{ level: 'error' as const, message: 'nope' }] };
    const r = await importStatement(db, { profileId: P, fileName: 'x.pdf', buffer: Buffer.from('x'), userId: null }, async () => bad);
    expect(r.status).toBe('failure');
    expect((await db.query(`SELECT COUNT(*)::int n FROM ad_statements WHERE profile_id=$1`, [P])).rows[0].n).toBe(0);
  });

  it('P&L uses the statement for a month the API lacks and the API where it is complete', async () => {
    // C1: its ad (snapshot) is on D-9001's ASIN; C2: model code only in the name; C3: nothing to go on.
    await db.query(`INSERT INTO snap_entity (profile_id, ad_product, entity_type, entity_id, campaign_id, ad_group_id, label, state, attrs, attrs_hash, valid_from)
                    VALUES ($1,'SP','ad','AD9','C9','G9','x','ENABLED',$2::jsonb,'h',NOW())`, [P, JSON.stringify({ asins: ['TSTAAAAAA1'] })]);
    await importStatement(db, { profileId: P, fileName: 'jan.pdf', buffer: Buffer.from('jan'), userId: null }, async () => statement([
      camp('C9', 'SP', 'Anything - SP', 10000), camp('C2', 'SB', 'Speaker - D-9002 - SB - Video', 3000), camp('C3', 'SB', 'Brand Store', 500)
    ]));

    const r = await pnlReport(db, P, { from: '2020-01-01', to: '2020-02-29' });
    expect(r.coverage.adComplete).toBe(true);
    expect(r.coverage.adSources.map(s => s.kind)).toEqual(['statement', 'api']);
    expect(r.summary.adSpendFromStatements).toBeCloseTo(13500);
    expect(r.summary.adSpend).toBeCloseTo(15500);
    expect(r.summary.unallocatedAdSpend).toBeCloseTo(500);
    expect(r.summary.acos).toBeNull(); // statement spend has no ad sales
    const m1 = r.models.find(m => m.modelCode === 'D-9001')!;
    const m2 = r.models.find(m => m.modelCode === 'D-9002')!;
    expect(m1.adSpend).toBeCloseTo(12000);
    expect(m1.acos).toBeNull();
    expect(m2.adSpend).toBeCloseTo(3000);

    // February alone is pure API: ACOS is back.
    const feb = await pnlReport(db, P, { from: '2020-02-01', to: '2020-02-29' });
    expect(feb.summary.adSpendFromStatements).toBe(0);
    expect(feb.models.find(m => m.modelCode === 'D-9001')!.acos).toBeCloseTo(0.25);

    const months = await statementMonthsReport(db, P, '2020-03-15');
    const jan = months.months.find(m => m.month === '2020-01-01')!;
    expect(jan.source).toBe('statement');
    expect(jan.statement?.allocation).toEqual({ api_asins: 0, ad_asins: 10000, campaign_name: 3000, unallocated: 500 });
    expect(months.months.find(m => m.month === '2020-02-01')!.source).toBe('api');
  });

  it('keeps every API cost and tops up only what the API lacks from the statement', async () => {
    // The API now starts on 10 Feb: C1 has ₹100 a day for the 20 days it holds (₹2,000), all on D-9001's ASIN.
    await db.query(`DELETE FROM fact_campaign_daily WHERE profile_id=$1 AND date < '2020-02-10'`, [P]);
    await db.query(`UPDATE fact_campaign_daily SET cost = 100 WHERE profile_id=$1`, [P]);
    await importStatement(db, { profileId: P, fileName: 'feb.pdf', buffer: Buffer.from('feb'), userId: null }, async () => statement([
      camp('C1', 'SP', 'Anything - SP', 5000), camp('C2', 'SB', 'Speaker - D-9002 - SB', 1000)
    ], '2020-02-01'));

    const r = await pnlReport(db, P, { from: '2020-02-01', to: '2020-02-29' });
    expect(r.coverage.adSources).toEqual([
      { kind: 'statement', from: '2020-02-01', to: '2020-02-29', month: '2020-02-01', factor: 1, fill: ['SP', 'SB', 'SD'] }
    ]);
    expect(r.summary.adSpendFromStatements).toBeCloseTo(3000 + 1000); // C1 bill minus API, plus all of C2
    expect(r.summary.adSpend).toBeCloseTo(6000);
    expect(r.models.find(m => m.modelCode === 'D-9001')!.adSpend).toBeCloseTo(5000); // ₹2,000 API + ₹3,000 top-up

    const feb = (await statementMonthsReport(db, P, '2020-03-15')).months.find(m => m.month === '2020-02-01')!;
    expect(feb).toMatchObject({ source: 'statement', used: 6000, fromStatement: 4000 });
  });
});
