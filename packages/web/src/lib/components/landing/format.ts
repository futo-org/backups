import { BYTES_PER_MEGABYTE } from '@futo-org/backups-orchestrator-ui';
import { getLocale } from '@immich/ui';
import { formatBytes } from '$lib/utils/format';

export const formatPrice = (minorUnits: number, currency: string) => {
  const options: Intl.NumberFormatOptions & { trailingZeroDisplay: string } = {
    style: 'currency',
    currency: currency.toUpperCase(),
    trailingZeroDisplay: 'stripIfInteger',
  };
  const format = new Intl.NumberFormat(getLocale(), options);
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;

  return format.format(minorUnits / 10 ** digits);
};

export const formatMegabytes = (megabytes: number) =>
  formatBytes(megabytes * BYTES_PER_MEGABYTE, 2);
