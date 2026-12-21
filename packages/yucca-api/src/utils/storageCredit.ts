import { MS_PER_DAY } from '@common/server';
import { MB } from 'src/constants.js';

export const CREDIT_MINIMUM = 500_000;

export type CreditPeriod = { periodStart: Date; periodEnd: Date; anchorDay: number };
export type CreditState = CreditPeriod & { byteDays: string; required: number; funded: number };

export function newCreditPeriod(day: Date, anchorDay = day.getUTCDate()): CreditPeriod {
  const year = day.getUTCFullYear();
  const month = day.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 2, 0)).getUTCDate();
  return { periodStart: day, periodEnd: new Date(Date.UTC(year, month + 1, Math.min(anchorDay, lastDay))), anchorDay };
}

export const periodDays = (period: CreditPeriod) =>
  Math.max(1, Math.round((period.periodEnd.getTime() - period.periodStart.getTime()) / MS_PER_DAY));

export function measureCreditUsage(
  period: CreditPeriod,
  previous: Pick<CreditState, 'byteDays' | 'required' | 'funded'> | undefined,
  excessBytes: number,
  available: number,
) {
  const divisor = BigInt(periodDays(period) * MB);
  const funded = previous?.funded ?? 0;
  const start = BigInt(previous?.byteDays ?? '0');
  const total = start + BigInt(excessBytes);
  const usage = Number((total + divisor / 2n) / divisor);
  const required = Math.max(usage, previous?.required ?? 0, excessBytes > 0 ? CREDIT_MINIMUM : 0);
  const canStart = funded > 0 || available >= CREDIT_MINIMUM;
  const debit = canStart ? Math.min(available, Math.max(0, required - funded)) : 0;
  const covered = funded + debit;
  const overrun = covered < required;
  return {
    debit,
    byteDays: (overrun ? BigInt(covered) * divisor : total).toString(),
    required: overrun ? covered : required,
    funded: covered,
  };
}

export function fundSubscription(required: number, funded: number, available: number) {
  const debit = Math.min(available, Math.max(0, required - funded));
  return { byteDays: '0', required, funded: funded + debit, debit };
}

export function remainingCoverage(state: CreditState) {
  const divisor = BigInt(periodDays(state) * MB);
  return Math.max(0, state.funded - Number(BigInt(state.byteDays) / divisor));
}
