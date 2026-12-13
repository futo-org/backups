import type { PageLoad } from './$types';
import { getBillingUsage } from '@futo-org/backups-api-client';

export const load: PageLoad = async ({ fetch, url }) => {
  const { periods } = await getBillingUsage({ fetch });

  return { periods, period: url.searchParams.get('period') };
};
