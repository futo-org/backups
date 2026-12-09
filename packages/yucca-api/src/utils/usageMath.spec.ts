import { MIB, SECONDS_PER_MONTH } from 'src/constants.js';
import {
  addUtcDays,
  amountForMegabyteMonths,
  dayMegabyteMonths,
  firstUsageDayFrom,
  toUtcDay,
  utcDaysBetween,
} from 'src/utils/usageMath.js';

const daysPerMonth = SECONDS_PER_MONTH / 86_400;

describe('dayMegabyteMonths', () => {
  it('charges one day of storage as a 30.4375th of a month', () => {
    expect(dayMegabyteMonths(Math.round(daysPerMonth * 1000) * MIB)).toBe(1000);
  });

  it('returns whole megabyte-months', () => {
    expect(Number.isInteger(dayMegabyteMonths(123_456_789_012))).toBe(true);
  });

  it('loses at most half a megabyte-month a day to rounding', () => {
    const bytes = 500 * 1024 * MIB + 12_345;
    const exact = bytes / MIB / daysPerMonth;

    expect(Math.abs(dayMegabyteMonths(bytes) - exact)).toBeLessThanOrEqual(0.5);
  });

  it('rounds storage below half a megabyte-month for the day to nothing', () => {
    expect(dayMegabyteMonths(15 * MIB)).toBe(0);
    expect(dayMegabyteMonths(16 * MIB)).toBe(1);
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
