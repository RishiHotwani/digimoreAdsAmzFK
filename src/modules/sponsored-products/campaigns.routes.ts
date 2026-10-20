import { Router, type Request } from 'express';
import { z } from 'zod';
import { AmazonAdsClient } from '../../integrations/amazon-ads/ads-client';
import { getConfiguredProfileId } from '../../config/accounts';

export const campaignsRouter = Router({ mergeParams: true });
const client = new AmazonAdsClient();

const listSchema = z.object({
  state: z.enum(['ENABLED', 'PAUSED', 'ARCHIVED']).optional(),
  maxResults: z.coerce.number().int().min(1).max(100).default(10)
});

// Read-only endpoint; no create/update/delete routes are exposed in this milestone.
campaignsRouter.get('/', async (req: Request<{ accountAlias: string }>, res, next) => {  try {
    const alias = req.params.accountAlias;
    if (alias !== 'digimore' && alias !== 'digimore-llp') {
      res.status(400).json({ error: 'Unsupported account alias.', supportedAliases: ['digimore', 'digimore-llp'] });
      return;
    }
    const profileId = getConfiguredProfileId(alias);
    if (!profileId) {
      res.status(400).json({
        error: 'Account profile ID is not configured.',
        accountAlias: alias,
        hint: `Set ${alias === 'digimore' ? 'AMAZON_ADS_PROFILE_DIGIMORE' : 'AMAZON_ADS_PROFILE_DIGIMORE_LLP'} in .env using the verified profile ID from GET /api/profiles.`
      });
      return;
    }
    const parsed = listSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid query parameters.', details: parsed.error.flatten() });
      return;
    }
    const body: Record<string, unknown> = { maxResults: parsed.data.maxResults };
    if (parsed.data.state) body.stateFilter = { include: [parsed.data.state] };

    const campaigns = await client.request<unknown>('/sp/campaigns/list', {
      method: 'POST', profileId, body,
      
    headers: {
      Accept: 'application/vnd.spCampaign.v3+json',
      'Content-Type': 'application/vnd.spCampaign.v3+json'
    }

    });
    res.json({ accountAlias: alias, profileId, campaigns });
  } catch (err) { next(err); }
});
