import { addUtcDays, amountForMegabyteMonths, firstUsageDayFrom, toUtcDay } from 'src/utils/usageMath.js';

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
