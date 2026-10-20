import { hasAmazonCredentials, env } from '../src/config/env';

console.log('Amazon Ads configuration check');
console.log(`Token URL configured: ${Boolean(env.AMAZON_ADS_TOKEN_URL)}`);
console.log(`API base URL configured: ${Boolean(env.AMAZON_ADS_API_BASE_URL)}`);
console.log(`LWA credentials present: ${hasAmazonCredentials()}`);
console.log(`DIGIMORE profile ID configured: ${Boolean(env.AMAZON_ADS_PROFILE_DIGIMORE)}`);
console.log(`DIGIMORE LLP profile ID configured: ${Boolean(env.AMAZON_ADS_PROFILE_DIGIMORE_LLP)}`);

if (!hasAmazonCredentials()) {
  console.error('Missing credentials. Copy .env.example to .env and fill in values locally.');
  process.exitCode = 1;
}
