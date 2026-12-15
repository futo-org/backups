import type { PageLoad } from './$types';
import { getBilling, getBillingCountries } from '@futo-org/backups-api-client';

export const load: PageLoad = async ({ fetch, url }) => {
  const [billing, { countries }] = await Promise.all([
    getBilling({ fetch }),
    getBillingCountries({ fetch }),
  ]);

  return {
    billing,
    countries,
    isReturningFromCheckout: url.searchParams.has('session_id'),
    country: url.searchParams.get('country'),
    isPaymentMethodUpdated:
      url.searchParams.get('payment_method') === 'updated',
  };
};
