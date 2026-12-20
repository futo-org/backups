const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const utcDateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});

const utcDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const number = new Intl.NumberFormat();

const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

const toDate = (value: string | Date) => (typeof value === 'string' ? new Date(value) : value);

export const formatDateTime = (value: string | Date | null | undefined) =>
  value ? dateTime.format(toDate(value)) : '—';

export const formatDate = (value: string | Date | null | undefined) => (value ? date.format(toDate(value)) : '—');

export const formatUtcDateTime = (value: string | Date | null | undefined) =>
  value ? `${utcDateTime.format(toDate(value))} UTC` : '—';

export const formatUtcDate = (value: string | Date | null | undefined) =>
  value ? `${utcDate.format(toDate(value))} UTC` : '—';

export const formatRelative = (value: string | Date | null | undefined, now = Date.now()) => {
  if (!value) {
    return '—';
  }
  const seconds = (toDate(value).getTime() - now) / 1000;
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) {
      return relative.format(Math.round(seconds / size), unit);
    }
  }
  return relative.format(Math.round(seconds), 'second');
};

export const formatNumber = (value: number) => number.format(value);

export const formatBytes = (bytes: number, system: 'binary' | 'decimal' = 'binary') => {
  const divisor = system === 'decimal' ? 1000 : 1024;
  const units = system === 'decimal' ? ['B', 'kB', 'MB', 'GB', 'TB', 'PB'] : ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let value = bytes;
  let index = 0;
  while (value >= divisor && index < units.length - 1) {
    value /= divisor;
    index++;
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
};

export const formatMoney = (minorUnits: number, currency: string) => {
  const format = new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase() });
  const { maximumFractionDigits = 2 } = format.resolvedOptions();

  return format.format(minorUnits / 10 ** maximumFractionDigits);
};
