import { useState, type FormEvent } from 'react';
import { api, ApiError, type User } from './api';

export function Login({ onSignedIn }: { onSignedIn: (u: User) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ user: User }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      onSignedIn(r.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign-in failed. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <div className="login__glow" aria-hidden="true" />
      <div className="login__brand">
        <span className="wordmark wordmark--hero">DIGIMORE</span>
        <p className="login__tag">Amazon Ads Command Center</p>
      </div>
      <form className="login__form" onSubmit={submit} noValidate>
        <h1 className="login__title">Sign in to continue</h1>
        <label className="field">
          <span>Email</span>
          <input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn btn--primary" type="submit" disabled={busy || !email || !password}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="login__help">Accounts are created by the administrator. After 5 failed attempts the account locks; ask the administrator to unlock it.</p>
      </form>
    </main>
  );
}
