import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { ExpressionBuilder, Insertable, Kysely, RawBuilder, sql, Updateable } from 'kysely';
import { jsonBuildObject } from 'kysely/helpers/postgres';
import { InjectKysely } from 'nestjs-kysely';
import { BackupStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { AuditLogTable } from 'src/schema/tables/auditLog.table.js';
import { RepositoryTable } from 'src/schema/tables/repository.table.js';
import { toCursorPage } from 'src/utils/pagination.js';
import { z } from 'zod';

const deviceRepositoryName = /^FUTO Devices v1-[0-9a-f]{32}$/;

type RepositoryMetricsJson = {
  sizeBytes: number;
  lastBackup: Date | null;
  lastSuccessfulBackup: Date | null;
  lastBackupDuration?: number;
};

type RepositoryStatusJson = {
  sizeBytes: number;
  lastStarted: Date | null;
  lastBackup: Date | null;
  lastBackupStatus: BackupStatus | null;
  lastBackupDuration: number | null;
};

type RepositoryMeterJson = {
  sizeBytes: number;
  objectCount: number;
  lastUpdated: Date | null;
};

const metricsObject = (eb: ExpressionBuilder<DB, 'repositories' | 'repositoryMetrics'>) =>
  jsonBuildObject({
    sizeBytes: eb.fn.coalesce('repositoryMetrics.sizeBytes', eb.val(0)),
    lastStarted: eb.ref('repositoryMetrics.lastStarted'),
    lastBackup: eb.ref('repositoryMetrics.lastBackup'),
    lastBackupStatus: eb.ref('repositoryMetrics.lastBackupStatus'),
    lastBackupDuration: eb.ref('repositoryMetrics.lastBackupDuration'),
  });

export const metricsJson = (eb: ExpressionBuilder<DB, 'repositories' | 'repositoryMetrics'>) =>
  metricsObject(eb).$castTo<RepositoryMetricsJson>().as('metrics');

const statusJson = (eb: ExpressionBuilder<DB, 'repositories' | 'repositoryMetrics'>) =>
  metricsObject(eb).$castTo<RepositoryStatusJson>().as('metrics');

export const meterJson = (eb: ExpressionBuilder<DB, 'repositories' | 'repositoryMeter'>) =>
  jsonBuildObject({
    sizeBytes: eb.fn.coalesce('repositoryMeter.sizeBytes', eb.val(0)),
    objectCount: eb.fn.coalesce('repositoryMeter.objectCount', eb.val(0)),
    lastUpdated: eb.ref('repositoryMeter.timestamp'),
  })
    .$castTo<RepositoryMeterJson>()
    .as('meter');

type RepositoryScheduleJson = {
  paused: boolean;
  overdueSince: Date | null;
};

const scheduleJson = (eb: ExpressionBuilder<DB, 'repositorySchedules'>) =>
  eb
    .case()
    .when('repositorySchedules.repositoryId', 'is not', null)
    .then(
      jsonBuildObject({
        paused: eb.ref('repositorySchedules.paused'),
        overdueSince: eb.ref('repositorySchedules.overdueSince'),
      }),
    )
    .else(null)
    .end()
    .$castTo<RepositoryScheduleJson | null>()
    .as('schedule');

const ownerJson = (eb: ExpressionBuilder<DB, 'repositories' | 'users'>) =>
  jsonBuildObject({
    id: eb.ref('users.id'),
    name: eb.ref('users.name'),
    email: eb.ref('users.email'),
    disabled: eb.ref('users.disabled'),
  }).as('user');

export type RepositorySortField = 'name' | 'size' | 'lastBackup';

export type RepositoryListOptions = {
  cursor?: string;
  limit: number;
  sort: RepositorySortField;
  order: 'asc' | 'desc';
  userId?: string;
  q?: string;
  connectionType?: string;
  siteCode?: string;
  worm?: boolean;
  status?: BackupStatus | 'none';
};

// Keyset pagination compares the row tuple against the cursor row's, so a
// NULL key would drop rows; size and last backup coalesce to their minimum.
const sortKey: Record<RepositorySortField, (repository: string, metrics: string) => RawBuilder<unknown>> = {
  name: (repository) => sql`${sql.ref(`${repository}.name`)}`,
  size: (_repository, metrics) => sql`coalesce(${sql.ref(`${metrics}.sizeBytes`)}, 0)`,
  lastBackup: (_repository, metrics) => sql`coalesce(${sql.ref(`${metrics}.lastBackup`)}, '-infinity'::timestamptz)`,
};

@Injectable()
export class RepositoryRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  async create(repository: Insertable<RepositoryTable>) {
    const insert = (db: Kysely<DB>) =>
      db.insertInto('repositories').values(repository).returning('id').executeTakeFirstOrThrow();
    if (!deviceRepositoryName.test(repository.name)) {
      const row = await insert(this.db);
      return this.get(row.id);
    }

    const row = await this.db.transaction().execute(async (trx) => {
      await trx
        .selectFrom('users')
        .select('id')
        .where('id', '=', repository.userId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      const existing = await trx
        .selectFrom('repositories')
        .select('id')
        .where('userId', '=', repository.userId)
        .where('name', '=', repository.name)
        .executeTakeFirst();
      if (existing) {
        throw new ConflictException('This device already has a repository. Refresh and open it with its recovery key.');
      }
      return insert(trx);
    });
    return this.get(row.id);
  }

  private select() {
    return this.db
      .selectFrom('repositories')
      .innerJoin('connections', 'connections.id', 'repositories.connectionId')
      .leftJoin('repositoryMetrics', 'repositoryMetrics.id', 'repositories.id')
      .leftJoin('repositoryMeter', 'repositoryMeter.repositoryId', 'repositories.id')
      .leftJoin('repositorySchedules', 'repositorySchedules.repositoryId', 'repositories.id')
      .selectAll('repositories')
      .select('connections.type as connectionType')
      .select(metricsJson)
      .select(meterJson)
      .select(scheduleJson);
  }

  getAll() {
    return this.db.selectFrom('repositories').select(['id', 'userId', 'siteCode', 'storageClusterCode']).execute();
  }

  get(id: string) {
    return this.select().where('repositories.id', '=', id).executeTakeFirstOrThrow();
  }

  async find(id: string) {
    // Postgres rejects a malformed uuid outright (a 500); it cannot name a repository, so it is simply not found.
    if (!z.guid().safeParse(id).success) {
      return;
    }

    return this.select().where('repositories.id', '=', id).executeTakeFirst();
  }

  getByUser(userId: string) {
    return this.select().where('repositories.userId', '=', userId).execute();
  }

  async list({ cursor, limit, sort, order, ...filters }: RepositoryListOptions) {
    const pattern = `%${filters.q?.replaceAll(/[%_\\]/g, String.raw`\$&`)}%`;
    const rows = await this.db
      .selectFrom('repositories')
      .innerJoin('users', 'users.id', 'repositories.userId')
      .innerJoin('connections', 'connections.id', 'repositories.connectionId')
      .leftJoin('repositoryMetrics', 'repositoryMetrics.id', 'repositories.id')
      .select([
        'repositories.id',
        'repositories.name',
        'repositories.worm',
        'repositories.siteCode',
        'repositories.storageClusterCode',
        'repositories.connectionId',
        'connections.type as connectionType',
      ])
      .select(ownerJson)
      .select(statusJson)
      .orderBy(sortKey[sort]('repositories', 'repositoryMetrics'), order)
      .orderBy('repositories.id', order)
      .limit(limit + 1)
      .$if(cursor !== undefined, (qb) =>
        qb.where(
          sql<boolean>`(${sortKey[sort]('repositories', 'repositoryMetrics')}, "repositories"."id") ${sql.raw(order === 'asc' ? '>' : '<')} (select ${sortKey[sort]('cursorRepository', 'cursorMetrics')}, "cursorRepository"."id" from "repositories" as "cursorRepository" left join "repositoryMetrics" as "cursorMetrics" on "cursorMetrics"."id" = "cursorRepository"."id" where "cursorRepository"."id" = ${cursor!})`,
        ),
      )
      .$if(filters.userId !== undefined, (qb) => qb.where('repositories.userId', '=', filters.userId!))
      .$if(filters.q !== undefined, (qb) =>
        qb.where((eb) => eb.or([eb('repositories.name', 'ilike', pattern), eb('users.email', 'ilike', pattern)])),
      )
      .$if(filters.connectionType !== undefined, (qb) => qb.where('connections.type', '=', filters.connectionType!))
      .$if(filters.siteCode !== undefined, (qb) => qb.where('repositories.siteCode', '=', filters.siteCode!))
      .$if(filters.worm !== undefined, (qb) => qb.where('repositories.worm', '=', filters.worm!))
      .$if(filters.status === 'none', (qb) => qb.where('repositoryMetrics.lastBackupStatus', 'is', null))
      .$if(filters.status !== undefined && filters.status !== 'none', (qb) =>
        qb.where('repositoryMetrics.lastBackupStatus', '=', filters.status as BackupStatus),
      )
      .execute();

    return toCursorPage(rows, limit, (row) => row.id);
  }

  statsByConnectionType() {
    return this.db
      .selectFrom('repositories')
      .innerJoin('connections', 'connections.id', 'repositories.connectionId')
      .leftJoin('repositoryMetrics', 'repositoryMetrics.id', 'repositories.id')
      .select((eb) => [
        'connections.type as connectionType',
        eb.fn.countAll<string>().as('count'),
        eb.fn.coalesce(eb.fn.sum<string>('repositoryMetrics.sizeBytes'), eb.val('0')).as('sizeBytes'),
      ])
      .groupBy('connections.type')
      .orderBy('connections.type')
      .execute();
  }

  siteCodes() {
    return this.db.selectFrom('repositories').select('siteCode').distinct().orderBy('siteCode').execute();
  }

  getWithOwner(id: string) {
    return this.db
      .selectFrom('repositories')
      .innerJoin('users', 'users.id', 'repositories.userId')
      .innerJoin('connections', 'connections.id', 'repositories.connectionId')
      .leftJoin('repositoryMetrics', 'repositoryMetrics.id', 'repositories.id')
      .where('repositories.id', '=', id)
      .select([
        'repositories.id',
        'repositories.name',
        'repositories.worm',
        'repositories.siteCode',
        'repositories.storageClusterCode',
        'repositories.connectionId',
        'connections.type as connectionType',
      ])
      .select(ownerJson)
      .select(statusJson)
      .executeTakeFirstOrThrow();
  }

  async update(id: string, repository: Updateable<RepositoryTable>) {
    if (repository.name !== undefined) {
      const current = await this.db.selectFrom('repositories').select('name').where('id', '=', id).executeTakeFirst();
      if (
        current &&
        current.name !== repository.name &&
        (deviceRepositoryName.test(current.name) || deviceRepositoryName.test(repository.name))
      ) {
        throw new BadRequestException('A device repository cannot be reassigned by renaming it.');
      }
    }
    await this.db.updateTable('repositories').where('id', '=', id).set(repository).execute();
    return this.get(id);
  }

  async disableWorm(id: string, audit: Insertable<AuditLogTable>) {
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable('repositories').where('id', '=', id).set({ worm: false }).execute();
      await trx.insertInto('auditLog').values(audit).execute();
    });
  }

  recordFinalMeterReadings(repositoryIds: string[]) {
    return this.db
      .insertInto('repositoryMeterHistory')
      .columns([
        'repositoryId',
        'userId',
        'connectionId',
        'connectionType',
        'sizeBytes',
        'objectCount',
        'storageClusterCode',
        'timestamp',
      ])
      .expression((eb) =>
        eb
          .selectFrom('repositories')
          .innerJoin('connections', 'connections.id', 'repositories.connectionId')
          .select([
            'repositories.id',
            'repositories.userId',
            'repositories.connectionId',
            'connections.type',
            eb.cast<number>(eb.val(0), 'bigint').as('sizeBytes'),
            eb.cast<number>(eb.val(0), 'bigint').as('objectCount'),
            'repositories.storageClusterCode',
            eb.cast<Date>(eb.val(new Date()), 'timestamptz').as('timestamp'),
          ])
          .where('repositories.id', 'in', repositoryIds),
      )
      .execute();
  }

  async delete(id: string, audit: Insertable<AuditLogTable>) {
    await this.db.transaction().execute(async (trx) => {
      await trx.insertInto('auditLog').values(audit).execute();
      await new RepositoryRepository(trx).recordFinalMeterReadings([id]);
      await trx.deleteFrom('repositories').where('id', '=', id).execute();
    });
  }

  getByIds(ids: string[]) {
    return this.db.selectFrom('repositories').selectAll().where('id', 'in', ids).execute();
  }

  async reparent(ids: string[], connectionId: string) {
    await this.db.updateTable('repositories').set({ connectionId }).where('id', 'in', ids).execute();
  }
}
