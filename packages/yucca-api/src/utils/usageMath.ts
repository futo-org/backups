import { MS_PER_DAY, SECONDS_PER_DAY } from '@common/server';
import { MB_PER_TB, MIB, SECONDS_PER_MONTH, STRIPE_DECIMAL_PLACES } from 'src/constants.js';

export const toTerabyteMonths = (megabyteMonths: number) => (megabyteMonths / MB_PER_TB).toFixed(STRIPE_DECIMAL_PLACES);

export const toMegabyteMonths = (terabyteMonths: unknown) => Math.round(Number(String(terabyteMonths)) * MB_PER_TB);

export const pricePerMegabyteMonth = (pricePerTerabyteMonth: number) => String(pricePerTerabyteMonth / MB_PER_TB);

export const dayMegabyteMonths = (billableBytes: number): number =>
  Math.round((billableBytes * SECONDS_PER_DAY) / (MIB * SECONDS_PER_MONTH));

export const amountForMegabyteMonths = (megabyteMonths: number, unitAmountDecimal: string): number =>
  Math.round(megabyteMonths * Number(unitAmountDecimal));

export const toUtcDay = (at: Date): string => at.toISOString().slice(0, 10);

export const toUsageRecord = <T extends { day: Date; megabyteMonths: number }>(record: T) => ({
  ...record,
  day: toUtcDay(record.day),
  megabyteMonths: Number(record.megabyteMonths),
});

export const formatUtcDay = (at: Date): string =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(at);

export const startOfUtcDay = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

export const addUtcDays = (day: string, days: number): string =>
  toUtcDay(new Date(startOfUtcDay(day).getTime() + days * MS_PER_DAY));

export const firstUsageDayFrom = (at: Date): string => {
  const noonAligned = new Date(at.getTime() - MS_PER_DAY / 2);
  const day = toUtcDay(noonAligned);

  return startOfUtcDay(day).getTime() === noonAligned.getTime() ? day : addUtcDays(day, 1);
};

export const utcDaysBetween = (from: string, until: string): string[] => {
  const days: string[] = [];

  for (let day = from; day < until; day = addUtcDays(day, 1)) {
    days.push(day);
  }

  return days;
};

export const sumMegabyteMonths = (records: { megabyteMonths: number }[]): number =>
  records.reduce((sum, { megabyteMonths }) => sum + megabyteMonths, 0);

export const billedMegabyteMonths = (records: { megabyteMonths: number }[], minimum: number): number =>
  records.length === 0 ? 0 : Math.max(sumMegabyteMonths(records), minimum);
