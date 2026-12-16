import { env } from '$env/dynamic/public';

export const getAccountUrl = () =>
  env.PUBLIC_ACCOUNT_URL || 'https://auth.futo.cloud';

export const getClerkPublishableKey = () =>
  env.PUBLIC_CLERK_PUBLISHABLE_KEY || undefined;

export const TERMS_URL = 'https://docs.futo.cloud/legal/terms';
export const PRIVACY_URL = 'https://docs.futo.cloud/legal/privacy';
export const FUTO_PAYMENTS_URL = 'https://pay.futo.org/account';
export const BYTES_PER_MEGABYTE = 1000 ** 2;
export const MEGABYTES_PER_GIGABYTE = 1000;
export const MEGABYTES_PER_TERABYTE = 1000 ** 2;
export const BILLING_POLL_INTERVAL_MS = 5000;
export const ERROR_TOAST_TIMEOUT_MS = 10_000;
