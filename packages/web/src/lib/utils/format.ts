import { getLocale } from '@immich/ui';

export const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString(getLocale(), {
    dateStyle: 'long',
    timeZone: 'UTC',
  });

export const formatShortDate = (iso: string) =>
  new Date(iso).toLocaleDateString(getLocale(), {
    dateStyle: 'medium',
    timeZone: 'UTC',
  });

export const formatMoney = (minorUnits: number, currency: string) => {
  const format = new Intl.NumberFormat(getLocale(), {
    style: 'currency',
    currency: currency.toUpperCase(),
  });
  const { maximumFractionDigits = 2 } = format.resolvedOptions();

  return format.format(minorUnits / 10 ** maximumFractionDigits);
};
