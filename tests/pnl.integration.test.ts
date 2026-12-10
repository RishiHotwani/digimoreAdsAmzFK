import { describe, expect, it } from 'vitest';
import { env } from '../src/config/env';

const d = env.DATABASE_URL ? describe : describe.skip;

d('modelPnl end to end (synthetic data, rolled back)', async () => {
  const { getPool } = await import('../src/db/database');
  const { modelPnl } = await import('../src/modules/pnl/pnl.service');
  const { computePnl } = await import('../src/modules/pnl/cost-engine');
  const P = 'pnl-test-profile';
  const R = { from: '2020-01-01', to: '2020-01-02' };

  it('period P&L per model with SB split, unallocated spend and the sheet formula', async () => {
    const c = await getPool().connect();
    try {
      await c.query('BEGIN');
      await c.query(`INSERT INTO product_master (asin, title, model_code, model_source) VALUES ('TSTAAAAAA1','A','TST-1','admin'),('TSTBBBBBB2','B','TST-2','admin')`);
      const up = (await c.query(
        `INSERT INTO retail_uploads (file_name, file_sha256, range_from, range_to, status) VALUES ('t.csv','x',$1,$2,'success') RETURNING id`, [R.from, R.to])).rows[0].id;
      // TST-1: ₹2,360 ASP × 100 units; TST-2: ₹1,180 × 50
      await c.query(`INSERT INTO fact_retail_period (upload_id, asin, range_from, range_to, ordered_revenue, ordered_units, customer_returns)
                     VALUES ($1,'TSTAAAAAA1',$2,$3,236000,100,10),($1,'TSTBBBBBB2',$2,$3,59000,50,5)`, [up, R.from, R.to]);
      for (const date of [R.from, R.to]) {
        await c.query(`INSERT INTO fact_campaign_daily (profile_id, date, ad_product, campaign_id, cost, sales) VALUES ($1,$2,'SP','C1',1,1)`, [P, date]);
      }
      // SP ad on TST-1; SB ad on both ASINs (split 50/50); SB ad without ASINs → unallocated
      await c.query(`INSERT INTO fact_adv_product_daily (profile_id, date, ad_product, campaign_id, ad_group_id, ad_id, asin, clicks, cost, purchases, sales, units) VALUES
        ($1,$2,'SP','C1','G1','AD1','TSTAAAAAA1',400,8000,20,47200,20),
        ($1,$2,'SB','C2','G2','AD2',NULL,100,2000,4,9440,4),
        ($1,$2,'SB','C3','G3','AD3',NULL,10,300,0,0,0)`, [P, R.from]);
      await c.query(`INSERT INTO snap_entity (profile_id, ad_product, entity_type, entity_id, campaign_id, ad_group_id, label, state, attrs, attrs_hash, valid_from)
                     VALUES ($1,'SB','ad','AD2','C2','G2','x','ENABLED',$2::jsonb,'h',NOW())`, [P, JSON.stringify({ asins: ['TSTAAAAAA1', 'TSTBBBBBB2'] })]);
      await c.query(`INSERT INTO private.cogs_asin (asin, cogs_per_unit, effective_from) VALUES ('TSTAAAAAA1', 900, '2019-01-01')`);

      const r = await modelPnl(c, P, R);
      expect(r.periodPnlAvailable).toBe(true);
      expect(r.unallocated.spend).toBeCloseTo(300);
      const m1 = r.models.find(m => m.modelCode === 'TST-1')!;
      const m2 = r.models.find(m => m.modelCode === 'TST-2')!;
      expect(m1.ad.spend).toBeCloseTo(8000 + 1000);   // SP + half of SB
      expect(m2.ad.spend).toBeCloseTo(1000);
      expect(r.totals.adSpend).toBeCloseTo(8000 + 2000 + 300);

      // Sheet formula: ASP ex-GST − commission (on GST-incl. ASP) − COGS − ad spend/unit − ₹100
      const asp = 2360, exGst = asp / 1.18, comm = asp * 0.23, adPerUnit = 9000 / 100;
      expect(m1.pnl!.pnlPerUnit).toBeCloseTo(exGst - comm - 900 - adPerUnit - 100, 6);
      expect(m1.pnl!.totalPnl).toBeCloseTo((exGst - comm - 900 - adPerUnit - 100) * 100, 4);
      expect(m1.pnl).not.toHaveProperty('cogsPerUnit');
      expect(m1.retail!.returnRate).toBeCloseTo(0.1);
      expect(m2.hasCogs).toBe(false);
      expect(m2.pnl!.status).toBe('NO_COST_DATA');
      expect(r.totals.totalPnl).toBeCloseTo(m1.pnl!.totalPnl!, 6); // only models with COGS count
      expect(m1.pnl!.status).toBe(computePnl({ revenue: 236000, units: 100, adSpend: 9000, adSales: 47200 + 4720, adOrders: 22, adClicks: 450, adUnits: 22, cogsPerUnit: 900 }).status);

      // A range the retail data doesn't fully cover → unit economics only, no totals
      const partial = await modelPnl(c, P, { from: R.from, to: '2020-01-05' });
      expect(partial.periodPnlAvailable).toBe(false);
      const p1 = partial.models.find(m => m.modelCode === 'TST-1')!;
      expect(p1.pnl!.totalPnl).toBeNull();
      expect(p1.pnl!.breakEvenAcos).toBeCloseTo((exGst - comm - 900 - 100) / asp, 6);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
