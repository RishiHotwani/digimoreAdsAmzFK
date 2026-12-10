/**
 * Parser for Amazon Ads "Global Billing Statement" PDFs (monthly_statement_YYYY_MM_<account>).
 *
 * Page 1 carries the statement header:
 *   Statement number monthly_statement_2026_11_amzn1.ads-account...
 *   Statement date 12-Nov-2026
 *   Statement period 01-Oct-2026 - 31-Oct-2026     ← the month the spend belongs to
 *   India Subtotal 40,516.97 USD \n 3,436,706.57 INR ...
 * Pages 2+ list one row per campaign:
 *   <campaign name, wrapped over 1-4 lines> SPONSORED PRODUCTS <campaign id> 13.63 USD \n 1,156.38 INR <invoice id>
 *
 * The statement is named after the month it is issued in, so "November statement" = October spend.
 */

export type AdProduct = 'SP' | 'SB' | 'SD';

export type StatementCampaign = {
  campaignId: string;
  name: string;
  adProduct: AdProduct;
  usd: number;
  inr: number;
  invoiceId: string;
};

export type StatementIssue = { level: 'error' | 'warning'; message: string };

export type ParsedStatement = {
  accountId: string | null;
  statementNumber: string | null;
  statementDate: string | null;
  period: { from: string; to: string } | null;
  /** Invoices on the summary page, with the date each was issued. */
  invoices: { id: string; issued: string }[];
  /**
   * First day of the month whose clicks the statement bills. Amazon issues the monthly invoice around the 2nd
   * and it charges the previous month, so a statement for "01-Oct - 31-Oct" bills September. Null when the
   * invoices were not issued early in a month (threshold billing), as they then cannot be tied to one month.
   */
  spendMonth: string | null;
  /** INR total for India from the summary page; null when not found. */
  totalInr: number | null;
  totalUsd: number | null;
  campaigns: StatementCampaign[];
  issues: StatementIssue[];
  hasErrors: boolean;
};

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

/** "01-Oct-2026" → "2026-10-01"; null when invalid. */
export function parseDmyText(s: string): string | null {
  const m = s.trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (!m) return null;
  const mon = MONTHS[m[2].toLowerCase()];
  if (!mon) return null;
  const d = new Date(Date.UTC(Number(m[3]), mon - 1, Number(m[1])));
  if (d.getUTCMonth() !== mon - 1) return null;
  return d.toISOString().slice(0, 10);
}

const num = (s: string) => Number(s.replace(/,/g, ''));

const TYPE: Record<string, AdProduct> = { PRODUCTS: 'SP', BRANDS: 'SB', DISPLAY: 'SD' };

const ROW_RE =
  /SPONSORED\s+(PRODUCTS|BRANDS|DISPLAY)\s+(\d{5,20})\s+(-?[\d,]+\.\d{2})\s+USD\s+(-?[\d,]+\.\d{2})\s+INR\s+(\S+)/g;

/** Lines that are page furniture, not part of a campaign name. */
const FURNITURE = [
  /^Campaign Name Campaign Type Campaign ID Amount \(excl tax\) Invoice ID$/,
  /^Single-Country Campaign Details$/,
  /^Country Name: .*$/,
  /^GLOBAL BILLING STATEMENT$/,
  /^Page \d+( of \d+)?$/i,
];

/** Parses the text of a statement: one string per page, as pdf text extraction returns it. */
export function parseStatementText(pages: string[]): ParsedStatement {
  const issues: StatementIssue[] = [];
  const all = pages.join('\n');
  const head = pages[0] ?? '';

  const accountId = head.match(/Account ID\s+(\S+)/)?.[1] ?? null;
  const statementNumber = head.match(/Statement number\s+(\S+)/)?.[1] ?? null;
  const dateText = head.match(/Statement date\s+(\S+)/)?.[1];
  const statementDate = dateText ? parseDmyText(dateText) : null;
  const pm = head.match(/Statement period\s+(\S+)\s+-\s+(\S+)/);
  const from = pm ? parseDmyText(pm[1]) : null;
  const to = pm ? parseDmyText(pm[2]) : null;
  const period = from && to ? { from, to } : null;
  if (!period) issues.push({ level: 'error', message: 'Statement period not found: is this an Amazon Ads billing statement?' });

  const invoices = [...head.matchAll(/^India\s+(\S+)\s+(\d{1,2}-[A-Za-z]{3}-\d{4})/gm)]
    .map((m) => ({ id: m[1], issued: parseDmyText(m[2]) }))
    .filter((i): i is { id: string; issued: string } => i.issued != null);
  const spendMonth = billedMonth(invoices.map((i) => i.issued));
  if (period && !invoices.length) {
    issues.push({ level: 'error', message: 'No invoice found on the summary page, so the month billed is unknown.' });
  } else if (period && !spendMonth) {
    issues.push({
      level: 'error',
      message: `Invoices were issued on ${invoices.map((i) => i.issued).join(', ')}; only monthly invoices (issued in the first week of a month) can be tied to a month of spend.`,
    });
  }

  const sub = head.match(/India Subtotal\s+(-?[\d,]+\.\d{2})\s+USD\s+(-?[\d,]+\.\d{2})\s+INR/);
  const totalUsd = sub ? num(sub[1]) : null;
  const totalInr = sub ? num(sub[2]) : null;
  if (!sub) issues.push({ level: 'warning', message: 'India subtotal not found on the summary page; campaign rows are not cross-checked.' });

  // Campaign rows live after the first "Campaign Name ..." header.
  const start = all.indexOf('Single-Country Campaign Details');
  const body = start >= 0 ? all.slice(start) : all;
  const campaigns: StatementCampaign[] = [];
  let last = 0;
  for (const m of body.matchAll(ROW_RE)) {
    const nameText = body
      .slice(last, m.index)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !FURNITURE.some((re) => re.test(l)))
      .join('\n');
    last = m.index! + m[0].length;
    campaigns.push({
      campaignId: m[2],
      name: joinWrapped(nameText),
      adProduct: TYPE[m[1]],
      usd: num(m[3]),
      inr: num(m[4]),
      invoiceId: m[5],
    });
  }
  if (period && campaigns.length === 0) issues.push({ level: 'error', message: 'No campaign rows found in the statement.' });

  // A campaign can appear once per invoice; merge them.
  const merged = new Map<string, StatementCampaign>();
  for (const c of campaigns) {
    const prev = merged.get(c.campaignId);
    if (prev) {
      prev.usd = round2(prev.usd + c.usd);
      prev.inr = round2(prev.inr + c.inr);
    } else merged.set(c.campaignId, { ...c });
  }
  const rows = [...merged.values()];

  if (totalInr != null && rows.length) {
    const sum = round2(rows.reduce((s, c) => s + c.inr, 0));
    // Each row is rounded to the paisa, so allow a rupee of drift.
    if (Math.abs(sum - totalInr) > 1) {
      issues.push({
        level: 'error',
        message: `Campaign rows add up to ₹${sum.toLocaleString('en-IN')} but the statement total is ₹${totalInr.toLocaleString('en-IN')}: some rows were not read.`,
      });
    }
  }
  if (/Adjustments\s+-?[\d,]+\.\d{2}/.test(head) || /Promotions\s+-?[\d,]+\.\d{2}/.test(head)) {
    issues.push({ level: 'warning', message: 'The statement has adjustments or promotions; only campaign charges are imported.' });
  }

  return {
    accountId, statementNumber, statementDate, period, invoices, spendMonth, totalInr, totalUsd,
    campaigns: rows, issues, hasErrors: issues.some((i) => i.level === 'error'),
  };
}

/**
 * pdf text extraction breaks long names at arbitrary points ("Condenser Microphone Kits - D-\n430 - SP").
 * Join with a space, except where the line ends in a character that joins words in these names.
 */
function joinWrapped(s: string): string {
  return s.split('\n').reduce((acc, line) => {
    if (!acc) return line;
    if (/\s-$/.test(acc)) return `${acc} ${line}`;
    return /[-_[(&+]$/.test(acc) || /^[\])]/.test(line) ? acc + line : `${acc} ${line}`;
  }, '');
}

/** All invoices issued in days 1-7 of the same month → first day of the month before. */
export function billedMonth(issued: string[]): string | null {
  if (!issued.length) return null;
  const months = new Set(issued.map((d) => d.slice(0, 7)));
  if (months.size !== 1 || issued.some((d) => Number(d.slice(8, 10)) > 7)) return null;
  const [y, m] = issued[0].split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 10);
}

const round2 = (n: number) => Math.round(n * 100) / 100;

type Unpdf = {
  getDocumentProxy(data: Uint8Array): Promise<unknown>;
  extractText(pdf: unknown, opts: { mergePages: false }): Promise<{ totalPages: number; text: string[] }>;
};

// unpdf ships ESM only; a Function-built import() survives the CommonJS build untouched.
const importEsm = new Function('s', 'return import(s)') as (s: string) => Promise<Unpdf>;

export async function parseStatementPdf(buf: Buffer): Promise<ParsedStatement> {
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return {
      accountId: null, statementNumber: null, statementDate: null, period: null, invoices: [], spendMonth: null, totalInr: null, totalUsd: null,
      campaigns: [], issues: [{ level: 'error', message: 'Not a PDF file.' }], hasErrors: true,
    };
  }
  const { getDocumentProxy, extractText } = await importEsm('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: false });
  return parseStatementText(text);
}
