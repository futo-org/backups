import { MB, SECONDS_PER_MONTH } from 'src/constants.js';
import {
  addUtcDays,
  amountForMegabyteMonths,
  billedMegabyteMonths,
  chargedMegabyteMonths,
  dayMegabyteMonths,
  firstUsageDayFrom,
  toUtcDay,
  utcDaysBetween,
} from 'src/utils/usageMath.js';

const daysPerMonth = SECONDS_PER_MONTH / 86_400;
const usage = (megabyteMonths: number) => [{ megabyteMonths }];

describe('dayMegabyteMonths', () => {
  it('charges one day of storage as a 30.4375th of a month', () => {
    expect(dayMegabyteMonths(Math.round(daysPerMonth * 1000) * MB)).toBe(1000);
  });

  it('returns whole megabyte-months', () => {
    expect(Number.isInteger(dayMegabyteMonths(123_456_789_012))).toBe(true);
  });

  it('loses at most half a megabyte-month a day to rounding', () => {
    const bytes = 500 * 1000 * MB + 12_345;
    const exact = bytes / MB / daysPerMonth;

    expect(Math.abs(dayMegabyteMonths(bytes) - exact)).toBeLessThanOrEqual(0.5);
  });

  it('rounds storage below half a megabyte-month for the day to nothing', () => {
    expect(dayMegabyteMonths(15 * MB)).toBe(0);
    expect(dayMegabyteMonths(16 * MB)).toBe(1);
  });

  it('treats an empty account as zero', () => {
    expect(dayMegabyteMonths(0)).toBe(0);
  });
});

describe('amountForMegabyteMonths', () => {
  it('prices usage in minor units from a decimal unit amount', () => {
    expect(amountForMegabyteMonths(1_000_000, '0.0006')).toBe(600);
  });

  it('rounds to the nearest minor unit', () => {
    expect(amountForMegabyteMonths(1000, '0.0006')).toBe(1);
    expect(amountForMegabyteMonths(500, '0.0006')).toBe(0);
  });
});

describe('chargedMegabyteMonths', () => {
  it('charges the minimum usage at the price without a minimum usage charge', () => {
    expect(chargedMegabyteMonths(usage(100_000), 500_000, null, '0.00065')).toBe(500_000);
    expect(chargedMegabyteMonths(usage(1_000_000), 500_000, null, '0.00065')).toBe(1_000_000);
  });

  it('charges the minimum usage as the usage its charge buys', () => {
    expect(amountForMegabyteMonths(chargedMegabyteMonths(usage(100_000), 500_000, 300, '0.00065'), '0.00065')).toBe(
      300,
    );
  });

  it('charges usage above the minimum at the price', () => {
    expect(chargedMegabyteMonths(usage(1_000_000), 500_000, 300, '0.00065')).toBe(961_538);
    expect(amountForMegabyteMonths(961_538, '0.00065')).toBe(625);
  });

  it('charges nothing for a period without usage', () => {
    expect(chargedMegabyteMonths([], 500_000, 300, '0.00065')).toBe(0);
  });

  it('falls back to the minimum usage without a price', () => {
    expect(chargedMegabyteMonths(usage(100_000), 500_000, 300, undefined)).toBe(500_000);
  });

  it('waives the minimum for a period that is entitled every day', () => {
    const entitled = [
      { megabyteMonths: 0, entitled: true },
      { megabyteMonths: 0, entitled: true },
    ];

    expect(chargedMegabyteMonths(entitled, 500_000, null, '0.00065')).toBe(0);
    expect(chargedMegabyteMonths(entitled, 500_000, 300, '0.00065')).toBe(0);
  });

  it('charges the minimum for a period with any day without an entitlement', () => {
    const mixed = [
      { megabyteMonths: 0, entitled: true },
      { megabyteMonths: 100, entitled: false },
    ];

    expect(chargedMegabyteMonths(mixed, 500_000, null, '0.00065')).toBe(500_000);
    expect(chargedMegabyteMonths(mixed, 500_000, 300, '0.00065')).toBe(Math.round(300 / 0.000_65));
  });
});

describe('billedMegabyteMonths', () => {
  it('bills nothing without usage', () => {
    expect(billedMegabyteMonths([], 500_000)).toBe(0);
  });

  it('bills at least the minimum for a period with a day without an entitlement', () => {
    expect(billedMegabyteMonths(usage(100), 500_000)).toBe(500_000);
    expect(
      billedMegabyteMonths(
        [
          { megabyteMonths: 0, entitled: true },
          { megabyteMonths: 100, entitled: false },
        ],
        500_000,
      ),
    ).toBe(500_000);
  });

  it('bills nothing for a period entitled every day', () => {
    expect(billedMegabyteMonths([{ megabyteMonths: 0, entitled: true }], 500_000)).toBe(0);
  });
});

describe('UTC days', () => {
  it('names the UTC day of a timestamp', () => {
    expect(toUtcDay(new Date('2026-11-26T23:59:59.999Z'))).toBe('2026-11-26');
  });

  it('crosses month ends', () => {
    expect(addUtcDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(addUtcDays('2026-12-01', -1)).toBe('2026-11-30');
  });

  it('lists the days from the first up to but not including the last', () => {
    expect(utcDaysBetween('2026-11-29', '2026-12-02')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01']);
    expect(utcDaysBetween('2026-11-29', '2026-11-29')).toEqual([]);
  });
});

describe('firstUsageDayFrom', () => {
  it.each([
    ['2026-11-20T00:00:00Z', '2026-11-20'],
    ['2026-11-20T12:00:00Z', '2026-11-20'],
    ['2026-11-20T12:00:01Z', '2026-11-21'],
    ['2026-11-20T18:00:00Z', '2026-11-21'],
  ])('starts a period beginning %s with the usage of %s, whose event is stamped at noon', (at, day) => {
    expect(firstUsageDayFrom(new Date(at))).toBe(day);
  });
});
