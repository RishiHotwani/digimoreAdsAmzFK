import { env, hasAmazonCredentials } from '../../config/env';
import { AmazonAdsError } from './errors';

type TokenResponse = {
  access_token: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
};

export class TokenService {
  private accessToken?: string;
  private expiresAt = 0;
  private refreshInFlight?: Promise<string>;

  async getAccessToken(): Promise<string> {
    // Refresh one minute early to avoid edge-of-expiry requests.
    if (this.accessToken && Date.now() < this.expiresAt - 60_000) {
      return this.accessToken;
    }
    if (!this.refreshInFlight) {
      this.refreshInFlight = this.refreshAccessToken().finally(() => {
        this.refreshInFlight = undefined;
      });
    }
    return this.refreshInFlight;
  }

  private async refreshAccessToken(): Promise<string> {
    if (!hasAmazonCredentials()) {
      throw new AmazonAdsError(
        'Amazon Ads credentials are not configured. Set AMAZON_ADS_CLIENT_ID, AMAZON_ADS_CLIENT_SECRET, and AMAZON_ADS_REFRESH_TOKEN in .env.'
      );
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: env.AMAZON_ADS_REFRESH_TOKEN!,
      client_id: env.AMAZON_ADS_CLIENT_ID!,
      client_secret: env.AMAZON_ADS_CLIENT_SECRET!
    });

    const response = await fetch(env.AMAZON_ADS_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body
    });

    const raw = await response.text();
    let data: TokenResponse | undefined;
    try { data = JSON.parse(raw) as TokenResponse; } catch { /* handled below */ }

    if (!response.ok || !data?.access_token) {
      // Never include client secrets, refresh tokens, or access tokens in errors/logs.
      throw new AmazonAdsError(
        `Amazon Ads token refresh failed (HTTP ${response.status}). Check token URL, LWA credentials, refresh token, and app authorization.`,
        response.status,
        data ? { error: (data as any).error, error_description: (data as any).error_description } : undefined
      );
    }

    this.accessToken = data.access_token;
    this.expiresAt = Date.now() + Math.max(60, data.expires_in ?? 3600) * 1000;
    return this.accessToken;
  }
}
