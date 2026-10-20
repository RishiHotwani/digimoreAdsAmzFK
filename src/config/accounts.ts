import { env } from './env';

export const configuredAccounts = {
  'digimore-llp': env.AMAZON_ADS_PROFILE_DIGIMORE_LLP || undefined,
  'digimore': env.AMAZON_ADS_PROFILE_DIGIMORE || undefined
} as const;

export type AccountAlias = keyof typeof configuredAccounts;

export function getConfiguredProfileId(alias: string): string | undefined {
  if (!(alias in configuredAccounts)) return undefined;
  return configuredAccounts[alias as AccountAlias];
}
