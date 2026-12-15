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

const currencyFormat = (currency: string, options?: Intl.NumberFormatOptions) =>
  new Intl.NumberFormat(getLocale(), {
    style: 'currency',
    currency: currency.toUpperCase(),
    ...options,
  });

const minorUnitDigits = (currency: string) =>
  currencyFormat(currency).resolvedOptions().maximumFractionDigits ?? 2;

export const formatMoney = (minorUnits: number, currency: string) =>
  currencyFormat(currency).format(minorUnits / 10 ** minorUnitDigits(currency));

export const formatUnitPrice = (minorUnits: string, currency: string) => {
  const digits = minorUnitDigits(currency);

  return currencyFormat(currency, {
    maximumFractionDigits: digits + 2,
  }).format(Number(minorUnits) / 10 ** digits);
};
