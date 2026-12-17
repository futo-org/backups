import { MS_PER_DAY } from '@common/server';
import {
  AVERAGE_MONTH_DAYS,
  LONGEST_MONTH_DAYS,
  MB,
  MB_PER_TB,
  SHORTEST_MONTH_DAYS,
  STRIPE_DECIMAL_PLACES,
} from 'src/constants.js';

export type BillingPeriod = { periodStart: Date; periodEnd: Date };

export const toTerabyteMonths = (megabyteMonths: number) => (megabyteMonths / MB_PER_TB).toFixed(STRIPE_DECIMAL_PLACES);

export const toMegabyteMonths = (terabyteMonths: unknown) => Math.round(Number(String(terabyteMonths)) * MB_PER_TB);

export const pricePerMegabyteMonth = (pricePerTerabyteMonth: number) => String(pricePerTerabyteMonth / MB_PER_TB);

export const dayMegabyteMonths = (billableBytes: number, monthDays: number): number =>
  Math.round(billableBytes / (MB * monthDays));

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

export const usageDaysIn = ({ periodStart, periodEnd }: BillingPeriod): number =>
  utcDaysBetween(firstUsageDayFrom(periodStart), firstUsageDayFrom(periodEnd)).length;

export const billingMonthDays = (period: BillingPeriod | undefined): number => {
  const days = period ? usageDaysIn(period) : 0;

  return days < SHORTEST_MONTH_DAYS || days > LONGEST_MONTH_DAYS ? AVERAGE_MONTH_DAYS : days;
};

export const sumMegabyteMonths = (records: { megabyteMonths: number }[]): number =>
  records.reduce((sum, { megabyteMonths }) => sum + megabyteMonths, 0);

type DayUsage = { megabyteMonths: number; entitled?: boolean };

const isMinimumWaived = (records: DayUsage[]) => records.every(({ entitled }) => entitled === true);

export const billedMegabyteMonths = (records: DayUsage[], minimum: number): number => {
  if (records.length === 0) {
    return 0;
  }

  return isMinimumWaived(records) ? sumMegabyteMonths(records) : Math.max(sumMegabyteMonths(records), minimum);
};

// Stripe's per-unit price bills a quantity, so a fixed charge for the minimum
// usage becomes the usage that costs it at the price.
export const chargedMegabyteMonths = (
  records: DayUsage[],
  minimum: number,
  minimumCharge: number | null,
  unitAmountDecimal: string | undefined,
): number => {
  const billed = billedMegabyteMonths(records, minimum);
  const unitAmount = Number(unitAmountDecimal);

  if (billed === 0 || minimumCharge === null || !(unitAmount > 0) || isMinimumWaived(records)) {
    return billed;
  }

  return billed - minimum + Math.round(minimumCharge / unitAmount);
};
