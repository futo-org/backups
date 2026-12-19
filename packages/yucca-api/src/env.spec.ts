import { envSchema, jwtKeys } from 'src/env.js';

const shellEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('STRIPE_') && !name.startsWith('BILLING_')),
);
const parse = (overrides: Record<string, string>) => envSchema.safeParse({ ...shellEnv, ...overrides });
const issuePaths = (overrides: Record<string, string>) =>
  parse(overrides).error?.issues.map(({ path }) => path.join('.')) ?? [];

const stripe = {
  STRIPE_SECRET_KEY: 'sk_test_1',
  STRIPE_WEBHOOK_SECRET: 'whsec_1',
  STRIPE_PRICE_ID: 'price_1',
  BILLING_RETURN_URL: 'https://backups.example/billing',
  STRIPE_PUBLISHABLE_KEY: 'pk_test_1',
};

describe('billing settings', () => {
  it('leaves billing off when no Stripe setting is given', () => {
    expect(issuePaths({})).toEqual([]);
  });

  it('accepts a complete Stripe configuration', () => {
    expect(issuePaths(stripe)).toEqual([]);
  });

  it('names every setting Stripe still needs once its secret key is set', () => {
    expect(issuePaths({ STRIPE_SECRET_KEY: 'sk_test_1', BILLING_RETURN_URL: '' })).toEqual([
      'STRIPE_WEBHOOK_SECRET',
      'STRIPE_PRICE_ID',
      'BILLING_RETURN_URL',
      'STRIPE_PUBLISHABLE_KEY',
    ]);
  });

  it('needs the publishable key only when some countries pay through the card form', () => {
    expect(issuePaths({ ...stripe, STRIPE_PUBLISHABLE_KEY: '' })).toEqual(['STRIPE_PUBLISHABLE_KEY']);
    expect(issuePaths({ ...stripe, STRIPE_PUBLISHABLE_KEY: '', BILLING_SELF_MANAGED_COUNTRIES: '' })).toEqual([]);
  });

  it('refuses a billing start date without Stripe', () => {
    expect(issuePaths({ BILLING_STARTS_AT: '2027-01-01' })).toEqual(['STRIPE_SECRET_KEY']);
  });

  it('normalises configured billing country aliases', () => {
    const result = parse({ BILLING_REFUSED_COUNTRIES: ' uk, ru ' });

    expect(result.data?.BILLING_REFUSED_COUNTRIES).toEqual(['GB', 'RU']);
  });

  it('defaults the self-payment countries to the United States', () => {
    expect(parse({}).data?.BILLING_SELF_MANAGED_COUNTRIES).toEqual(['US']);
  });

  it('defaults minimum billing to 123 GiB-months and a US$42 minimum charge', () => {
    expect(parse({}).data).toMatchObject({ BILLING_MINIMUM_MEGABYTE_MONTHS: 125_952, BILLING_MINIMUM_CHARGE: 4200 });
  });

  it('carries a balance below the minimum charge for at most two periods by default', () => {
    expect(parse({}).data?.BILLING_MAX_CARRIED_PERIODS).toBe(2);
  });

  it('reads the most periods a balance is carried from the environment', () => {
    expect(parse({ BILLING_MAX_CARRIED_PERIODS: '5' }).data?.BILLING_MAX_CARRIED_PERIODS).toBe(5);
  });

  it('charges the minimum usage at the price unless told what it costs', () => {
    expect(parse({}).data?.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE).toBeNull();
    expect(
      parse({ BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE: '' }).data?.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE,
    ).toBeNull();
    expect(parse({ BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE: '300' }).data?.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE).toBe(
      300,
    );
  });

  it.each(['BILLING_REFUSED_COUNTRIES', 'BILLING_SELF_MANAGED_COUNTRIES'])('rejects region groupings in %s', (name) => {
    expect(issuePaths({ [name]: 'EU' })).toEqual([name]);
  });

  it.each([
    ['STRIPE_SECRET_KEY', 'pk_test_1'],
    ['STRIPE_WEBHOOK_SECRET', 'sk_test_1'],
    ['STRIPE_PRICE_ID', 'prod_1'],
  ])('refuses %s set to %s', (name, value) => {
    expect(issuePaths({ ...stripe, [name]: value })).toEqual([name]);
  });
});

describe('shared settings', () => {
  it('start without any customer API setting', () => {
    const result = envSchema.safeParse({
      POSTGRES_HOST: 'localhost',
      POSTGRES_USERNAME: 'postgres',
      POSTGRES_PASSWORD: 'postgres',
      POSTGRES_DATABASE: 'yucca',
      LEGACY_SITE_CODE: 'local',
      LEGACY_STORAGE_CLUSTER_CODE: 'local-dev',
    });

    expect(result.error?.issues ?? []).toEqual([]);
  });
});

describe('jwtKeys', () => {
  it('requires a JWT signing key', () => {
    expect(jwtKeys.safeParse({}).error?.issues.map(({ path }) => path.join('.'))).toEqual(['JWT_HYBRID_PRIVATE_KEY']);
  });

  it.each([{ JWT_PRIVATE_KEY: 'key' }, { JWT_HYBRID_PRIVATE_KEY: 'key' }])('accepts either signing key', (keys) => {
    expect(jwtKeys.safeParse(keys).success).toBe(true);
  });
});
