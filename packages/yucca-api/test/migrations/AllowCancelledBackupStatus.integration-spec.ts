import { Kysely, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { BackupStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { createMigrationSchema } from './migrationSchema.js';

describe('AllowCancelledBackupStatus migration', () => {
  let db: Kysely<DB>;
  let migrator: Migrator;
  let drop: () => Promise<void>;

  const getBackupStatuses = async () => {
    const { rows } = await sql<{
      status: string;
    }>`SELECT unnest(enum_range(NULL::backup_status_enum))::text AS status`.execute(db);
    return rows.map((row) => row.status);
  };

  beforeAll(async () => {
    ({ db, migrator, drop } = await createMigrationSchema());
    const { error } = await migrator.migrateToLatest();
    expect(error).toBeUndefined();
  });

  afterAll(async () => {
    await drop();
  });

  it('rewrites cancelled statuses to failed on down and restores cancelled on up', async () => {
    const user = await new UserRepository(db).create({ name: 'foo', email: 'user@example.com', sub: 'foo' });
    const connection = await new ConnectionRepository(db).getOrCreateDefault(user.id);
    const repository = await new RepositoryRepository(db).create({
      name: 'My Repository',
      worm: false,
      userId: user.id,
      siteCode: 'local',
      storageClusterCode: 'local-dev',
      connectionId: connection.id,
    });

    await db
      .insertInto('repositoryMetrics')
      .values({ id: repository.id, sizeBytes: 0, lastBackupStatus: BackupStatus.Cancelled })
      .execute();
    await db
      .insertInto('repositoryMetricsHistory')
      .values({ repositoryId: repository.id, backupStatus: BackupStatus.Cancelled })
      .execute();

    const down = await migrator.migrateTo('20260916113500-BackupStatus');
    expect(down.error).toBeUndefined();
    expect(down.results).toContainEqual({
      migrationName: '20260917121000-AllowCancelledBackupStatus',
      direction: 'Down',
      status: 'Success',
    });

    const metrics = await db.selectFrom('repositoryMetrics').select('lastBackupStatus').execute();
    const history = await db.selectFrom('repositoryMetricsHistory').select('backupStatus').execute();
    expect(metrics).toEqual([{ lastBackupStatus: 'failed' }]);
    expect(history).toEqual([{ backupStatus: 'failed' }]);
    const statusesAfterDown = await getBackupStatuses();
    expect(statusesAfterDown).toEqual(['incomplete', 'complete', 'warn', 'failed']);

    const up = await migrator.migrateTo('20260917121000-AllowCancelledBackupStatus');
    expect(up.error).toBeUndefined();
    expect(up.results).toContainEqual({
      migrationName: '20260917121000-AllowCancelledBackupStatus',
      direction: 'Up',
      status: 'Success',
    });
    const statusesAfterUp = await getBackupStatuses();
    expect(statusesAfterUp).toEqual(['incomplete', 'complete', 'warn', 'failed', 'cancelled']);
  });
});
