import type { PageLoad } from './$types';
import { getBillingPricing } from '@futo-org/backups-api-client';

export const load: PageLoad = async ({ fetch }) => {
  const pricing = await getBillingPricing({ fetch }).catch(() => null);

  return { pricing };
};
