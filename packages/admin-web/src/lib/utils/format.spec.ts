import { describe, expect, it } from 'vitest';
import { formatBytes, formatMoney, formatUtcDate, formatUtcDateTime } from './format';

describe('UTC dates', () => {
  it('names the zone and keeps the UTC day', () => {
    const at = new Date('2026-07-31T23:30:00Z');
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
    const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

    expect(formatUtcDate(at)).toBe(`${date.format(at)} UTC`);
    expect(formatUtcDateTime(at)).toBe(`${dateTime.format(at)} UTC`);
  });

  it('shows a dash when there is no date', () => {
    expect(formatUtcDate(null)).toBe('—');
    expect(formatUtcDateTime(null)).toBe('—');
  });
});

describe('money', () => {
  it('reads amounts in the minor units of their currency', () => {
    const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' });
    const jpy = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'JPY' });

    expect(formatMoney(1234, 'usd')).toBe(usd.format(12.34));
    expect(formatMoney(1234, 'jpy')).toBe(jpy.format(1234));
  });
});

it('uses the same decimal TB for import progress and support limits', () => {
  expect(formatBytes(10_000_000_000_000, 'decimal')).toBe('10.0 TB');
  expect(formatBytes(1024 ** 4)).toBe('1.0 TiB');
});
