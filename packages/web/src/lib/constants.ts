import { env } from '$env/dynamic/public';

export const getAccountUrl = () =>
  env.PUBLIC_ACCOUNT_URL || 'https://auth.futo.cloud';
