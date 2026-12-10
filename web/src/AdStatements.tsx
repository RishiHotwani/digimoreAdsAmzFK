import { useRef, useState, type ChangeEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, MAX_UPLOAD_BYTES, TOO_LARGE, type AdSource, type StatementImport, type StatementMonth } from './api';
import { inr, monthLabel } from './format';

const SOURCE_LABEL: Record<AdSource, string> = {
  api: 'Ads API', statement: 'Statement', api_partial: 'API (incomplete)', none: 'No data'
};
const RESULT_LABEL: Record<StatementImport['status'], string> = {
  imported: 'Imported', replaced: 'Replaced the earlier statement', duplicate: 'Already imported', failure: 'Not imported'
};

const notImported = (fileName: string, message: string): StatementImport => ({
  fileName, status: 'failure', statementId: null, spendMonth: null, period: null, totalInr: null, campaigns: 0, replacedFile: null,
  issues: [{ level: 'error', message }]
});

/** One file per request, so a batch of statements never exceeds the host's request size limit. */
async function importOne(file: File): Promise<StatementImport[]> {
  if (file.size > MAX_UPLOAD_BYTES) return [notImported(file.name, TOO_LARGE)];
  const body = new FormData();
  body.append('files', file);
  try {
    return (await api<{ results: StatementImport[] }>('/ad-statements', { method: 'POST', body })).results;
  } catch (err) {
    const results = err instanceof ApiError && err.status === 422 ? (err.body as { results?: StatementImport[] } | null)?.results : undefined;
    return results ?? [notImported(file.name, err instanceof Error ? err.message : 'Upload failed.')];
  }
}

/**
 * Amazon Ads monthly billing statements: the ad-spend source for months the Ads API can no longer sync.
 * Shows, per month, what was billed next to what the API holds and which one the P&L uses.
 */
export function AdStatements({ open }: { open: boolean }) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<StatementImport[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const months = useQuery({ queryKey: ['ad-statements'], queryFn: () => api<{ months: StatementMonth[] }>('/ad-statements'), enabled: open });

  async function upload(e: ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])];
    if (!files.length) return;
    setBusy(true); setError(null); setResults(null);
    try {
      const done: StatementImport[] = [];
      for (const f of files) { done.push(...await importOne(f)); setResults([...done]); }
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
      for (const k of ['ad-statements', 'pnl-trend', 'pnl-report']) qc.invalidateQueries({ queryKey: [k] });
    }
  }

  async function remove(m: StatementMonth) {
    if (!m.statement || !confirm(`Remove the statement for ${monthLabel(m.month, true)} spend (${m.statement.fileName})?`)) return;
    await api(`/ad-statements/${m.statement.id}`, { method: 'DELETE' }).catch(err => setError(err instanceof Error ? err.message : 'Delete failed.'));
    for (const k of ['ad-statements', 'pnl-trend', 'pnl-report']) qc.invalidateQueries({ queryKey: [k] });
  }

  const rows = months.data?.months.filter(m => m.statement || m.api.spend > 0) ?? [];
  return (
    <>
      <p className="dialog__intro">
        In Amazon Ads, open <strong>Billing → Statements</strong> and download the monthly <strong>Global Billing Statement</strong> PDFs. The P&L always uses Ads API costs where the API has them;
        it only reaches back about two to three months, so a statement fills the days and ad types the API lacks (each campaign’s bill minus what the API already holds). Each statement bills the <strong>previous</strong> month’s clicks: the one dated 12 November (period October) is September’s spend.
        Statements have spend per campaign but no ad sales, so ACOS isn’t shown where they are used.
      </p>

      <label className="dropzone">
        <input ref={fileRef} type="file" accept=".pdf" multiple onChange={upload} disabled={busy} />
        <span className="dropzone__main">{busy ? 'Reading statements…' : 'Choose one or more statement PDFs'}</span>
        <span className="dropzone__sub">Each statement is checked against its own total. A newer statement for the same month replaces the old one.</span>
      </label>

      {error && <p className="form-error" role="alert">{error}</p>}
      {results && (
        <ul className="results" aria-live="polite">
          {results.map((r, i) => (
            <li key={i} className={r.status === 'failure' ? 'warn' : undefined}>
              <strong>{r.fileName}</strong>: {RESULT_LABEL[r.status]}
              {r.spendMonth && r.status !== 'failure' && <> · {monthLabel(r.spendMonth, true)} spend, {inr(r.totalInr)} across {r.campaigns} campaigns</>}
              {r.status === 'failure' && r.issues.length > 0 && <> · {r.issues.filter(x => x.level === 'error').map(x => x.message).join(' ')}</>}
            </li>
          ))}
        </ul>
      )}

      <section>
        <h3 className="h-small">Ad spend by month</h3>
        {months.isPending ? <p className="check__note">Loading…</p> : rows.length === 0 ? <p className="check__note">No statements or API data yet.</p> : (
          <table className="table table--tight">
            <thead>
              <tr>
                <th scope="col">Spend month</th><th scope="col" className="r">Billed</th><th scope="col" className="r">Ads API</th>
                <th scope="col" className="r" title="Days of API data: Sponsored Products / Brands / Display">API days SP/SB/SD</th>
                <th scope="col" className="r">P&L uses</th><th scope="col">Source</th><th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(m => {
                const d = m.api.byProduct;
                const diff = m.statement && m.api.complete ? m.api.spend / m.statement.totalInr - 1 : null;
                return (
                  <tr key={m.month}>
                    <th scope="row">{monthLabel(m.month)}</th>
                    <td className="r" title={m.statement ? `${m.statement.fileName} · SP ${inr(m.statement.byProduct.SP)} · SB ${inr(m.statement.byProduct.SB)} · SD ${inr(m.statement.byProduct.SD)}` : undefined}>
                      {m.statement ? inr(m.statement.totalInr) : <span className="muted">—</span>}
                    </td>
                    <td className="r" title={diff !== null ? `${diff >= 0 ? '+' : ''}${(diff * 100).toFixed(1)}% vs billed` : undefined}>
                      {m.api.spend > 0 ? inr(m.api.spend) : <span className="muted">—</span>}
                    </td>
                    <td className={`r${m.api.complete ? '' : ' muted'}`}>{d.SP.days}/{d.SB.days}/{d.SD.days} of {m.daysInMonth}</td>
                    <td className="r" title={m.fromStatement > 0 ? `${inr(m.used - m.fromStatement)} API + ${inr(m.fromStatement)} from the statement` : undefined}>{m.used > 0 ? inr(m.used) : <span className="muted">—</span>}</td>
                    <td className={m.source === 'api_partial' || m.source === 'none' ? 'warn' : undefined}>
                      {m.source === 'statement' && m.api.spend > 0 ? 'API + statement' : SOURCE_LABEL[m.source]}
                    </td>
                    <td>{m.statement && <button type="button" className="link-btn" onClick={() => void remove(m)}>Remove</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="check__note">
          “API (incomplete)” means some days or ad types are missing from the API and no statement covers the month yet: upload that month’s statement once Amazon issues it (around the 12th of the month after next).
        </p>
      </section>
    </>
  );
}
