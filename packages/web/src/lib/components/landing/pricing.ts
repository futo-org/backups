import type { BillingPricingDto } from '@futo-org/backups-api-client';
import { MEGABYTES_PER_GIGABYTE, MEGABYTES_PER_TERABYTE } from '$lib/constants';

export type PublicPrice = {
  pricePerTerabyteMonth: string;
  currency: string;
  includedMegabytes: number;
  includedCharge: number | null;
  startsAt: string | null;
};

export const toPublicPrice = (
  pricing: BillingPricingDto | null,
  now = new Date(),
): PublicPrice | null =>
  pricing?.pricePerTerabyteMonth && pricing.currency
    ? {
        pricePerTerabyteMonth: pricing.pricePerTerabyteMonth,
        currency: pricing.currency,
        includedMegabytes: pricing.minimumMegabyteMonths,
        includedCharge: pricing.minimumMegabyteMonthsCharge,
        startsAt:
          pricing.startsAt && new Date(pricing.startsAt) > now
            ? pricing.startsAt
            : null,
      }
    : null;

export const monthlyCost = (price: PublicPrice, megabytes: number) => {
  const perMegabyte =
    Number(price.pricePerTerabyteMonth) / MEGABYTES_PER_TERABYTE;
  const billed = Math.max(megabytes, price.includedMegabytes);
  const charged =
    price.includedCharge === null || !(perMegabyte > 0)
      ? billed
      : billed -
        price.includedMegabytes +
        Math.round(price.includedCharge / perMegabyte);

  return Math.round(charged * perMegabyte);
};

const steps = (from: number, to: number, step: number) =>
  Array.from(
    { length: Math.round((to - from) / step) + 1 },
    (_, index) => from + index * step,
  );

export const ESTIMATE_SIZES = [
  ...steps(100, 900, 100).map(
    (gigabytes) => gigabytes * MEGABYTES_PER_GIGABYTE,
  ),
  ...[...steps(1, 4.5, 0.5), ...steps(5, 20, 1), ...steps(25, 100, 5)].map(
    (terabytes) => terabytes * MEGABYTES_PER_TERABYTE,
  ),
];

export const ESTIMATE_PRESETS = [0.5, 1, 2, 5, 10].map(
  (terabytes) => terabytes * MEGABYTES_PER_TERABYTE,
);

export { MEGABYTES_PER_TERABYTE as DEFAULT_ESTIMATE } from '$lib/constants';

export const minimumMonthlyCost = (price: PublicPrice) =>
  monthlyCost(price, price.includedMegabytes);
