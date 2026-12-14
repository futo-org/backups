import { describe, expect, it } from 'vitest';
import { formatMoney, formatUtcDate, formatUtcDateTime } from './format';

describe('UTC dates', () => {
  it('names the zone and keeps the UTC day', () => {
    expect(formatUtcDate('2026-07-31T23:30:00Z')).toMatch(/31.* UTC$/);
    expect(formatUtcDateTime('2026-07-31T23:30:00Z')).toMatch(/31.*30.* UTC$/);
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
