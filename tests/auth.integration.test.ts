import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';

const hasDb = Boolean(env.DATABASE_URL);
const d = hasDb ? describe : describe.skip;

d('auth + RBAC over HTTP', async () => {
  const { app } = await import('../src/app');
  const { getPool } = await import('../src/db/database');
  const { hashPassword } = await import('../src/modules/auth/password');
  const { unlockUser, MAX_FAILED_LOGINS } = await import('../src/modules/auth/account');
  const { resetIpLimiter } = await import('../src/modules/auth/ip-limiter');
  const { LOGIN_FAILED_MESSAGE } = await import('../src/modules/auth/auth.routes');

  // The app allows one active account per role, so this suite needs a database with no other active user.
  // It never deactivates real users: point DATABASE_URL at a test database instead.
  const db = getPool();
  const migrated = (await db.query(`SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='locked_at'`)).rowCount === 1;
  const otherActive = migrated ? Number((await db.query(`SELECT count(*) FROM users WHERE is_active AND email NOT LIKE '%@test.local'`)).rows[0].count) : 0;
  const ready = migrated && otherActive === 0;
  if (!ready) console.warn(`[auth.integration] skipped: ${!migrated ? 'run migrations first' : `${otherActive} real active user(s) in this DB`}; use a dedicated test DATABASE_URL.`);
  const t = ready ? it : it.skip;

  const tag = `t${Date.now()}`;
  const director = { email: `dir.${tag}@test.local`, password: 'director-pass-123' };
  const manager = { email: `mgr.${tag}@test.local`, password: 'manager-pass-123' };
  const testEmails = [director.email, manager.email];
  let server: Server, base = '';


  beforeAll(async () => {
    if (!ready) return;
    await db.query(`INSERT INTO users (email, display_name, role, password_hash, is_active) VALUES ($1,'director','director',$2,TRUE)`, [director.email, await hashPassword(director.password)]);
    await db.query(`INSERT INTO users (email, display_name, role, password_hash, is_active) VALUES ($1,'ads_manager','ads_manager',$2,TRUE)`, [manager.email, await hashPassword(manager.password)]);
    server = app.listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 30_000);

  beforeEach(async () => {
    if (!ready) return;
    resetIpLimiter();
    await db.query('UPDATE users SET failed_login_count=0, locked_at=NULL WHERE email = ANY($1)', [testEmails]);
  });

  afterAll(async () => {
    server?.close();
    if (!ready) return;
    const ids = (await db.query(`SELECT id FROM users WHERE email LIKE $1`, [`%.${tag}@test.local`])).rows.map(r => r.id);
    await db.query('DELETE FROM audit_log WHERE user_id = ANY($1::bigint[]) OR target LIKE $2', [ids, `%.${tag}@test.local`]);
    await db.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [ids]);
  });

  const login = async (u: { email: string; password: string }) => {
    const res = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(u) });
    return { res, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
  };
  const get = (path: string, cookie = '') => fetch(`${base}${path}`, { headers: cookie ? { cookie } : {} });
  const state = async (email: string) => (await db.query('SELECT failed_login_count, locked_at FROM users WHERE email=$1', [email])).rows[0];

  t('rejects a wrong password without revealing whether the user exists', async () => {
    const a = await login({ ...director, password: 'wrong-password-xx' });
    const b = await login({ email: `nobody.${tag}@test.local`, password: 'wrong-password-xx' });
    expect(a.res.status).toBe(401);
    expect(b.res.status).toBe(401);
    expect(await a.res.json()).toEqual(await b.res.json());
  });

  t('signs in with an HttpOnly, SameSite=Strict cookie and resolves /me', async () => {
    const { res, cookie } = await login(director);
    expect(res.status).toBe(200);
    const raw = res.headers.get('set-cookie') ?? '';
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Strict/i);
    const me = await (await get('/api/v1/auth/me', cookie)).json();
    expect(me.user).toMatchObject({ email: director.email, role: 'director' });
  });

  t('requires a session for protected routes', async () => {
    expect((await get('/api/v1/retail/uploads')).status).toBe(401);
    expect((await get('/api/v1/admin/cogs')).status).toBe(401);
  });

  t('keeps COGS Director-only', async () => {
    const m = await login(manager);
    expect(m.res.status).toBe(200);
    expect((await get('/api/v1/admin/cogs', m.cookie)).status).toBe(403);
    const form = new FormData();
    form.append('file', new Blob(['model_code,cogs_per_unit\nD-1200,1000\n']), 'c.csv');
    expect((await fetch(`${base}/api/v1/admin/cogs?dryRun=1`, { method: 'POST', headers: { cookie: m.cookie }, body: form })).status).toBe(403);
    expect((await get('/api/v1/pnl/models?from=2026-11-01&to=2026-11-07', m.cookie)).status).toBe(403); // P&L reveals COGS
    expect((await get('/api/v1/pnl/report?from=2026-11-01&to=2026-11-07', m.cookie)).status).toBe(403);
    expect((await get('/api/v1/pnl/trend', m.cookie)).status).toBe(403);
    const dir = await login(director);
    expect((await get('/api/v1/admin/cogs', dir.cookie)).status).toBe(200);
    expect((await get('/api/v1/pnl/models?from=2026-11-01&to=2026-11-07', dir.cookie)).status).toBe(200);
  });

  t('no ads_manager-reachable response mentions cost fields', async () => {
    const m = await login(manager);
    for (const path of ['/api/v1/auth/me', '/api/v1/retail/uploads', '/api/v1/dashboard/command-center?from=2026-12-01&to=2026-12-05', '/api/v1/alerts', '/api/v1/pnl/guidance?from=2026-11-01&to=2026-11-07']) {
      const res = await get(path, m.cookie);
      expect(res.status, path).toBe(200);
      expect(await res.text(), path).not.toMatch(/cogs|base_cost|unit_cost|purchase_cost|preAdContribution|pnlPerUnit|totalPnl|pnlMargin|breakEvenAcos|breakEvenCpc|aspGross|aspExGst|commissionPerUnit/i);
    }
  });

  t('rejects cross-origin state-changing requests', async () => {
    const res = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify(director) });
    expect(res.status).toBe(403);
  });

  t('logout invalidates the session server-side', async () => {
    const { cookie } = await login(director);
    expect((await fetch(`${base}/api/v1/auth/logout`, { method: 'POST', headers: { cookie } })).status).toBe(204);
    expect((await get('/api/v1/auth/me', cookie)).status).toBe(401);
  });

  // ---------- lockout ----------

  t('locks the account after 5 wrong passwords; even the right password then fails, and sessions are revoked', async () => {
    const before = await login(director);
    expect(before.res.status).toBe(200);
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) expect((await login({ ...director, password: `wrong-${i}-xxxxxxx` })).res.status).toBe(401);
    const s = await state(director.email);
    expect(s.failed_login_count).toBe(MAX_FAILED_LOGINS);
    expect(s.locked_at).not.toBeNull();

    const right = await login(director);
    expect(right.res.status).toBe(401);
    expect((await right.res.json()).error).toBe(LOGIN_FAILED_MESSAGE);
    expect((await get('/api/v1/auth/me', before.cookie)).status).toBe(401); // signed out everywhere

    const audit = await db.query(`SELECT 1 FROM audit_log a JOIN users u ON u.id=a.user_id WHERE u.email=$1 AND a.action='account_locked'`, [director.email]);
    expect(audit.rowCount).toBe(1);
  }, 30_000);

  t('a success before the limit resets the counter (only consecutive failures count)', async () => {
    for (let i = 0; i < MAX_FAILED_LOGINS - 1; i++) await login({ ...director, password: `wrong-${i}-xxxxxxx` });
    expect((await login(director)).res.status).toBe(200);
    expect((await state(director.email)).failed_login_count).toBe(0);
  });

  t('a parallel swarm gets at most 5 password checks before the lock', async () => {
    for (let round = 0; round < 15; round++) {
      resetIpLimiter(); // isolate the account lockout from the per-IP speed bump
      await Promise.all(Array.from({ length: 20 }, (_, i) => login({ ...director, password: `swarm-${round}-${i}-xxxx` })));
      const s = await state(director.email);
      expect(s.failed_login_count).toBeLessThanOrEqual(MAX_FAILED_LOGINS);
      if (s.locked_at) break;
    }
    const s = await state(director.email);
    expect(s.failed_login_count).toBe(MAX_FAILED_LOGINS);
    expect(s.locked_at).not.toBeNull();
    resetIpLimiter();
    expect((await login(director)).res.status).toBe(401);
  }, 60_000);

  t('unknown email, wrong password and locked account all return the identical response', async () => {
    const wrong = await (await login({ ...director, password: 'wrong-password-xx' })).res.json();
    const unknown = await (await login({ email: `ghost.${tag}@test.local`, password: 'wrong-password-xx' })).res.json();
    await db.query('UPDATE users SET locked_at=NOW() WHERE email=$1', [director.email]);
    const locked = await (await login(director)).res.json();
    expect(wrong).toEqual({ error: LOGIN_FAILED_MESSAGE });
    expect(unknown).toEqual(wrong);
    expect(locked).toEqual(wrong);
  });

  t('only an admin unlock restores access', async () => {
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) await login({ ...director, password: `wrong-${i}-xxxxxxx` });
    expect((await login(director)).res.status).toBe(401);
    expect(await unlockUser(db, director.email, 'test')).toBe(true);
    expect((await login(director)).res.status).toBe(200);
  }, 30_000);

  t('per-IP limiter answers 429 after 10 failures from one address, before touching the account', async () => {
    for (let i = 0; i < 10; i++) await login({ email: `spray${i}.${tag}@test.local`, password: 'wrong-password-xx' });
    expect((await login(director)).res.status).toBe(429);
    expect((await state(director.email)).failed_login_count).toBe(0);
  }, 30_000);

  // ---------- single account ----------

  t('the database refuses a second active account for a role', async () => {
    await expect(db.query(`INSERT INTO users (email, display_name, role, password_hash) VALUES ($1,'x','director','scrypt$x')`, [`second.${tag}@test.local`]))
      .rejects.toThrow(/users_one_active_per_role/);
  });

  // ---------- internal API key ----------

  t('internal API rejects a wrong key, and fails closed when no key is configured outside local development', async () => {
    const saved = { key: env.INTERNAL_API_KEY, nodeEnv: env.NODE_ENV };
    try {
      env.INTERNAL_API_KEY = 'k'.repeat(40);
      expect((await fetch(`${base}/api/profiles`, { headers: { 'x-internal-api-key': 'k'.repeat(39) } })).status).toBe(401);
      expect((await fetch(`${base}/api/profiles`)).status).toBe(401);
      env.INTERNAL_API_KEY = undefined;
      env.NODE_ENV = 'production';
      expect((await fetch(`${base}/api/profiles`)).status).toBe(503);
    } finally {
      env.INTERNAL_API_KEY = saved.key;
      env.NODE_ENV = saved.nodeEnv;
    }
  });
});
