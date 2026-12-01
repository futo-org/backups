import { env } from '$env/dynamic/public';

export const getAccountUrl = () =>
  env.PUBLIC_ACCOUNT_URL || 'https://auth.futo.cloud';

export const getClerkPublishableKey = () =>
  env.PUBLIC_CLERK_PUBLISHABLE_KEY || undefined;
