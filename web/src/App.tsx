import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type User } from './api';
import { Login } from './Login';
import { CommandCenter } from './CommandCenter';
import { PnlPage } from './PnlPage';
import { RetailUploadDialog } from './RetailUpload';
import type { Page, ShellProps } from './Shell';

const pageFromHash = (): Page => (location.hash === '#/pnl' ? 'pnl' : 'command-center');

export function App() {
  const qc = useQueryClient();
  const [page, setPage] = useState<Page>(pageFromHash);
  const [retailOpen, setRetailOpen] = useState(false);
  useEffect(() => {
    const on = () => setPage(pageFromHash());
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  const me = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try { return (await api<{ user: User }>('/auth/me')).user; }
      catch (e) { if (e instanceof ApiError && e.status === 401) return null; throw e; }
    },
    staleTime: Infinity
  });

  if (me.isPending) return <div className="boot" aria-busy="true">Loading…</div>;
  if (me.isError) return <div className="boot boot--error" role="alert">Can't reach the server. Check that the backend is running on port 3000, then reload.</div>;
  if (!me.data) return <Login onSignedIn={user => qc.setQueryData(['me'], user)} />;

  const signOut = async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    qc.clear();
    qc.setQueryData(['me'], null);
  };
  const navigate = (p: Page) => { location.hash = `/${p}`; setPage(p); scrollTo(0, 0); };
  const shell: ShellProps = { user: me.data, page, onNavigate: navigate, onSignOut: signOut, onUpload: () => setRetailOpen(true) };
  // P&L reveals COGS: the page is Director-only here and the API refuses it to anyone else.
  const showPnl = page === 'pnl' && me.data.role === 'director';
  return (
    <>
      {showPnl ? <PnlPage shell={shell} /> : <CommandCenter shell={shell} />}
      <RetailUploadDialog open={retailOpen} onClose={() => setRetailOpen(false)} />
    </>
  );
}
