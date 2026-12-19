import { formatMegabytes, formatPrice } from './format';
import { minimumMonthlyCost, monthlyCost, type PublicPrice } from './pricing';
import { MEGABYTES_PER_TERABYTE } from '$lib/constants';
import { formatUnitPrice } from '@futo-org/backups-orchestrator-ui';
import { gt } from 'svelte-i18n-lingui';

const EXAMPLE_MEGABYTES = 1.2 * MEGABYTES_PER_TERABYTE;

export const billAnswer = (price: PublicPrice | null) => {
  if (!price) {
    return gt`You pay for the storage you use. We count every megabyte.`;
  }

  const perTerabyte = formatUnitPrice(
    price.pricePerTerabyteMonth,
    price.currency,
  );
  const example = formatMegabytes(EXAMPLE_MEGABYTES);
  const exampleCost = formatPrice(
    monthlyCost(price, EXAMPLE_MEGABYTES),
    price.currency,
  );

  return price.includedMegabytes > 0
    ? gt`You pay ${formatPrice(minimumMonthlyCost(price), price.currency)} each month. That covers up to ${formatMegabytes(price.includedMegabytes)}. For each TB above that, you pay ${perTerabyte}. We count every megabyte. For example, ${example} costs ${exampleCost} a month.`
    : gt`You pay ${perTerabyte} for each TB you store. We count every megabyte. For example, ${example} costs ${exampleCost} a month.`;
};
