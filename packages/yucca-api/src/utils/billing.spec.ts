import { env } from 'src/env.js';
import { dueBillingReminder, estimateMonthlyCost, isBillingRequired, isChargeDue } from 'src/utils/billing.js';
import { formatEmailBytes, formatEmailMoney } from 'src/utils/email.js';

const DAY = 86_400_000;
const startsAt = new Date('2027-02-01T00:00:00Z');
const before = (days: number) => new Date(startsAt.getTime() - days * DAY);

describe('isBillingRequired', () => {
  afterEach(() => {
    env.BILLING_STARTS_AT = null;
  });

  it('is not required without a start date', () => {
    expect(isBillingRequired(startsAt)).toBe(false);
  });

  it('is not required before the start date', () => {
    env.BILLING_STARTS_AT = startsAt;

    expect(isBillingRequired(before(1))).toBe(false);
  });

  it('is required from the start date', () => {
    env.BILLING_STARTS_AT = startsAt;

    expect(isBillingRequired(startsAt)).toBe(true);
  });
});

describe('dueBillingReminder', () => {
  const noticedAt = before(30);

  it.each([
    [20, undefined],
    [14, 14],
    [10, 14],
    [7, 7],
    [5, 7],
    [3, 3],
    [2, 3],
    [0.5, 1],
  ])('%d days before billing starts, the due reminder is %s', (daysLeft, due) => {
    expect(dueBillingReminder(startsAt, noticedAt, before(daysLeft))).toBe(due);
  });

  it('sends nothing once billing has started', () => {
    expect(dueBillingReminder(startsAt, noticedAt, startsAt)).toBeUndefined();
  });

  it('skips reminders whose window opened before the first billing email', () => {
    expect(dueBillingReminder(startsAt, before(5), before(4))).toBeUndefined();
    expect(dueBillingReminder(startsAt, before(5), before(2))).toBe(3);
  });
});

describe('estimateMonthlyCost', () => {
  afterEach(() => {
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = 125_952;
    env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = null;
  });

  it('charges the price for each terabyte stored', () => {
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = 0;

    expect(estimateMonthlyCost(2_000_000_000_000, '650')).toBe(1300);
  });

  it('charges at least the minimum usage', () => {
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = 500_000;

    expect(estimateMonthlyCost(1_000_000_000, '650')).toBe(325);
  });

  it('charges the minimum usage at its own price', () => {
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = 500_000;
    env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 300;

    expect(estimateMonthlyCost(1_000_000_000_000, '650')).toBe(625);
  });
});

describe('email formatting', () => {
  it.each([
    [0, '0 B'],
    [999, '999 B'],
    [1_500_000_000, '1.5 GB'],
    [2_345_678_000_000, '2.35 TB'],
  ])('formats %d bytes as %s', (bytes, formatted) => {
    expect(formatEmailBytes(bytes)).toBe(formatted);
  });

  it('formats amounts in minor units', () => {
    expect(formatEmailMoney(1300, 'usd')).toBe('$13.00');
    expect(formatEmailMoney(1300, 'jpy')).toBe('¥1,300');
  });
});

describe('isChargeDue', () => {
  beforeEach(() => {
    env.BILLING_MINIMUM_CHARGE = 4200;
    env.BILLING_MAX_CARRIED_PERIODS = 2;
  });

  it('waits while the amount is below the minimum charge and the balance has been carried fewer periods than allowed', () => {
    expect(isChargeDue(4199, 1)).toBe(false);
  });

  it('is due once the amount reaches the minimum charge', () => {
    expect(isChargeDue(4200, 0)).toBe(true);
  });

  it('is due once the balance has been carried the most periods allowed', () => {
    expect(isChargeDue(1, 2)).toBe(true);
  });

  it('follows the configured number of carried periods', () => {
    env.BILLING_MAX_CARRIED_PERIODS = 3;

    expect(isChargeDue(1, 2)).toBe(false);
    expect(isChargeDue(1, 3)).toBe(true);
  });
});
