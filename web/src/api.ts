/** Thin fetch wrapper: same-origin cookies, JSON, typed errors. */
export class ApiError extends Error {
  constructor(public status: number, message: string, public body: unknown = null) { super(message); }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    credentials: 'same-origin',
    ...init,
    // JSON bodies only: FormData must let the browser set its multipart boundary.
    headers: { ...(typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...init.headers }
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (body as { error?: string }).error ?? `Request failed (${res.status})`, body);
  return body as T;
}

/** Vercel rejects request bodies over 4.5 MB, so one file per request and a little room for the form wrapping. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const TOO_LARGE = 'The file is larger than 4 MB, the most the hosted app can accept.';

// ---------- Contracts (mirror the backend responses) ----------
export type Role = 'director' | 'ads_manager';
export type User = { id: number; email: string; displayName: string; role: Role };

export type AdKpis = {
  impressions: number; clicks: number; spend: number; orders: number; sales: number;
  ctr: number | null; cpc: number | null; cvr: number | null; acos: number | null; roas: number | null; costPerOrder: number | null;
};
export type Business = {
  totalSales: number | null; tacos: number | null; adSalesShare: number | null; organicSales: number | null; returnRate: number | null;
  coverage: { coveredDays: number; totalDays: number; complete: boolean };
};
export type Segment = { text: string } | { value: string; tone?: 'good' | 'bad' | 'neutral' };
export type AttentionItem = {
  id: number; rule_key: string; severity: 'critical' | 'attention' | 'opportunity'; intent: string; entity_type: string;
  entity_label: string | null; impact_inr_per_week: number | null; explanation: string; first_seen_at: string;
};

export type CommandCenter = {
  period: { from: string; to: string; days: number; compare: { from: string; to: string } };
  kpis: {
    current: { ad: AdKpis; business: Business };
    previous: { ad: AdKpis; business: Business };
    change: { ad: Record<keyof AdKpis, number | null>; tacos: number | null; totalSales: number | null };
  };
  byAdProduct: Array<AdKpis & { adProduct: 'SP' | 'SB' | 'SD' }>;
  daily: Array<AdKpis & { date: string; maturing: boolean }>;
  dataMaturity: { maturingDays: string[]; note: string | null };
  freshness: {
    sources: Array<{ source: string; last_success_at: string | null; last_attempt_at: string | null; has_error: boolean }>;
    latestReportDate: string | null; pendingReportJobs: number; failedReportJobs7d: number;
  };
  targetAcos: number;
  briefing: { headline: Segment[]; lines: Segment[][] };
  attention: { items: AttentionItem[]; counts: Partial<Record<AttentionItem['severity'], number>> };
};

export type ProfitStatus = 'SCALE' | 'MAINTAIN' | 'OPTIMISE' | 'REDUCE' | 'PAUSE' | 'INSUFFICIENT_DATA' | 'NO_COST_DATA';
/** Director: full P&L rows. */
export type ModelPnl = {
  modelCode: string; hasCogs: boolean;
  ad: { spend: number; sales: number; acos: number | null };
  pnl: { status: ProfitStatus; breakEvenAcos: number | null; totalPnl: number | null } | null;
};
export type PnlResponse = { periodPnlAvailable: boolean; models: ModelPnl[]; unallocated: { spend: number }; totals: { totalPnl: number | null } };
/** Ads manager: allow-listed guidance rows. */
export type ModelGuidance = { modelCode: string; ad: { spend: number; sales: number; acos: number | null }; status: ProfitStatus; acosCeiling: number | null; guidance: string };
export type GuidanceResponse = { models: ModelGuidance[]; unallocatedSpend: number };

// ---------- Director P&L report (contains COGS-derived figures; Director-only endpoints) ----------
export type ReportStatus = ProfitStatus | 'NO_SALES';
export type ReportModel = {
  modelCode: string; category: string; title: string | null; asins: number;
  revenue: number; units: number; returns: number; returnRate: number | null; asp: number | null;
  adSpend: number; adSales: number; adOrders: number; acos: number | null; tacos: number | null; adSalesShare: number | null;
  cogsPerUnit: number | null; commissionPerUnit: number | null; preAdPerUnit: number | null; adSpendPerUnit: number | null;
  pnlPerUnit: number | null; pnl: number | null; margin: number | null; breakEvenAcos: number | null;
  status: ReportStatus; lossReason: 'before_ads' | 'ads' | 'no_sales' | null; missingCostAsins: string[];
};
export type ReportCategory = {
  category: string; models: number; revenue: number; units: number; adSpend: number; adSales: number;
  pnl: number; costedRevenue: number; lossModels: number; share: number | null; margin: number | null; tacos: number | null;
};
export type PnlReport = {
  period: { from: string; to: string };
  coverage: { totalDays: number; retailDays: number; segments: Array<{ from: string; to: string; grain: Grain }>; adDataFrom: string | null; adDataTo: string | null; adComplete: boolean };
  summary: {
    revenue: number; revenueExGst: number; units: number; returns: number; commission: number; cogs: number; logistics: number;
    adSpend: number; adSpendInPnl: number; adSales: number; unallocatedAdSpend: number; adSpendFromStatements: number; pnl: number; margin: number | null;
    tacos: number | null; acos: number | null; revenueWithoutCost: number; modelsWithoutCost: number; adSpendWithoutCost: number; lossModels: number;
  };
  categories: ReportCategory[];
  models: ReportModel[];
  notes: string[];
};
export type TrendMonth = {
  month: string; from: string; to: string; daysInMonth: number; retailDays: number; adComplete: boolean;
  revenue: number | null; units: number | null; adSpendCovered: number; adSalesCovered: number;
  pnl: number | null; margin: number | null; tacos: number | null;
  /** Whole-month ad spend; from the billing statement when the API lacks days (then ad sales are unknown: null). */
  adSpendMonth: number; adSalesMonth: number | null;
  adSource: AdSource;
  /** Report types the month is built from; ids of longer reports (quarter / year to date) that contain it. */
  grains: Grain[]; insideReports: number[];
};
/** Where a month's ad spend comes from: complete Ads API data, a billing statement, or incomplete API data. */
export type AdSource = 'api' | 'statement' | 'api_partial' | 'none';
export type AdProduct = 'SP' | 'SB' | 'SD';
export type StatementMonth = {
  month: string; daysInMonth: number;
  statement: null | {
    id: number; fileName: string; statementDate: string | null; period: { from: string; to: string }; totalInr: number; campaigns: number;
    byProduct: Record<AdProduct, number>; importedAt: string;
    allocation: { api_asins: number; ad_asins: number; campaign_name: number; unallocated: number };
  };
  api: { spend: number; byProduct: Record<AdProduct, { spend: number; days: number }>; complete: boolean };
  matched: null | { campaigns: number; billed: number; api: number };
  source: AdSource;
  /** Whole-month spend the P&L uses (API cost + statement top-up), and the statement part of it. */
  used: number; fromStatement: number;
};
export type StatementImport = {
  fileName: string; status: 'imported' | 'replaced' | 'duplicate' | 'failure'; statementId: number | null; spendMonth: string | null;
  period: { from: string; to: string } | null; totalInr: number | null; campaigns: number; replacedFile: string | null;
  issues: Array<{ level: 'error' | 'warning'; message: string }>;
};
/** Vendor Central report type an upload is stored as. */
export type Grain = 'day' | 'week' | 'month' | 'quarter' | 'year' | 'custom';
export type LongReport = { id: number; grain: Grain; from: string; to: string; fileName: string; revenue: number };
export type PnlTrend = { months: TrendMonth[]; reports: LongReport[]; adDataFrom: string | null };
export const GRAIN_LABEL: Record<Grain, string> = { day: 'Daily', week: 'Weekly', month: 'Monthly', quarter: 'Quarterly', year: 'Yearly', custom: 'Custom range' };
