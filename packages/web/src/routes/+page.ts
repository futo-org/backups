import type { PageLoad } from './$types';
import { redirect } from '@sveltejs/kit';
import { getBillingPricing } from '@futo-org/backups-api-client';

export const load: PageLoad = async ({ parent, fetch }) => {
  const { user } = await parent();

  if (user) {
    redirect(302, '/dashboard');
  }

  const pricing = await getBillingPricing({ fetch }).catch(() => null);

  return { pricing };
};
