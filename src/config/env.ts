import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default(process.env.VERCEL ? 'production' : 'development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.string().default('info'),
  AMAZON_ADS_CLIENT_ID: z.string().min(1).optional(),
  AMAZON_ADS_CLIENT_SECRET: z.string().min(1).optional(),
  AMAZON_ADS_REFRESH_TOKEN: z.string().min(1).optional(),
  AMAZON_ADS_TOKEN_URL: z.string().url().default('https://api.amazon.co.uk/auth/o2/token'),
  AMAZON_ADS_API_BASE_URL: z.string().url().default('https://advertising-api-eu.amazon.com'),
  AMAZON_ADS_SCOPE: z.string().default('advertising::campaign_management'),
  AMAZON_ADS_PROFILE_DIGIMORE_LLP: z.string().optional(),
  AMAZON_ADS_PROFILE_DIGIMORE: z.string().optional(),
  INTERNAL_API_KEY: z.string().optional(),
  DATABASE_URL: z.string().min(1).optional(),
  APP_ORIGINS: z.string().default('http://localhost:5173,http://127.0.0.1:5173').transform(s => s.split(',').map(x => x.trim()).filter(Boolean)),
  DB_POOL_MAX: z.coerce.number().int().min(2).max(50).default(5)
}).superRefine((e, ctx) => {
  // A short internal key can be guessed. Production refuses to boot with one; development only warns (below).
  if (e.NODE_ENV === 'production' && e.INTERNAL_API_KEY && e.INTERNAL_API_KEY.length < 32) {
    ctx.addIssue({ code: 'custom', path: ['INTERNAL_API_KEY'], message: 'must be at least 32 characters in production (e.g. openssl rand -base64 32)' });
  }
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  const details = parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ');
  throw new Error(`Invalid environment configuration: ${details}`);
}

export const env = parsed.data;

if (env.INTERNAL_API_KEY && env.INTERNAL_API_KEY.length < 32 && env.NODE_ENV !== 'test') {
  console.warn('[security] INTERNAL_API_KEY is shorter than 32 characters; production will refuse to start with it.');
}

export function hasAmazonCredentials(): boolean {
  return Boolean(
    env.AMAZON_ADS_CLIENT_ID &&
    env.AMAZON_ADS_CLIENT_SECRET &&
    env.AMAZON_ADS_REFRESH_TOKEN
  );
}
