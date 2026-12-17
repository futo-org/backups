import { DateTime } from 'luxon';

export const formatEmailTimestamp = (date: Date) =>
  DateTime.fromJSDate(date).toUTC().toFormat("d LLL yyyy, HH:mm 'UTC'");

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export const formatEmailBytes = (bytes: number) => {
  const exponent = bytes > 0 ? Math.min(Math.floor(Math.log10(bytes) / 3), BYTE_UNITS.length - 1) : 0;
  const value = new Intl.NumberFormat('en-US', { maximumFractionDigits: exponent === 0 ? 0 : 2 }).format(
    bytes / 1000 ** exponent,
  );

  return `${value} ${BYTE_UNITS[exponent]}`;
};

export const formatEmailMoney = (minorUnits: number, currency: string) => {
  const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;

  return format.format(minorUnits / 10 ** digits);
};

const CARD_BRANDS: Record<string, string> = {
  amex: 'American Express',
  cartes_bancaires: 'Cartes Bancaires',
  diners: 'Diners Club',
  discover: 'Discover',
  eftpos_au: 'eftpos',
  jcb: 'JCB',
  mastercard: 'Mastercard',
  unionpay: 'UnionPay',
  visa: 'Visa',
};

export const formatEmailCard = ({ brand, last4 }: { brand: string; last4: string }) =>
  `${CARD_BRANDS[brand] ?? brand.charAt(0).toUpperCase() + brand.slice(1)} ending in ${last4}`;
