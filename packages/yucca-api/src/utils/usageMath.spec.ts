import { MB, MB_PER_TB } from 'src/constants.js';
import {
  addUtcDays,
  amountForMegabyteMonths,
  billedMegabyteMonths,
  billingMonthDaysOn,
  billingPeriodAt,
  chargedMegabyteMonths,
  dayMegabyteMonths,
  firstUsageDayFrom,
  sumMegabyteMonths,
  toUtcDay,
  usageDaysIn,
  utcDaysBetween,
} from 'src/utils/usageMath.js';

const usage = (megabyteMonths: number) => [{ megabyteMonths }];
const TB = MB * MB_PER_TB;

const period = (start: string, end: string) => ({ periodStart: new Date(start), periodEnd: new Date(end) });

const periods = [
  { name: 'a 28-day February', ...period('2027-02-15T10:00:00Z', '2027-03-15T10:00:00Z'), days: 28 },
  { name: 'a 29-day leap-year February', ...period('2028-02-15T10:00:00Z', '2028-03-15T10:00:00Z'), days: 29 },
  { name: 'a 30-day period', ...period('2027-04-15T10:00:00Z', '2027-05-15T10:00:00Z'), days: 30 },
  { name: 'a 31-day period', ...period('2027-01-15T10:00:00Z', '2027-02-15T10:00:00Z'), days: 31 },
  { name: 'a period anchored on the 31st', ...period('2027-01-31T10:00:00Z', '2027-02-28T10:00:00Z'), days: 28 },
  { name: 'a calendar month', ...period('2027-12-01T00:00:00Z', '2028-01-01T00:00:00Z'), days: 31 },
  { name: 'a period across new year', ...period('2027-12-15T23:00:00Z', '2028-01-15T23:00:00Z'), days: 31 },
];

const sizes = [0, 1, 15 * MB, 16 * MB, 999_999_999, 123_456_789_012, 500 * 1000 * MB + 12_345, TB, 7 * TB + 3, 50 * TB];

const steppedUp = (day: number) => (day < 10 ? TB : 3 * TB);

const billPeriod = (bytesOn: (day: number) => number, days: number) =>
  sumMegabyteMonths(
    Array.from({ length: days }, (_, day) => ({ megabyteMonths: dayMegabyteMonths(bytesOn(day), days) })),
  );

describe('usageDaysIn', () => {
  it.each(periods)('counts $days usage days in $name', ({ periodStart, periodEnd, days }) => {
    expect(usageDaysIn({ periodStart, periodEnd })).toBe(days);
  });

  it('counts the days whose noon falls in the period', () => {
    const { periodStart, periodEnd } = period('2027-01-15T12:00:01Z', '2027-02-15T12:00:01Z');

    expect(firstUsageDayFrom(periodStart)).toBe('2027-01-16');
    expect(usageDaysIn({ periodStart, periodEnd })).toBe(31);
  });

  it('counts each day of consecutive periods once', () => {
    const boundaries = ['2027-01-15', '2027-02-15', '2027-03-15', '2027-04-15', '2027-05-15'].map(
      (day) => new Date(`${day}T10:00:00Z`),
    );
    const counted = boundaries
      .slice(1)
      .map((periodEnd, index) => usageDaysIn({ periodStart: boundaries[index], periodEnd }));

    expect(counted).toEqual([31, 28, 31, 30]);
    expect(counted.reduce((sum, days) => sum + days, 0)).toBe(utcDaysBetween('2027-01-15', '2027-05-15').length);
  });
});

const anchor = (at: string) => new Date(at);

const noon = (day: string) => new Date(`${day}T12:00:00Z`);

describe('billingPeriodAt', () => {
  it.each([
    ['in the current year', anchor('2027-01-31T10:00:00Z')],
    ['years before', anchor('2024-08-31T10:00:00Z')],
    ['years after', anchor('2031-03-31T10:00:00Z')],
  ])('steps months from an anchor on the 31st %s, clamped to short months', (_, billingCycleAnchor) => {
    expect(
      ['2026-12-15', '2027-01-31', '2027-02-10', '2027-03-15', '2027-04-15', '2027-05-10'].map((day) =>
        billingPeriodAt(billingCycleAnchor, noon(day)),
      ),
    ).toEqual([
      period('2026-11-30T10:00:00Z', '2026-12-31T10:00:00Z'),
      period('2027-01-31T10:00:00Z', '2027-02-28T10:00:00Z'),
      period('2027-01-31T10:00:00Z', '2027-02-28T10:00:00Z'),
      period('2027-02-28T10:00:00Z', '2027-03-31T10:00:00Z'),
      period('2027-03-31T10:00:00Z', '2027-04-30T10:00:00Z'),
      period('2027-04-30T10:00:00Z', '2027-05-31T10:00:00Z'),
    ]);
  });

  it('counts the days of each month anchored on the 31st', () => {
    expect(
      ['2026-12-15', '2027-02-10', '2027-03-15', '2027-04-15', '2027-05-10'].map((day) =>
        billingMonthDaysOn(anchor('2027-01-31T10:00:00Z'), day),
      ),
    ).toEqual([31, 28, 31, 30, 31]);
  });

  it.each([
    ['the 31st', anchor('2027-01-31T10:00:00Z'), [29, 31], [28, 31]],
    ['the 30th', anchor('2027-01-30T10:00:00Z'), [30, 30], [29, 30]],
    ['the 29th', anchor('2027-01-29T10:00:00Z'), [31, 29], [30, 29]],
    ['the 15th', anchor('2027-01-15T10:00:00Z'), [31, 29], [31, 28]],
  ] as const)('counts February in leap and other years for an anchor on %s', (_, billingCycleAnchor, leap, common) => {
    expect([
      billingMonthDaysOn(billingCycleAnchor, '2028-02-10'),
      billingMonthDaysOn(billingCycleAnchor, '2028-03-10'),
    ]).toEqual(leap);
    expect([
      billingMonthDaysOn(billingCycleAnchor, '2027-02-10'),
      billingMonthDaysOn(billingCycleAnchor, '2027-03-10'),
    ]).toEqual(common);
  });

  it('ends a month anchored on the 29th on the leap day', () => {
    const billingCycleAnchor = anchor('2027-01-29T10:00:00Z');

    expect(billingPeriodAt(billingCycleAnchor, noon('2028-02-10'))).toEqual(
      period('2028-01-29T10:00:00Z', '2028-02-29T10:00:00Z'),
    );
    expect(billingPeriodAt(billingCycleAnchor, noon('2027-02-10'))).toEqual(
      period('2027-01-29T10:00:00Z', '2027-02-28T10:00:00Z'),
    );
  });

  it('returns to the 30th after February for an anchor on the 30th', () => {
    expect(billingPeriodAt(anchor('2027-01-30T10:00:00Z'), noon('2027-03-10'))).toEqual(
      period('2027-02-28T10:00:00Z', '2027-03-30T10:00:00Z'),
    );
  });

  it('divides a day after a renewal the subscription has not synced yet by the next month', () => {
    const billingCycleAnchor = anchor('2027-01-15T10:00:00Z');

    expect(billingPeriodAt(billingCycleAnchor, noon('2027-02-20'))).toEqual(
      period('2027-02-15T10:00:00Z', '2027-03-15T10:00:00Z'),
    );
    expect(billingMonthDaysOn(billingCycleAnchor, '2027-02-20')).toBe(28);
    expect(billingMonthDaysOn(billingCycleAnchor, '2027-04-20')).toBe(30);
    expect(billingMonthDaysOn(billingCycleAnchor, '2028-02-20')).toBe(29);
  });

  it('divides a day long before the anchor by the month it fell in', () => {
    const billingCycleAnchor = anchor('2027-01-15T10:00:00Z');

    expect(billingPeriodAt(billingCycleAnchor, noon('2024-02-20'))).toEqual(
      period('2024-02-15T10:00:00Z', '2024-03-15T10:00:00Z'),
    );
    expect(billingMonthDaysOn(billingCycleAnchor, '2024-02-20')).toBe(29);
    expect(billingMonthDaysOn(billingCycleAnchor, '2025-02-20')).toBe(28);
    expect(billingMonthDaysOn(billingCycleAnchor, '2026-12-20')).toBe(31);
  });

  it('puts a day whose noon is a renewal in the month that renewal starts', () => {
    const billingCycleAnchor = anchor('2027-01-15T12:00:00Z');

    expect(billingPeriodAt(billingCycleAnchor, noon('2027-02-14'))).toEqual(
      period('2027-01-15T12:00:00Z', '2027-02-15T12:00:00Z'),
    );
    expect(billingPeriodAt(billingCycleAnchor, noon('2027-02-15'))).toEqual(
      period('2027-02-15T12:00:00Z', '2027-03-15T12:00:00Z'),
    );
    expect(billingMonthDaysOn(billingCycleAnchor, '2027-02-14')).toBe(31);
    expect(billingMonthDaysOn(billingCycleAnchor, '2027-02-15')).toBe(28);
  });

  it('divides by whole calendar months for an anchor at midnight on the 1st', () => {
    const billingCycleAnchor = anchor('2027-03-01T00:00:00Z');

    expect(billingPeriodAt(billingCycleAnchor, noon('2027-02-28'))).toEqual(
      period('2027-02-01T00:00:00Z', '2027-03-01T00:00:00Z'),
    );
    expect(billingMonthDaysOn(billingCycleAnchor, '2027-02-28')).toBe(28);
    expect(billingMonthDaysOn(billingCycleAnchor, '2027-03-01')).toBe(31);
  });

  it('keeps the anchor time of day across months', () => {
    const billingCycleAnchor = anchor('2027-01-31T23:59:59.999Z');

    expect(billingPeriodAt(billingCycleAnchor, noon('2027-04-30'))).toEqual(
      period('2027-03-31T23:59:59.999Z', '2027-04-30T23:59:59.999Z'),
    );
    expect(billingPeriodAt(billingCycleAnchor, noon('2027-05-01'))).toEqual(
      period('2027-04-30T23:59:59.999Z', '2027-05-31T23:59:59.999Z'),
    );
  });

  it('divides a day of a month cut short by a cancellation by the full month', () => {
    const billingCycleAnchor = anchor('2027-01-31T10:00:00Z');

    expect(billingPeriodAt(billingCycleAnchor, noon('2027-03-05'))).toEqual(
      period('2027-02-28T10:00:00Z', '2027-03-31T10:00:00Z'),
    );
    expect(billingMonthDaysOn(billingCycleAnchor, '2027-03-05')).toBe(31);
  });

  it.each([
    ['the 31st', anchor('2027-01-31T10:00:00Z')],
    ['the 29th', anchor('2027-01-29T23:59:59Z')],
    ['the 15th at noon', anchor('2027-01-15T12:00:00Z')],
    ['the 1st at midnight', anchor('2027-03-01T00:00:00Z')],
  ])('splits every day into whole months anchored on %s, each billing one month', (_, billingCycleAnchor) => {
    const months = new Map<string, string[]>();

    for (const day of utcDaysBetween('2026-01-01', '2029-01-01')) {
      const { periodStart } = billingPeriodAt(billingCycleAnchor, noon(day));
      months.set(periodStart.toISOString(), [...(months.get(periodStart.toISOString()) ?? []), day]);
    }

    for (const days of months.values()) {
      const monthDays = billingMonthDaysOn(billingCycleAnchor, days[0]);

      expect(days.every((day) => billingMonthDaysOn(billingCycleAnchor, day) === monthDays)).toBe(true);
      expect(monthDays).toBeGreaterThanOrEqual(28);
      expect(monthDays).toBeLessThanOrEqual(31);
    }

    const full = [...months.values()].slice(1, -1);
    expect(full.length).toBeGreaterThanOrEqual(34);
    for (const days of full) {
      expect(days).toHaveLength(billingMonthDaysOn(billingCycleAnchor, days[0]));
      const billed = sumMegabyteMonths(
        days.map((day) => ({ megabyteMonths: dayMegabyteMonths(TB, billingMonthDaysOn(billingCycleAnchor, day)) })),
      );
      expect(Math.abs(billed - MB_PER_TB)).toBeLessThanOrEqual(days.length * 0.5);
    }
  });

  it('refuses to guess a month without a valid anchor', () => {
    expect(() => billingPeriodAt(anchor('not a date'), noon('2027-01-20'))).toThrow();
    expect(() => billingMonthDaysOn(anchor('not a date'), '2027-01-20')).toThrow();
  });
});

describe('dayMegabyteMonths', () => {
  it.each([28, 29, 30, 31])('charges one day of a %i-day period as that share of a month', (days) => {
    expect(dayMegabyteMonths(days * 1000 * MB, days)).toBe(1000);
    expect(dayMegabyteMonths(TB, days)).toBe(Math.round(MB_PER_TB / days));
  });

  it.each([
    [28, 35_714],
    [29, 34_483],
    [30, 33_333],
    [31, 32_258],
  ])('charges a day of 1 TB in a %i-day period as %i MB-months', (days, megabyteMonths) => {
    expect(dayMegabyteMonths(TB, days)).toBe(megabyteMonths);
  });

  it.each(periods)('bills 1 TB held through $name as one TB-month', ({ days }) => {
    const billed = billPeriod(() => TB, days);

    expect(Math.abs(billed - MB_PER_TB)).toBeLessThanOrEqual(days * 0.5);
  });

  it.each([
    [28, 999_992],
    [29, 1_000_007],
    [30, 999_990],
    [31, 999_998],
  ])('bills 1 TB held through a full %i-day period as %i MB-months', (days, megabyteMonths) => {
    expect(billPeriod(() => TB, days)).toBe(megabyteMonths);
  });

  it('bills the same constant usage the same in every period length', () => {
    const billed = [28, 29, 30, 31].map((days) => billPeriod(() => TB, days));

    expect(Math.max(...billed) - Math.min(...billed)).toBeLessThanOrEqual(31);
  });

  it.each([28, 29, 30, 31])('bills constant usage over a full %i-day period as its MB-months', (days) => {
    for (const bytes of sizes) {
      const billed = billPeriod(() => bytes, days);

      expect(Math.abs(billed - bytes / MB)).toBeLessThanOrEqual(days * 0.5);
    }
  });

  it.each([28, 29, 30, 31])('prorates usage that changes mid-way through a %i-day period', (days) => {
    const exact = (10 * MB_PER_TB + (days - 10) * 3 * MB_PER_TB) / days;

    expect(Math.abs(billPeriod(steppedUp, days) - exact)).toBeLessThanOrEqual(days * 0.5);
  });

  it.each([28, 29, 30, 31])('bills the days a subscription covers in a %i-day period, and only those', (days) => {
    const covered = 12;
    const billed = sumMegabyteMonths(
      Array.from({ length: covered }, () => ({ megabyteMonths: dayMegabyteMonths(TB, days) })),
    );

    expect(Math.abs(billed - (covered * MB_PER_TB) / days)).toBeLessThanOrEqual(covered * 0.5);
  });

  it.each([28, 29, 30, 31])('returns whole megabyte-months over %d days', (days) => {
    for (const bytes of [...sizes, 123_456_789_012, 1.5 * MB, 2 ** 53 - 1]) {
      expect(Number.isInteger(dayMegabyteMonths(bytes, days))).toBe(true);
    }
  });

  it.each([28, 29, 30, 31])('loses at most half a megabyte-month a day over %d days', (days) => {
    for (const bytes of sizes) {
      expect(Math.abs(dayMegabyteMonths(bytes, days) - bytes / MB / days)).toBeLessThanOrEqual(0.5);
    }
  });

  it.each([28, 29, 30, 31])('never charges less for more storage over %d days', (days) => {
    let previous = 0;

    for (let bytes = 0; bytes <= 200 * MB; bytes += 250_000) {
      const charged = dayMegabyteMonths(bytes, days);
      expect(charged).toBeGreaterThanOrEqual(previous);
      previous = charged;
    }

    const ordered = sizes.toSorted((a, b) => a - b).map((bytes) => dayMegabyteMonths(bytes, days));
    expect(ordered).toEqual(ordered.toSorted((a, b) => a - b));
  });

  it('charges a day of the same storage more in a shorter period', () => {
    const charged = [28, 29, 30, 31].map((days) => dayMegabyteMonths(TB, days));

    expect(charged).toEqual(charged.toSorted((a, b) => b - a));
  });

  it('rounds storage below half a megabyte-month for the day to nothing', () => {
    expect(dayMegabyteMonths(13 * MB, 28)).toBe(0);
    expect(dayMegabyteMonths(14 * MB, 28)).toBe(1);
    expect(dayMegabyteMonths(15 * MB, 31)).toBe(0);
    expect(dayMegabyteMonths(16 * MB, 31)).toBe(1);
  });

  it.each([28, 29, 30, 31])('treats an empty account as zero over %d days', (days) => {
    expect(dayMegabyteMonths(0, days)).toBe(0);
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
