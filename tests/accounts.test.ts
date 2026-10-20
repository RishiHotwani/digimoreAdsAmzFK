import { describe, expect, it } from 'vitest';

describe('account aliases', () => {
  it('documents the two supported account aliases', async () => {
    process.env.AMAZON_ADS_PROFILE_DIGIMORE = '123';
    process.env.AMAZON_ADS_PROFILE_DIGIMORE_LLP = '456';
    const { getConfiguredProfileId } = await import('../src/config/accounts');
    expect(getConfiguredProfileId('digimore')).toBe('123');
    expect(getConfiguredProfileId('digimore-llp')).toBe('456');
    expect(getConfiguredProfileId('unknown')).toBeUndefined();
  });
});
