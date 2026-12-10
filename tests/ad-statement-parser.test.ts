import { describe, expect, it } from 'vitest';
import { billedMonth, parseDmyText, parseStatementText } from '../src/modules/ad-statements/statement-parser';
import { byMonth, chooseSources, modelsInName, type ApiCoverage } from '../src/modules/ad-statements/statement-spend';

// Shaped like the text pdf extraction returns for a real Global Billing Statement (ids are made up).
const SUMMARY = `Statement Information
Account ID amzn1.ads-account.g.test
Statement number monthly_statement_2026_11_amzn1.ads-account.g.test
Statement date 12-Nov-2026
Statement period 01-Oct-2026 - 31-Oct-2026
Currency USD
Statement Summary
Country Invoice ID Invoice Issue Date Campaign
Charges (excl tax) Adjustments Promotions Taxes Fees Total Invoice
Amount
India INV-69 02-Oct-2026 30.00 USD
2,600.50 INR - - - - 30.00 USD
2,600.50 INR
India Subtotal 30.00 USD
2,600.50 INR - - - - 30.00 USD
2,600.50 INR
Total Campaign Charges 30.00 USD
GLOBAL BILLING STATEMENT`;
const PAGE2 = `Single-Country Campaign Details
Country Name: India | Total Campaign Charges: 30.00 USD
Campaign Name Campaign Type Campaign ID Amount (excl tax) Invoice ID
Condenser Microphone Kits - D-
430 - SP - Key - Gen - Exact SPONSORED PRODUCTS 421521705199433 13.00 USD
1,100.25 INR INV-69
Wireless Mic_D440 D450
D460_SB_KEY_Generic_Phrase_[
YouTube]_PC
SPONSORED BRANDS 447123968513574 12.00 USD
1,000.00 INR INV-69`;
const PAGE3 = `Campaign Name Campaign Type Campaign ID Amount (excl tax) Invoice ID
BT Speaker - D-1362 Pro - SP -
GEN - Exact SPONSORED DISPLAY 248911899382847 5.00 USD
500.25 INR INV-69`;

describe('billing statement parser', () => {
  it('reads header, invoices and every campaign row across pages', () => {
    const r = parseStatementText([SUMMARY, PAGE2, PAGE3]);
    expect(r.hasErrors).toBe(false);
    expect(r.period).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(r.statementDate).toBe('2026-11-12');
    expect(r.invoices).toEqual([{ id: 'INV-69', issued: '2026-10-02' }]);
    expect(r.spendMonth).toBe('2026-09-01'); // the invoice issued on 2 Oct bills September
    expect(r.totalInr).toBe(2600.5);
    expect(r.campaigns.map(c => [c.adProduct, c.campaignId, c.inr])).toEqual([
      ['SP', '421521705199433', 1100.25], ['SB', '447123968513574', 1000], ['SD', '248911899382847', 500.25]
    ]);
    expect(r.campaigns[0].name).toBe('Condenser Microphone Kits - D-430 - SP - Key - Gen - Exact');
    expect(r.campaigns[1].name).toBe('Wireless Mic_D440 D450 D460_SB_KEY_Generic_Phrase_[YouTube]_PC');
    expect(r.campaigns[2].name).toBe('BT Speaker - D-1362 Pro - SP - GEN - Exact');
  });

  it('fails when rows do not add up to the statement total', () => {
    const r = parseStatementText([SUMMARY, PAGE2]); // page 3 missing
    expect(r.hasErrors).toBe(true);
    expect(r.issues.some(i => /add up/.test(i.message))).toBe(true);
  });

  it('rejects files that are not statements', () => {
    const r = parseStatementText(['Some other PDF']);
    expect(r.hasErrors).toBe(true);
    expect(r.campaigns).toEqual([]);
  });

  it('ties only early-month invoices to the previous month', () => {
    expect(billedMonth(['2026-01-02'])).toBe('2025-12-01');
    expect(billedMonth(['2026-10-15'])).toBeNull(); // threshold billing
    expect(billedMonth(['2026-10-02', '2026-11-02'])).toBeNull();
    expect(billedMonth([])).toBeNull();
    expect(parseDmyText('31-Feb-2026')).toBeNull();
  });
});

describe('statement spend allocation helpers', () => {
  const codes = ['D-430', 'D-440', 'D-450', 'D-460', 'D-1362', 'D-1362 PRO', 'D-1210B', 'D-1210P', 'D-12100', 'DA-120X'];
  it('finds model codes in campaign names', () => {
    expect(modelsInName('Condenser Microphone Kits - D-430 - SP - CAT', codes)).toEqual(['D-430']);
    expect(modelsInName('Wireless Mic_D440 D450 D460_SB_KEY', codes)).toEqual(['D-440', 'D-450', 'D-460']);
    expect(modelsInName('BT Speaker - D-1362 Pro - SP - GEN', codes)).toEqual(['D-1362 PRO']);
    expect(modelsInName('BT Speaker - D-1362 - SP - PAT', codes)).toEqual(['D-1362']);
    expect(modelsInName('PA Speaker_D1210_SP_KEY', codes).sort()).toEqual(['D-1210B', 'D-1210P']);
    expect(modelsInName('Digimore - Brand Keywords - Store Front', codes)).toEqual([]);
  });

  it('splits ranges by month', () => {
    expect(byMonth([{ from: '2026-01-20', to: '2026-03-05' }])).toEqual([
      { from: '2026-01-20', to: '2026-01-31', month: '2026-01-01' },
      { from: '2026-02-01', to: '2026-02-28', month: '2026-02-01' },
      { from: '2026-03-01', to: '2026-03-05', month: '2026-03-01' }
    ]);
  });

  it('uses complete API data, else API plus a statement top-up (pro-rated), else partial API', () => {
    const cov: ApiCoverage = new Map([['SP', { first: '2026-09-08', last: '2026-12-06' }], ['SB', { first: '2026-10-08', last: '2026-12-06' }]]);
    const s = chooseSources([{ from: '2026-08-16', to: '2026-12-05' }], cov, new Set(['2026-08-01', '2026-09-01']));
    expect(s).toEqual([
      { kind: 'statement', from: '2026-08-16', to: '2026-08-31', month: '2026-08-01', factor: 16 / 31, fill: ['SP', 'SB', 'SD'] },
      // SP from 8 Sep comes from the API; the statement tops up SP's first week and all of SB and SD.
      { kind: 'statement', from: '2026-09-01', to: '2026-09-30', month: '2026-09-01', factor: 1, fill: ['SP', 'SB', 'SD'] },
      { kind: 'api_partial', from: '2026-10-01', to: '2026-10-31' }, // SB starts 8 Oct, no October statement
      { kind: 'api', from: '2026-11-01', to: '2026-12-05' }
    ]);
  });
});
