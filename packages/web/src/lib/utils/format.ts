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

const byteUnits = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];

export const getBytesWithUnit = (
  bytes: number,
  maxPrecision = 1,
): [number, string] => {
  const magnitude = Math.min(
    Math.floor(Math.log10(Math.max(bytes, 1)) / 3),
    byteUnits.length - 1,
  );

  return [
    Number((bytes / 1000 ** magnitude).toFixed(maxPrecision)),
    byteUnits[magnitude],
  ];
};

export const formatBytes = (bytes: number, maxPrecision?: number) => {
  const [size, unit] = getBytesWithUnit(bytes, maxPrecision);

  return `${size.toLocaleString(getLocale())} ${unit}`;
};
