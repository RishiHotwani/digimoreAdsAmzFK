import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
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
  DATABASE_URL: z.string().min(1).optional()
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  const details = parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ');
  throw new Error(`Invalid environment configuration: ${details}`);
}

export const env = parsed.data;

export function hasAmazonCredentials(): boolean {
  return Boolean(
    env.AMAZON_ADS_CLIENT_ID &&
    env.AMAZON_ADS_CLIENT_SECRET &&
    env.AMAZON_ADS_REFRESH_TOKEN
  );
}
