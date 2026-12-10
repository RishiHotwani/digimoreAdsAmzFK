import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MAX_UPLOAD_BYTES, TOO_LARGE, api, ApiError, GRAIN_LABEL, type Grain } from './api';
import { inr, monthLabel, num, shortDate } from './format';
import { AdStatements } from './AdStatements';

type Issue = { level: 'error' | 'warning'; row?: number; asin?: string; message: string };
type Overlap = { id: number; range_from: string; range_to: string; file_name: string; grain: Grain };
type Preview = {
  uploadId: number; status: 'preview' | 'failure'; fileName: string; range: { from: string; to: string } | null;
  grain: Grain | null; reportLabel: string | null;
  rowsAccepted: number; rowsRejected: number;
  totals: { orderedRevenue: number; orderedUnits: number; shippedUnits: number; customerReturns: number; asins: number };
  newAsins: string[]; unmappedAsins: Array<{ asin: string; title: string | null }>;
  overlappingUploads: Overlap[]; keptAlongside: Overlap[];
  duplicateOfUploadId: number | null; issues: Issue[];
};
type UploadRow = {
  id: number; file_name: string; range_from: string | null; range_to: string | null; grain: Grain | null; status: string;
  rows_accepted: number | null; total_ordered_revenue: number | null; created_at: string;
};

const STATUS_LABEL: Record<string, string> = {
  success: 'Imported', warning: 'Imported with warnings', failure: 'Rejected', superseded: 'Replaced', preview: 'Not imported'
};
const range = (from: string | null, to: string | null) => (from && to ? (from === to ? shortDate(from) : `${shortDate(from)} to ${shortDate(to)}`) : 'Unknown dates');

/** Two-step retail import: the file is checked first (nothing counts yet), then imported on confirmation. */
export function RetailUploadDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const [busy, setBusy] = useState<null | 'checking' | 'importing'>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [tab, setTab] = useState<'retail' | 'statements'>('retail');

  const history = useQuery({ queryKey: ['retail-uploads'], queryFn: () => api<{ uploads: UploadRow[] }>('/retail/uploads'), enabled: open });
  const calendar = useQuery({ queryKey: ['retail-calendar'], queryFn: () => api<Calendar>('/retail/calendar'), enabled: open });

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  function reset() {
    setPreview(null); setError(null); setDone(null);
    if (fileRef.current) fileRef.current.value = '';
  }
  async function close() {
    // An unconfirmed check is discarded so it doesn't linger as "Not imported".
    if (preview?.status === 'preview') await api(`/retail/uploads/${preview.uploadId}`, { method: 'DELETE' }).catch(() => undefined);
    reset();
    onClose();
  }

  async function check(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (preview?.status === 'preview') await api(`/retail/uploads/${preview.uploadId}`, { method: 'DELETE' }).catch(() => undefined);
    setPreview(null); setError(null); setDone(null);
    if (file.size > MAX_UPLOAD_BYTES) { setError(TOO_LARGE); e.target.value = ''; return; }
    setBusy('checking');
    const body = new FormData();
    body.append('file', file);
    try {
      setPreview(await api<Preview>('/retail/uploads', { method: 'POST', body }));
    } catch (err) {
      // A rejected file comes back as 422 with the full preview; show its issues rather than a bare message.
      if (err instanceof ApiError && err.status === 422 && (err.body as Preview | null)?.issues) { setPreview(err.body as Preview); return; }
      setError(err instanceof Error ? err.message : 'The file could not be checked.');
    } finally {
      setBusy(null);
      qc.invalidateQueries({ queryKey: ['retail-uploads'] });
    }
  }

  async function importIt() {
    if (!preview) return;
    setBusy('importing'); setError(null);
    try {
      await api(`/retail/uploads/${preview.uploadId}/commit`, { method: 'POST', body: JSON.stringify({ replace: preview.overlappingUploads.length > 0 }) });
      setDone(`Imported the ${preview.grain ? GRAIN_LABEL[preview.grain].toLowerCase() : ''} report for ${range(preview.range?.from ?? null, preview.range?.to ?? null)}.`);
      setPreview(null);
      if (fileRef.current) fileRef.current.value = '';
      qc.invalidateQueries({ queryKey: ['command-center'] });
      qc.invalidateQueries({ queryKey: ['retail-uploads'] });
      qc.invalidateQueries({ queryKey: ['retail-calendar'] });
      qc.invalidateQueries({ queryKey: ['pnl-trend'] });
      qc.invalidateQueries({ queryKey: ['pnl-report'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setBusy(null);
    }
  }

  const errors = preview?.issues.filter(i => i.level === 'error') ?? [];
  const warnings = preview?.issues.filter(i => i.level === 'warning') ?? [];
  const replacing = (preview?.overlappingUploads.length ?? 0) > 0;

  return (
    <dialog ref={ref} className="dialog" aria-labelledby="retail-title" onCancel={e => { e.preventDefault(); void close(); }}>
      <div className="dialog__head">
        <h2 id="retail-title">Upload data</h2>
        <button type="button" className="dialog__x" aria-label="Close" onClick={() => void close()}>×</button>
      </div>

      <div className="dialog__tabs" role="tablist" aria-label="What to upload">
        <button type="button" role="tab" id="tab-retail" aria-selected={tab === 'retail'} aria-controls="panel-upload" onClick={() => setTab('retail')}>Retail sales</button>
        <button type="button" role="tab" id="tab-statements" aria-selected={tab === 'statements'} aria-controls="panel-upload" onClick={() => setTab('statements')}>Ad billing statements</button>
      </div>

      <div className="dialog__body" id="panel-upload" role="tabpanel" aria-labelledby={tab === 'retail' ? 'tab-retail' : 'tab-statements'}>
        {tab === 'statements' ? <AdStatements open={open} /> : <>
        <p className="dialog__intro">
          In Vendor Central Retail Analytics, open <strong>Sales</strong>, view by <strong>ASIN</strong> and download any Reporting Range: <strong>Monthly</strong>, Weekly, Daily, Quarterly, Yearly or Custom.
          Each report is kept as its own type, so a Monthly August file and a year-to-date file live side by side and are never added together.
          The monthly P&L and sales trend are built from <strong>Monthly</strong> (or Weekly/Daily) reports; a year-to-date or quarterly file feeds its own period.
        </p>

        <label className="dropzone">
          <input ref={fileRef} type="file" accept=".csv,.xlsx" onChange={check} disabled={busy !== null} />
          <span className="dropzone__main">{busy === 'checking' ? 'Checking the file…' : 'Choose a .csv or .xlsx file'}</span>
          <span className="dropzone__sub">Up to 10 MB. Nothing is imported until you confirm.</span>
        </label>

        {error && <p className="form-error" role="alert">{error}</p>}
        {done && <p className="notice notice--good" role="status">{done}</p>}

        {preview && (
          <section className="check" aria-live="polite">
            <h3 className="h-small">{preview.status === 'failure' ? 'This file can’t be imported' : `Ready to import ${range(preview.range?.from ?? null, preview.range?.to ?? null)}`}</h3>
            {preview.status !== 'failure' && preview.grain && (
              <p className="check__note">Stored as a <strong>{GRAIN_LABEL[preview.grain]}</strong> report{preview.reportLabel && preview.reportLabel.toLowerCase() !== preview.grain ? ` (Amazon label: ${preview.reportLabel})` : ''}.</p>
            )}
            {preview.status !== 'failure' && (
              <dl className="check__facts">
                <div><dt>ASINs</dt><dd>{num(preview.rowsAccepted)}</dd></div>
                <div><dt>Ordered revenue</dt><dd>{inr(preview.totals.orderedRevenue)}</dd></div>
                <div><dt>Ordered units</dt><dd>{num(preview.totals.orderedUnits)}</dd></div>
                <div><dt>Returns</dt><dd>{num(preview.totals.customerReturns)}</dd></div>
              </dl>
            )}
            {errors.length > 0 && <IssueList title="Problems to fix in the file" items={errors} tone="bad" />}
            {preview.rowsRejected > 0 && preview.status !== 'failure' && <p className="check__note">{preview.rowsRejected} row{preview.rowsRejected === 1 ? '' : 's'} will be skipped (listed above).</p>}
            {warnings.length > 0 && <IssueList title="Worth knowing" items={warnings} />}
            {preview.unmappedAsins.length > 0 && (
              <p className="check__note">{preview.unmappedAsins.length} ASIN{preview.unmappedAsins.length === 1 ? ' has' : 's have'} no model code yet. Their sales count in totals but not in per-model views.</p>
            )}
            {preview.duplicateOfUploadId && <p className="check__note">This exact file was uploaded before.</p>}
            {replacing && (
              <p className="notice">
                A {preview.grain ? GRAIN_LABEL[preview.grain].toLowerCase() : ''} report for these dates is already imported ({preview.overlappingUploads.map(o => range(o.range_from, o.range_to)).join(', ')}).
                Importing replaces {preview.overlappingUploads.length === 1 ? 'it' : 'them'} with this newer file.
              </p>
            )}
            {preview.status === 'preview' && preview.keptAlongside.length > 0 && (
              <p className="check__note">
                Kept alongside: {preview.keptAlongside.map(o => `${GRAIN_LABEL[o.grain].toLowerCase()} ${range(o.range_from, o.range_to)}`).join(', ')}. Nothing is replaced, and overlapping reports are never added together.
              </p>
            )}
            <div className="dialog__actions">
              {preview.status === 'preview' && (
                <button type="button" className="btn btn--primary" onClick={importIt} disabled={busy !== null}>
                  {busy === 'importing' ? 'Importing…' : replacing ? 'Replace and import' : 'Import'}
                </button>
              )}
              <button type="button" className="btn btn--quiet" onClick={async () => { if (preview.status === 'preview') await api(`/retail/uploads/${preview.uploadId}`, { method: 'DELETE' }).catch(() => undefined); reset(); qc.invalidateQueries({ queryKey: ['retail-uploads'] }); }} disabled={busy !== null}>
                {preview.status === 'preview' ? 'Discard' : 'Choose another file'}
              </button>
            </div>
          </section>
        )}

        <Coverage data={calendar.data} />

        <section>
          <h3 className="h-small">Recent imports</h3>
          {history.isPending ? <p className="check__note">Loading…</p> : (
            (history.data?.uploads.filter(u => u.status !== 'preview').length ?? 0) === 0
              ? <p className="check__note">No retail data imported yet.</p>
              : (
                <table className="table table--tight">
                  <thead><tr><th scope="col">Dates</th><th scope="col">Type</th><th scope="col">File</th><th scope="col" className="r">Revenue</th><th scope="col">Result</th></tr></thead>
                  <tbody>
                    {history.data!.uploads.filter(u => u.status !== 'preview').slice(0, 8).map(u => (
                      <tr key={u.id}>
                        <td>{range(u.range_from, u.range_to)}</td>
                        <td>{u.grain && u.status !== 'failure' ? GRAIN_LABEL[u.grain] : ''}</td>
                        <td className="truncate" title={u.file_name}>{u.file_name}</td>
                        <td className="r">{u.total_ordered_revenue === null ? '' : inr(u.total_ordered_revenue)}</td>
                        <td className={u.status === 'failure' ? 'warn' : u.status === 'superseded' ? 'muted' : undefined}>{STATUS_LABEL[u.status] ?? u.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
          )}
        </section>
        </>}
      </div>
    </dialog>
  );
}

function IssueList({ title, items, tone }: { title: string; items: Issue[]; tone?: 'bad' }) {
  const shown = items.slice(0, 6);
  return (
    <div className={`issues${tone ? ` issues--${tone}` : ''}`}>
      <p className="issues__title">{title}</p>
      <ul>
        {shown.map((i, k) => <li key={k}>{i.row ? `Line ${i.row}: ` : ''}{i.message}</li>)}
        {items.length > shown.length && <li>…and {items.length - shown.length} more.</li>}
      </ul>
    </div>
  );
}

type Calendar = {
  year: number;
  months: Array<{ month: string; days: number; coveredDays: number; grains: Grain[]; insideReports: number[] }>;
  reports: Array<{ id: number; grain: Grain; from: string; to: string }>;
};

/** One cell per month of the year: what the monthly P&L can use, so missing Monthly reports are obvious. */
function Coverage({ data }: { data: Calendar | undefined }) {
  if (!data) return null;
  const state = (m: Calendar['months'][number]) =>
    m.coveredDays >= m.days ? 'full' : m.coveredDays > 0 ? 'part' : m.insideReports.length ? 'inside' : 'none';
  const title = (m: Calendar['months'][number]) => {
    const s = state(m);
    if (s === 'full') return `${monthLabel(m.month, true)}: whole month (${m.grains.map(g => GRAIN_LABEL[g]).join(' + ')})`;
    if (s === 'part') return `${monthLabel(m.month, true)}: ${m.coveredDays} of ${m.days} days (${m.grains.map(g => GRAIN_LABEL[g]).join(' + ')})`;
    if (s === 'inside') return `${monthLabel(m.month, true)}: only inside a longer report. Upload this month’s Monthly report.`;
    return `${monthLabel(m.month, true)}: nothing imported`;
  };
  return (
    <section>
      <h3 className="h-small">What’s imported in {data.year}</h3>
      <ol className="coverage" aria-label={`Retail coverage by month, ${data.year}`}>
        {data.months.map(m => (
          <li key={m.month} className={`coverage__cell coverage__cell--${state(m)}`} title={title(m)}>
            <span>{monthLabel(m.month).slice(0, 3)}</span>
            <small>{state(m) === 'full' ? '✓' : state(m) === 'part' ? `${m.coveredDays}d` : state(m) === 'inside' ? '·' : ''}</small>
          </li>
        ))}
      </ol>
      <p className="check__note">
        <span className="coverage__key coverage__cell--full" /> whole month <span className="coverage__key coverage__cell--part" /> part of month
        {' '}<span className="coverage__key coverage__cell--inside" /> only in a longer report (needs its Monthly report)
      </p>
      {data.reports.length > 0 && (
        <p className="check__note">Longer reports: {data.reports.map(r => `${GRAIN_LABEL[r.grain]} ${range(r.from, r.to)}`).join(', ')}.</p>
      )}
    </section>
  );
}
