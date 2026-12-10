import { env } from '../../config/env';
import { TokenService } from './token.service';
import { AmazonAdsError } from './errors';
import { parseJsonSafeIds } from './safe-json';

const MAX_RETRIES = 5;

export type AmazonAdsProfile = {
  profileId: number | string;
  countryCode?: string;
  currencyCode?: string;
  dailyBudget?: number;
  timezone?: string;
  accountInfo?: {
    marketplaceStringId?: string;
    id?: string;
    type?: string;
    name?: string;
    validPaymentMethod?: boolean;
  };
  [key: string]: unknown;
};

export class AmazonAdsClient {
  constructor(private readonly tokenService = new TokenService()) {}

  async request<T>(
    path: string,
    options: { method?: string; profileId?: string; body?: unknown; headers?: Record<string, string> } = {}
  ): Promise<T> {
    const token = await this.tokenService.getAccessToken();
    const url = new URL(path.replace(/^\/+/, ''), `${env.AMAZON_ADS_API_BASE_URL.replace(/\/+$/, '')}/`);
    
    const headerMap = new Map<string, string>();
      
    headerMap.set('authorization', `Bearer ${token}`);
    headerMap.set(
      'amazon-advertising-api-clientid',
      env.AMAZON_ADS_CLIENT_ID!
    );
    
    if (options.profileId) {
      headerMap.set('amazon-advertising-api-scope', options.profileId);
    }
    
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      headerMap.set(key.toLowerCase(), value);
    }
    
    if (!headerMap.has('accept')) {
      headerMap.set('accept', 'application/json');
    }
    
    if (options.body !== undefined && !headerMap.has('content-type')) {
      headerMap.set('content-type', 'application/json');
    }
    
    const headers = Object.fromEntries(headerMap);
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);

    // Retry throttling (429) and transient server errors with exponential backoff, honouring Retry-After.
    let response: Response;
    for (let attempt = 0; ; attempt++) {
      response = await fetch(url, { method: options.method ?? 'GET', headers, body });
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= MAX_RETRIES) break;
      const retryAfter = Number(response.headers.get('retry-after'));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(30_000, 1000 * 2 ** attempt) + Math.random() * 250;
      await response.text().catch(() => undefined);
      await new Promise(r => setTimeout(r, wait));
    }

    const text = await response.text();
    let parsed: unknown = undefined;
    if (text) {
      try { parsed = parseJsonSafeIds(text); } catch { parsed = text; }
    }
    if (!response.ok) {
      throw new AmazonAdsError(
        `Amazon Ads API request failed (HTTP ${response.status}) for ${options.method ?? 'GET'} ${path}.`,
        response.status,
        parsed
      );
    }
    return parsed as T;
  }

  async getProfiles(): Promise<AmazonAdsProfile[]> {
    const result = await this.request<unknown>('/v2/profiles');
    if (!Array.isArray(result)) {
      throw new AmazonAdsError('Unexpected response from Amazon Ads profiles endpoint.');
    }
    return result as AmazonAdsProfile[];
  }
}
