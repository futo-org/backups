import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ESTIMATE,
  ESTIMATE_PRESETS,
  ESTIMATE_SIZES,
  monthlyCost,
  toPublicPrice,
  type PublicPrice,
} from './pricing';

const price: PublicPrice = {
  pricePerTerabyteMonth: '650',
  currency: 'usd',
  includedMegabytes: 500_000,
  includedCharge: 300,
  startsAt: null,
};

describe('monthlyCost', () => {
  it('charges the included amount for anything up to it', () => {
    expect(monthlyCost(price, 0)).toBe(300);
    expect(monthlyCost(price, 500_000)).toBe(300);
  });

  it('adds the per-TB price above the included amount', () => {
    expect(monthlyCost(price, 1_000_000)).toBe(625);
    expect(monthlyCost(price, 1_200_000)).toBe(755);
    expect(monthlyCost(price, 10_000_000)).toBe(6475);
  });

  it('charges the per-TB price from zero when there is no included charge', () => {
    expect(
      monthlyCost(
        { ...price, includedMegabytes: 0, includedCharge: null },
        2_000_000,
      ),
    ).toBe(1300);
  });
});

describe('toPublicPrice', () => {
  const dto = {
    pricePerTerabyteMonth: '650',
    currency: 'usd',
    minimumMegabyteMonths: 500_000,
    minimumMegabyteMonthsCharge: 300,
    startsAt: '2027-01-15T00:00:00.000Z',
  };

  it('keeps a billing start in the future', () => {
    expect(toPublicPrice(dto, new Date('2026-12-19'))?.startsAt).toBe(
      dto.startsAt,
    );
  });

  it('drops a billing start in the past', () => {
    expect(toPublicPrice(dto, new Date('2027-02-01'))?.startsAt).toBeNull();
  });

  it('is null without a price or currency', () => {
    expect(toPublicPrice(null)).toBeNull();
    expect(toPublicPrice({ ...dto, pricePerTerabyteMonth: null })).toBeNull();
    expect(toPublicPrice({ ...dto, currency: null })).toBeNull();
  });
});

describe('estimate sizes', () => {
  it('can reach the default and every preset', () => {
    expect(ESTIMATE_SIZES).toContain(DEFAULT_ESTIMATE);
    for (const preset of ESTIMATE_PRESETS) {
      expect(ESTIMATE_SIZES).toContain(preset);
    }
  });

  it('goes up in size', () => {
    expect(ESTIMATE_SIZES).toEqual(ESTIMATE_SIZES.toSorted((a, b) => a - b));
  });
});
