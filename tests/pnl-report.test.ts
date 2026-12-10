import { describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { categoryFor } from '../src/modules/products/category';

describe('categoryFor (dashboard category names from titles)', () => {
  const cases: Array<[string, string, string]> = [
    ['D-1200', 'DIGIMORE 10W Voice Amplifier for Teachers w/Wired Headset Mic | 12Hrs Battery', 'Portable Amplifier Speaker'],
    ['D-1362', 'Digimore PartyBox 120W Portable Karaoke Bluetooth Speaker with Wireless Mic | Dual', 'BT Speaker'],
    ['D-12W', 'DIGIMORE 240W Trolley Speaker w/ 2 Wireless Mics | 12" BoomBass', 'BT Speaker'],
    ['D-460 LITE', 'DIGIMORE Wireless Lavalier Microphone Latest 2026 Edition | Mic with Noise Reduction', 'Lavalier Mic'],
    ['D-470 3.5MM', 'DIGIMORE Lavalier Microphone | Omnidirectional Clip-On Mic', 'Lavalier Mic'],
    ['D-315', 'DIGIMORE Wireless Microphone System | 2 Handheld Mics | 150Ft Range', 'Wireless Microphone'],
    ['D-342', 'DIGIMORE UHF Wireless Headset Microphone | 160ft Range', 'Wireless Microphone'],
    ['D-430', 'DIGIMORE Condenser Mic for Singing with V8 Sound Card | Condenser Microphone Kit', 'Condenser Microphone Kit'],
    ['D-440', 'DIGIMORE Condenser Microphone Kit w/Studio Monitoring Headphones | 16-Bit', 'Condenser Microphone Kit'],
    ['D-1030', 'DIGIMORE Professional Dynamic Microphone for Singing, Live Performance & Vocals | Cardioid', 'Wired Dynamic Mic'],
    ['D-255', 'DIGIMORE 7 Channel Audio Mixer, Mixing Console with USB Audio mp3 and 48V Phantom Power, S', 'Audio Mixer'],
    ['D-25 A', 'Digimore Class-H Amplifier | 650Wx2 @ 8Ω', 'Power Amplifier'],
    ['DA-150XE', 'Digimore 160W Max/150W RMS PA Amplifier | BT 5.3/USB/FM/TF | 5 Mic in', 'PA Amplifier'],
    ['D-710', 'DIGIMORE Wireless XLR Transmitter and Receiver | Up to 100ft Range', 'Wireless Connectors'],
    ['DWS-20M BLACK', 'DIGIMORE 20W Wall Speaker | Speaker with 1" Tweeter', 'Installation Speaker'],
    ['D-110', 'DIGIMORE D-110 Microphone Arm Stand, Adjustable Suspension Boom Scissor Mic Stand | Mic Cl', 'Accessories'],
    ['DZA-7000 RAGNAR PRO', '', 'PA Amplifier']
  ];
  it.each(cases)('%s → %s', (code, title, expected) => expect(categoryFor(code, title)).toBe(expected));
  it('an admin category from the Cost Master wins', () => expect(categoryFor('D-1200', 'Voice Amplifier', 'Teacher Range')).toBe('Teacher Range'));
});

const d = env.DATABASE_URL ? describe : describe.skip;

d('pnlReport (synthetic data, rolled back)', async () => {
  const { getPool } = await import('../src/db/database');
  const { pnlReport } = await import('../src/modules/pnl/pnl-report.service');
  const P = 'pnl-report-test';

  it('matches ad spend to retail days, keeps unsold and unallocated spend, excludes uncosted models', async () => {
    const c = await getPool().connect();
    try {
      await c.query('BEGIN');
      await c.query(`INSERT INTO product_master (asin, title, model_code, model_source) VALUES
        ('RPTAAAAAA1','DIGIMORE Voice Amplifier','RPT-1','admin'),('RPTBBBBBB2','DIGIMORE Dynamic Microphone','RPT-2','admin'),('RPTCCCCCC3','DIGIMORE Party Speaker','RPT-3','admin')`);
      // Retail covers 2020-03-01..02 only; the period asked is 01..05.
      const up = (await c.query(`INSERT INTO retail_uploads (file_name, file_sha256, range_from, range_to, status) VALUES ('t.csv','x','2020-03-01','2020-03-02','success') RETURNING id`)).rows[0].id;
      await c.query(`INSERT INTO fact_retail_period (upload_id, asin, range_from, range_to, ordered_revenue, ordered_units, customer_returns)
                     VALUES ($1,'RPTAAAAAA1','2020-03-01','2020-03-02',236000,100,10),($1,'RPTBBBBBB2','2020-03-01','2020-03-02',11800,10,0)`, [up]);
      for (const ap of ['SP', 'SB']) for (const date of ['2020-03-01', '2020-03-02', '2020-03-03'])
        await c.query(`INSERT INTO fact_campaign_daily (profile_id, date, ad_product, campaign_id, cost, sales) VALUES ($1,$2,$3,'C-'||$3,1,1)`, [P, date, ap]);
      await c.query(`INSERT INTO fact_adv_product_daily (profile_id, date, ad_product, campaign_id, ad_group_id, ad_id, asin, clicks, cost, purchases, sales, units) VALUES
        ($1,'2020-03-01','SP','C1','G1','A1','RPTAAAAAA1',400,8000,20,47200,20),
        ($1,'2020-03-03','SP','C1','G1','A1','RPTAAAAAA1',100,5000,5,10000,5),   -- outside retail days: must be ignored
        ($1,'2020-03-01','SP','C1','G1','A2','RPTBBBBBB2',50,700,1,1180,1),
        ($1,'2020-03-02','SP','C1','G1','A3','RPTCCCCCC3',60,1500,0,0,0),        -- ads, no sales
        ($1,'2020-03-02','SB','C2','G2','A4',NULL,10,300,0,0,0)`, [P]);   // unallocated
      await c.query(`INSERT INTO private.cogs_asin (asin, cogs_per_unit, effective_from) VALUES ('RPTAAAAAA1',900,'2019-01-01')`);

      const r = await pnlReport(c, P, { from: '2020-03-01', to: '2020-03-05' });
      expect(r.coverage).toMatchObject({ totalDays: 5, retailDays: 2, adComplete: true });
      const m1 = r.models.find(m => m.modelCode === 'RPT-1')!;
      const m2 = r.models.find(m => m.modelCode === 'RPT-2')!;
      const m3 = r.models.find(m => m.modelCode === 'RPT-3')!;
      expect(m1.adSpend).toBeCloseTo(8000);
      const asp = 2360, unit = asp / 1.18 - asp * 0.23 - 900 - 100 - 80;
      expect(m1.pnl).toBeCloseTo(unit * 100, 4);
      expect(m1.category).toBe('Portable Amplifier Speaker');
      expect(m2.pnl).toBeNull();                       // no cost
      expect(m3).toMatchObject({ status: 'NO_SALES', pnl: -1500, lossReason: 'no_sales' });

      const s = r.summary;
      expect(s.adSpend).toBeCloseTo(8000 + 700 + 1500 + 300);
      expect(s.adSpendInPnl).toBeCloseTo(8000 + 1500 + 300); // RPT-2's spend leaves with its sales
      expect(s.pnl).toBeCloseTo(unit * 100 - 1500 - 300, 4);
      expect(s.margin).toBeCloseTo(s.pnl / 236000, 8);
      expect(s.modelsWithoutCost).toBe(1);
      expect(r.categories.find(x => x.category === 'BT Speaker')!.pnl).toBeCloseTo(-1500);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
