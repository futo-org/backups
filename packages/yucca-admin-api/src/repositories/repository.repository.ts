import { Injectable } from '@nestjs/common';
import { ExpressionBuilder, Insertable, Kysely, RawBuilder, sql, Updateable } from 'kysely';
import { jsonBuildObject } from 'kysely/helpers/postgres';
import { InjectKysely } from 'nestjs-kysely';
import { BackupStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { RepositoryTable } from 'src/schema/tables/repository.table.js';
import { toCursorPage } from 'src/utils/pagination.js';

const ownerJson = (eb: ExpressionBuilder<DB, 'repositories' | 'users'>) =>
  jsonBuildObject({
    id: eb.ref('users.id'),
    name: eb.ref('users.name'),
    email: eb.ref('users.email'),
    disabled: eb.ref('users.disabled'),
  }).as('user');

type RepositoryMetricsJson = {
  sizeBytes: number;
  lastStarted: Date | null;
  lastBackup: Date | null;
  lastBackupStatus: BackupStatus | null;
  lastBackupDuration: number | null;
};

const metricsJson = (eb: ExpressionBuilder<DB, 'repositories' | 'repositoryMetrics'>) =>
  jsonBuildObject({
    sizeBytes: eb.fn.coalesce('repositoryMetrics.sizeBytes', eb.val(0)),
    lastStarted: eb.ref('repositoryMetrics.lastStarted'),
    lastBackup: eb.ref('repositoryMetrics.lastBackup'),
    lastBackupStatus: eb.ref('repositoryMetrics.lastBackupStatus'),
    lastBackupDuration: eb.ref('repositoryMetrics.lastBackupDuration'),
  })
    .$castTo<RepositoryMetricsJson>()
    .as('metrics');

export type RepositorySortField = 'name' | 'size' | 'lastBackup';

export interface RepositoryListOptions {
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
}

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
      .select(metricsJson)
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

    return toCursorPage(rows, limit);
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

  get(id: string) {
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
      .select(metricsJson)
      .executeTakeFirstOrThrow();
  }

  async create(repository: Insertable<RepositoryTable>) {
    const row = await this.db.insertInto('repositories').values(repository).returning('id').executeTakeFirstOrThrow();
    return this.get(row.id);
  }

  async update(id: string, repository: Updateable<RepositoryTable>) {
    await this.db.updateTable('repositories').where('id', '=', id).set(repository).execute();
    return this.get(id);
  }

  async delete(id: string) {
    await this.db.deleteFrom('repositories').where('id', '=', id).execute();
  }
}
