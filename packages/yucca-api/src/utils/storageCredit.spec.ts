import { MS_PER_DAY } from '@common/server';
import { MB } from 'src/constants.js';
import { CREDIT_MINIMUM, measureCreditUsage, newCreditPeriod, periodDays, remainingCoverage } from './storageCredit.js';
import { chargedMegabyteMonths } from './usageMath.js';

describe('storage credits', () => {
  it.each(['2028-02-01', '2027-02-01', '2027-04-01', '2027-07-01'])(
    'charges exactly one TB-month across %s',
    (start) => {
      const period = newCreditPeriod(new Date(start));
      let previous;
      let spent = 0;
      for (let i = 0; i < periodDays(period); i++) {
        const next = measureCreditUsage(
          period,
          previous,
          1_000_000 * MB,
          true,
          1_000_000 - spent,
          false,
          CREDIT_MINIMUM,
        );
        spent += next.debit;
        previous = next;
      }
      expect(spent).toBe(1_000_000);
    },
  );
  it('preserves the anchor through short months', () => {
    const jan = newCreditPeriod(new Date('2027-01-31'));
    expect(periodDays(jan) * MS_PER_DAY).toBe(28 * MS_PER_DAY);
    expect(newCreditPeriod(jan.periodEnd, jan.anchorDay).periodEnd).toEqual(new Date('2027-03-31'));
  });
  it('reserves the minimum once on the first uncovered byte and keeps the resulting coverage', () => {
    const period = newCreditPeriod(new Date('2027-04-01'));
    const measure = (bytes: number, available: number, previous?: ReturnType<typeof measureCreditUsage>) =>
      measureCreditUsage(period, previous, bytes, bytes > 0, available, false, CREDIT_MINIMUM);
    expect(measure(0, CREDIT_MINIMUM).debit).toBe(0);
    expect(measure(1, CREDIT_MINIMUM - 1).debit).toBe(0);
    const first = measure(1, CREDIT_MINIMUM);
    expect(first.debit).toBe(CREDIT_MINIMUM);
    expect(remainingCoverage({ ...period, ...first })).toBe(CREDIT_MINIMUM);
    expect(measure(100_000 * MB, 0, first).debit).toBe(0);
    expect(measure(20_000_000 * MB, 0, first).required).toBe(CREDIT_MINIMUM);
  });
  it.each([
    [500_000, 250_000, 150],
    [500_000, 500_000, 0],
    [1_000_000, 500_000, 325],
    [1_000_000, 1_000_000, 0],
  ])('prices %i MB-months with %i credits', (required, funded, cents) => {
    const units = chargedMegabyteMonths([{ megabyteMonths: required, required, funded }], 500_000, 300, '0.00065');
    expect(Math.round(units * 0.000_65)).toBe(cents);
  });
});
