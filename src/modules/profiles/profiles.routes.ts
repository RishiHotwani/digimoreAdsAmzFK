import { Router } from 'express';
import { AmazonAdsClient } from '../../integrations/amazon-ads/ads-client';
import { getConfiguredProfileId } from '../../config/accounts';
import { campaignsRouter } from '../sponsored-products/campaigns.routes';

export const profilesRouter = Router();
const client = new AmazonAdsClient();

profilesRouter.get('/', async (_req, res, next) => {
  try {
    const profiles = await client.getProfiles();
    res.json({
      count: profiles.length,
      profiles: profiles.map(profile => ({
        profileId: String(profile.profileId),
        countryCode: profile.countryCode,
        currencyCode: profile.currencyCode,
        timezone: profile.timezone,
        accountInfo: profile.accountInfo
      }))
    });
  } catch (err) { next(err); }
});

profilesRouter.get('/configured-accounts', (_req, res) => {
  res.json({
    accounts: [
      { alias: 'digimore-llp', configured: Boolean(getConfiguredProfileId('digimore-llp')), profileId: getConfiguredProfileId('digimore-llp') ?? null },
      { alias: 'digimore', configured: Boolean(getConfiguredProfileId('digimore')), profileId: getConfiguredProfileId('digimore') ?? null }
    ]
  });
});

profilesRouter.use('/:accountAlias/sp/campaigns', campaignsRouter);
