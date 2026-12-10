import type { ReactNode } from 'react';
import type { User } from './api';
import { useTheme } from './theme';

export type Page = 'command-center' | 'pnl';
export type ShellProps = { user: User; page: Page; onNavigate: (p: Page) => void; onSignOut: () => void; onUpload: () => void };

const PAGES: Array<{ id: Page; label: string; directorOnly?: boolean }> = [
  { id: 'command-center', label: 'Command Center' },
  { id: 'pnl', label: 'P&L', directorOnly: true }
];

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('');

/** One sticky bar for everything: brand, pages, this page's filters, upload and account. */
export function Band({ shell, children }: { shell: ShellProps; children?: ReactNode }) {
  const pages = PAGES.filter(p => !p.directorOnly || shell.user.role === 'director');
  const [theme, toggleTheme] = useTheme();
  const next = theme === 'dark' ? 'light mode' : 'black mode';
  return (
    <header className="bar">
      <div className="bar__inner">
        <a className="wordmark" href="#/command-center" onClick={e => { e.preventDefault(); shell.onNavigate('command-center'); }} aria-label="Digimore, Command Center">
          DIGIMORE
        </a>
        {pages.length > 1 && (
          <nav className="bar__pages" aria-label="Pages">
            {pages.map(p => (
              <a key={p.id} href={`#/${p.id}`} className="bar__page" aria-current={shell.page === p.id ? 'page' : undefined}
                onClick={e => { e.preventDefault(); shell.onNavigate(p.id); }}>{p.label}</a>
            ))}
          </nav>
        )}
        {children && <div className="bar__filters" role="group" aria-label="Filters">{children}</div>}
        <div className="bar__end">
          <button type="button" className="theme-switch" onClick={toggleTheme} aria-label={`Switch to ${next}`} title={`Switch to ${next}`}>
            {theme === 'dark'
              ? <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3.2" fill="currentColor" /><g stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">{[0, 45, 90, 135, 180, 225, 270, 315].map(a => <line key={a} x1="8" y1="1.6" x2="8" y2="3" transform={`rotate(${a} 8 8)`} />)}</g></svg>
              : <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.6 10.1A6 6 0 0 1 5.9 2.4a6 6 0 1 0 7.7 7.7Z" fill="currentColor" /></svg>}
          </button>
          <button type="button" className="btn-pill btn-pill--brand" onClick={shell.onUpload}>Upload data</button>
          <span className="account" title={`${shell.user.displayName} (${shell.user.role === 'director' ? 'Director' : 'Ads manager'})`}>
            <span className="account__avatar" aria-hidden="true">{initials(shell.user.displayName)}</span>
            <span className="account__name">{shell.user.displayName}</span>
          </span>
          <button type="button" className="bar__link" onClick={shell.onSignOut}>Sign out</button>
        </div>
      </div>
    </header>
  );
}

/** Apple-style segmented control. */
export function Segmented<T extends string>({ label, options, value, onChange }: {
  label: string; options: Array<{ id: T; label: string; title?: string }>; value: T; onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(o => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} title={o.title} onClick={() => onChange(o.id)}>{o.label}</button>
      ))}
    </div>
  );
}
