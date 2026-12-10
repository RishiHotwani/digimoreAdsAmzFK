import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';

describe('Vercel function entry', () => {
  let app: Express, server: Server, base: string, env: typeof import('../src/config/env').env;
  const before = { VERCEL: process.env.VERCEL, NODE_ENV: process.env.NODE_ENV, DOTENV_CONFIG_PATH: process.env.DOTENV_CONFIG_PATH };

  beforeAll(async () => {
    process.env.VERCEL = '1';
    delete process.env.NODE_ENV;
    process.env.DOTENV_CONFIG_PATH = 'no-such-file'; // Vercel has no .env file
    app = (await import('../api/index')).default;
    env = (await import('../src/config/env')).env;
    server = app.listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server?.close();
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });

  it('exports the Express app', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok' });
  });
  it('defaults to production on Vercel, so session cookies are Secure', () => {
    expect(env.NODE_ENV).toBe('production');
  });
  it("reads the visitor's address from Vercel's proxy, so one person's failed logins don't block the other", () => {
    const trust = app.get('trust proxy fn') as (addr: string, i: number) => boolean;
    expect(trust('10.1.2.3', 0)).toBe(true);
    expect(trust('10.1.2.3', 1)).toBe(false); // one hop only
  });
});
