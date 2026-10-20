import { env } from '../../config/env';
import { TokenService } from './token.service';
import { AmazonAdsError } from './errors';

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

    const response = await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body)
    });

    const text = await response.text();
    let parsed: unknown = undefined;
    if (text) {
      try { parsed = JSON.parse(text); } catch { parsed = text; }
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
