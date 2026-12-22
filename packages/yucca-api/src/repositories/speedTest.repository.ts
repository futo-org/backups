import { Injectable } from '@nestjs/common';
import { ExpressionBuilder, Insertable, Kysely, Selectable, sql, Updateable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { SpeedTestDirection, SpeedTestState, SpeedTestTrigger } from 'src/enum.js';
import { inTransaction } from 'src/repositories/transaction.js';
import { DB } from 'src/schema/index.js';
import { SpeedTestTable } from 'src/schema/tables/speedTest.table.js';
import { SpeedTestResultTable } from 'src/schema/tables/speedTestResult.table.js';
import { SpeedTestMeasurement } from 'src/types/speedTest.js';
import { SILENCE_LIMIT_MS } from 'src/utils/speedTest.js';

const RESULTS_PER_USER = 20;

// Finishing an upload needs both locks; every caller taking them in this order is what rules out a deadlock.
const LOCK_ORDER = [SpeedTestDirection.Upload, SpeedTestDirection.Download];
const SLOT_HOLDING_STATES = [SpeedTestState.Ready, SpeedTestState.Running];

export type SpeedTest = Selectable<SpeedTestTable>;
export type SpeedTestResult = Selectable<SpeedTestResultTable>;

@Injectable()
export class SpeedTestRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  withQueueLock<T>(
    siteCode: string,
    directions: SpeedTestDirection[],
    operation: (tests: SpeedTestRepository, now: Date) => Promise<T>,
  ): Promise<T> {
    return inTransaction(this.db, async (transaction) => {
      const locked = LOCK_ORDER.filter((direction) => directions.includes(direction));
      for (const direction of locked) {
        await sql`SELECT pg_advisory_xact_lock(hashtext(${`speed-test:${siteCode}:${direction}`}))`.execute(
          transaction,
        );
      }

      // now() is frozen at the start of the transaction, before the wait for the lock.
      const {
        rows: [{ now }],
      } = await sql<{ now: Date }>`SELECT clock_timestamp() AS now`.execute(transaction);

      const tests = new SpeedTestRepository(transaction);
      await tests.expireLapsed(siteCode, locked, now);
      return operation(tests, now);
    });
  }

  private expireLapsed(siteCode: string, directions: SpeedTestDirection[], now: Date) {
    return this.db
      .updateTable('speedTests')
      .set({ state: SpeedTestState.Expired })
      .where('siteCode', '=', siteCode)
      .where('direction', 'in', directions)
      .where(({ and, eb, or }) =>
        or([
          and([eb('state', '=', SpeedTestState.Queued), eb('lastSeenAt', '<', silentSince(now))]),
          and([eb('state', 'in', SLOT_HOLDING_STATES), eb('expiresAt', '<=', now)]),
        ]),
      )
      .execute();
  }

  getById(id: string): Promise<SpeedTest | undefined> {
    return this.db.selectFrom('speedTests').selectAll().where('id', '=', id).executeTakeFirst();
  }

  create(test: Insertable<SpeedTestTable>): Promise<SpeedTest> {
    return this.db.insertInto('speedTests').values(test).returningAll().executeTakeFirstOrThrow();
  }

  update(id: string, changes: Updateable<SpeedTestTable>): Promise<SpeedTest> {
    return this.db.updateTable('speedTests').set(changes).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  }

  getUnfinished(userId: string, now: Date) {
    return this.db
      .selectFrom('speedTests')
      .select('id')
      .where('userId', '=', userId)
      .where(isUnfinished(now))
      .executeTakeFirst();
  }

  getSlotHolders(siteCode: string, direction: SpeedTestDirection): Promise<SpeedTest[]> {
    return this.db
      .selectFrom('speedTests')
      .selectAll()
      .where('siteCode', '=', siteCode)
      .where('direction', '=', direction)
      .where('state', 'in', SLOT_HOLDING_STATES)
      .execute();
  }

  getQueue(siteCode: string, direction: SpeedTestDirection): Promise<SpeedTest[]> {
    return this.db
      .selectFrom('speedTests')
      .selectAll()
      .where('siteCode', '=', siteCode)
      .where('direction', '=', direction)
      .where('state', '=', SpeedTestState.Queued)
      .orderBy(({ eb }) => eb('trigger', '=', SpeedTestTrigger.Automatic))
      .orderBy('queuedAt')
      .orderBy('id')
      .execute();
  }

  async getLastManualMeasurement(userId: string): Promise<Date | null> {
    const row = await this.db
      .selectFrom('speedTests')
      .select(({ fn }) => fn.max('measuredAt').as('measuredAt'))
      .where('userId', '=', userId)
      .where('trigger', '=', SpeedTestTrigger.Manual)
      .executeTakeFirst();

    return row?.measuredAt ?? null;
  }

  async countStarted(userId: string, since: Date): Promise<number> {
    const { count } = await this.db
      .selectFrom('speedTests')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .where('userId', '=', userId)
      .where('createdAt', '>', since)
      .where(({ eb, or }) => or([eb('startedAt', 'is not', null), eb('direction', '=', SpeedTestDirection.Download)]))
      .executeTakeFirstOrThrow();

    return Number(count);
  }

  async hasFullResult(userId: string, connectionId: string | null): Promise<boolean> {
    const row = await this.db
      .selectFrom('speedTestResults')
      .select('id')
      .where('userId', '=', userId)
      .where('connectionId', 'is not distinct from', connectionId)
      .where('download', 'is not', null)
      .limit(1)
      .executeTakeFirst();

    return row !== undefined;
  }

  async saveUpload(
    {
      id,
      userId,
      connectionId,
      siteCode,
      trigger,
      connections,
      hostApp,
      hostVersion,
      sdkVersion,
      os,
      ipAddress,
    }: SpeedTest,
    upload: SpeedTestMeasurement,
    now: Date,
  ) {
    await this.db
      .insertInto('speedTestResults')
      .values({
        id,
        userId,
        connectionId,
        siteCode,
        trigger,
        connections,
        hostApp,
        hostVersion,
        sdkVersion,
        os,
        ipAddress,
        upload,
        createdAt: now,
      })
      .execute();
    await this.trimResults(userId);
  }

  async saveDownload(id: string, download: SpeedTestMeasurement) {
    await this.db.updateTable('speedTestResults').set({ download }).where('id', '=', id).execute();
  }

  private trimResults(userId: string) {
    return this.db
      .deleteFrom('speedTestResults')
      .where('userId', '=', userId)
      .where('id', 'not in', (qb) =>
        qb
          .selectFrom('speedTestResults')
          .select('id')
          .where('userId', '=', userId)
          .orderBy('createdAt', 'desc')
          .limit(RESULTS_PER_USER),
      )
      .where('id', 'not in', (qb) =>
        qb
          .selectFrom('speedTestResults')
          .distinctOn('connectionId')
          .select('id')
          .where('userId', '=', userId)
          .orderBy('connectionId')
          .orderBy('createdAt', 'desc'),
      )
      .execute();
  }

  getResult(id: string): Promise<SpeedTestResult | undefined> {
    return this.db.selectFrom('speedTestResults').selectAll().where('id', '=', id).executeTakeFirst();
  }

  getResults(userId: string): Promise<SpeedTestResult[]> {
    return this.db
      .selectFrom('speedTestResults')
      .selectAll()
      .where('userId', '=', userId)
      .orderBy('createdAt', 'desc')
      .execute();
  }

  getLatestResults(): Promise<SpeedTestResult[]> {
    return this.db
      .selectFrom('speedTestResults')
      .distinctOn(['userId', 'connectionId'])
      .selectAll()
      .orderBy('userId')
      .orderBy('connectionId')
      .orderBy('createdAt', 'desc')
      .execute();
  }

  async getQueueLengths(now: Date) {
    const rows = await this.db
      .selectFrom('speedTests')
      .select(({ fn }) => ['siteCode', 'direction', fn.countAll<string>().as('count')])
      .where('state', '=', SpeedTestState.Queued)
      .where('lastSeenAt', '>=', silentSince(now))
      .groupBy(['siteCode', 'direction'])
      .execute();

    return rows.map((row) => ({ ...row, count: Number(row.count) }));
  }

  async deleteFinished(createdBefore: Date, now: Date) {
    await this.db
      .deleteFrom('speedTests')
      .where('createdAt', '<', createdBefore)
      .where((eb) => eb.not(isUnfinished(now)(eb)))
      .execute();
  }
}

const isUnfinished =
  (now: Date) =>
  ({ and, eb, or }: ExpressionBuilder<DB, 'speedTests'>) =>
    or([
      and([eb('state', '=', SpeedTestState.Queued), eb('lastSeenAt', '>=', silentSince(now))]),
      and([eb('state', 'in', SLOT_HOLDING_STATES), eb('expiresAt', '>', now)]),
    ]);

const silentSince = (now: Date) => new Date(now.getTime() - SILENCE_LIMIT_MS);
