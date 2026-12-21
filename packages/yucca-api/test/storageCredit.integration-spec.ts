import { Kysely } from 'kysely';
import { randomUUID } from 'node:crypto';
import { BillingMetricsRepository } from 'src/repositories/billingMetrics.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { StorageCreditRepository } from 'src/repositories/storageCredit.repository.js';
import { DB } from 'src/schema/index.js';
import { getKyselyConfig } from 'src/utils/database.js';
import { newLoggerRepositoryMock } from './mocks.js';
import { testUtils } from './testUtils.js';

describe('Storage credits', () => {
  const db = new Kysely<DB>(getKyselyConfig());
  const credits = new StorageCreditRepository(db);
  const day = new Date('2027-04-01');
  const issue = (userId: string, megabyteMonths: number, endsAt: Date | null = null, reference = randomUUID()) =>
    credits.issue({
      userId,
      megabyteMonths,
      endsAt,
      reference,
      source: 'staff',
      createdBy: 'staff',
      reason: 'test',
      createdAt: day,
    });
  const meter = (userId: string, date = day, bytes = 100_000_000_000) =>
    credits.record({ userId, userIds: [userId], day: date, excessBytes: bytes });
  const database = new DatabaseRepository(db, newLoggerRepositoryMock() as never);
  beforeAll(async () => {
    await database.runMigrations();
  });
  let userId: string;
  beforeEach(async () => {
    await testUtils.resetDatabase();
    const { user } = await testUtils.createUser('credit', 'credit@example.com', 'credit');
    userId = user.id;
  });
  afterAll(async () => {
    await database.shutdown();
  });

  it('serializes retries and spends expiring credits before permanent ones, even with late readings', async () => {
    const request = randomUUID();
    const [a, b] = await Promise.all([issue(userId, 600_000, null, request), issue(userId, 600_000, null, request)]);
    expect(a.credit.id).toBe(b.credit.id);
    expect([a.created, b.created].toSorted()).toEqual([false, true]);
    await expect(issue(userId, 650_000, null, request)).rejects.toThrow('different credits');
    await issue(userId, 200_000, new Date('2027-04-02'));
    await Promise.all([meter(userId), meter(userId)]);
    await meter(userId, new Date('2027-04-02'));
    expect(await credits.balances(userId, new Date('2027-04-03'))).toMatchObject({
      available: 300_000,
      access: true,
      history: [
        { spent: 200_000, available: 0 },
        { spent: 300_000, available: 300_000 },
      ],
    });
  });

  it('keeps offer and staff spending separate and excludes expired balances from available credit', async () => {
    const offer = await db
      .insertInto('storageOffers')
      .values({
        isCredit: true,
        name: 'Supporters',
        createdBy: 'admin',
        requiresSubscription: false,
        keepMinimum: false,
        roleIds: ['123456789012345678'],
        discordUserIds: [],
        freeGigabytes: 1500,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const { credit } = await credits.issue({
      userId,
      source: 'offer',
      reference: offer.id,
      megabyteMonths: 1_500_000,
      createdAt: day,
      endsAt: new Date('2027-04-04'),
      reason: 'offer',
      createdBy: 'admin',
    });
    await db
      .insertInto('storageOfferClaims')
      .values({ offerId: offer.id, creditId: credit.id, userId, discordUserId: '123456789012345678', claimedAt: day })
      .execute();
    await issue(userId, 750_000);
    await meter(userId, day, 12_000_000_000_000);
    await meter(userId, new Date('2027-04-02'), 12_000_000_000_000);
    const metrics = new BillingMetricsRepository(db);
    expect(await metrics.storageCredits(new Date('2027-04-03'))).toEqual(
      expect.arrayContaining([
        { id: offer.id, issued: 1_500_000, spent: 800_000, available: 700_000 },
        { id: 'direct', issued: 750_000, spent: 0, available: 750_000 },
      ]),
    );
    expect(await metrics.storageCredits(new Date('2027-04-04'))).toContainEqual({
      id: offer.id,
      issued: 1_500_000,
      spent: 800_000,
      available: 0,
    });
  });

  it('never counts a concurrent reservation as both spendable credit and paid coverage', async () => {
    await issue(userId, 500_000);
    let committed = false;
    const reader = new StorageCreditRepository(
      db.withPlugin({
        transformQuery: ({ node }) => node,
        async transformResult({ result }) {
          if (!committed) {
            committed = true;
            await meter(userId);
          }
          return result;
        },
      }),
    );
    const before = await reader.balances(userId, day);
    expect(committed).toBe(true);
    expect(before).toMatchObject({ available: 500_000, covered: 0 });
    const after = await credits.balances(userId, day);
    expect(after).toMatchObject({ available: 0, covered: 496_667 });
  });

  it('preserves paid coverage after expiry, with no second floor or debt', async () => {
    await issue(userId, 700_000, new Date('2027-04-02'));
    await meter(userId);
    const second = new Date('2027-04-02');
    expect(await credits.balances(userId, second)).toMatchObject({ access: true, available: 0 });
    await meter(userId, second, 25_000_000_000_000);
    expect(await credits.balances(userId, new Date('2027-04-03'))).toMatchObject({ access: false, available: 0 });
    expect(await credits.balances(userId, new Date('2027-05-01'))).toMatchObject({ access: false, covered: 0 });
  });

  it('keeps a sub-minimum balance available for a later top-up, and preserves spent amounts after revocation', async () => {
    const first = await issue(userId, 200_000);
    await meter(userId);
    expect(await credits.balances(userId, day)).toMatchObject({ available: 200_000, access: false });
    await issue(userId, 400_000);
    await meter(userId, new Date('2027-04-02'));
    expect(await credits.balances(userId, new Date('2027-04-03'))).toMatchObject({ available: 100_000, access: true });
    await credits.revoke(userId, first.credit.id, 'operator');
    expect(await db.selectFrom('storageCreditDebits').selectAll().execute()).toHaveLength(2);
  });
});
