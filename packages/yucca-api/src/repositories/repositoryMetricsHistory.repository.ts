import { Injectable } from '@nestjs/common';
import { Insertable, Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { BackupStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { RepositoryMetricsHistoryTable } from 'src/schema/tables/repositoryMetricsHistory.table.js';
import { toCursorPage } from 'src/utils/pagination.js';
import { inTransaction } from './transaction.js';

@Injectable()
export class RepositoryMetricsHistoryRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  create(entry: Insertable<RepositoryMetricsHistoryTable>) {
    return this.db.insertInto('repositoryMetricsHistory').values(entry).returningAll().executeTakeFirstOrThrow();
  }

  recordOutcome(entry: Insertable<RepositoryMetricsHistoryTable> & { repositoryId: string }) {
    return inTransaction(this.db, async (transaction) => {
      await transaction
        .selectFrom('repositories')
        .select('id')
        .where('id', '=', entry.repositoryId)
        .forNoKeyUpdate()
        .execute();
      const previous = await transaction
        .selectFrom('repositoryMetricsHistory')
        .select('backupStatus')
        .where('repositoryId', '=', entry.repositoryId)
        .where('backupStatus', 'in', [BackupStatus.Complete, BackupStatus.Warn, BackupStatus.Failed])
        .orderBy('createdAt', 'desc')
        .orderBy('id', 'desc')
        .limit(1)
        .executeTakeFirst();
      await transaction.insertInto('repositoryMetricsHistory').values(entry).execute();
      return previous?.backupStatus;
    });
  }

  async list({ repositoryId, cursor, limit }: { repositoryId: string; cursor?: string; limit: number }) {
    const rows = await this.db
      .selectFrom('repositoryMetricsHistory')
      .selectAll('repositoryMetricsHistory')
      .where('repositoryId', '=', repositoryId)
      .orderBy('createdAt', 'desc')
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .$if(cursor !== undefined, (qb) => qb.where('createdAt', '<', new Date(cursor!)))
      .execute();

    return toCursorPage(rows, limit, (row) => row.createdAt.toISOString());
  }
}
