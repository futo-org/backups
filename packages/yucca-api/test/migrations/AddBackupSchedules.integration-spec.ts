import { Kysely, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { UserRepository } from 'src/repositories/user.repository.js';
import { BackupStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { createMigrationSchema } from './migrationSchema.js';

describe('AddBackupSchedules migration', () => {
  let db: Kysely<DB>;
  let migrator: Migrator;
  let drop: () => Promise<void>;

  const lastComplete = new Date('2026-12-04T12:00:00.000Z');
  const lastWarning = new Date('2026-12-05T12:00:00.000Z');

  const createRepository = async (userId: string, connectionId: string, name: string) => {
    const { id } = await db
      .insertInto('repositories')
      .values({ userId, connectionId, worm: false, name, siteCode: 'local', storageClusterCode: 'local-dev' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.insertInto('repositoryMetrics').values({ id, sizeBytes: 0 }).execute();
    return id;
  };

  const recordOutcome = (repositoryId: string, backupStatus: BackupStatus, backup: Date) =>
    db.insertInto('repositoryMetricsHistory').values({ repositoryId, backupStatus, backup }).execute();

  beforeAll(async () => {
    ({ db, migrator, drop } = await createMigrationSchema());
    const before = await migrator.migrateTo('20261216120000-AddTestingGroupDiscordTesterRole');
    expect(before.error).toBeUndefined();
  });

  afterAll(async () => {
    await drop();
  });

  it('backfills the last successful backup from the history', async () => {
    const user = await new UserRepository(db).create({ name: 'owner', email: 'owner@example.com', sub: 'owner' });
    const connections = await sql<{ id: string }>`INSERT INTO "connections" ("userId", "type", "name")
      VALUES (${user.id}, 'restic', 'laptop') RETURNING "id"`.execute(db);
    const connectionId = connections.rows[0]!.id;
    const backedUp = await createRepository(user.id, connectionId, 'backed up');
    const neverSucceeded = await createRepository(user.id, connectionId, 'never succeeded');
    await recordOutcome(backedUp, BackupStatus.Complete, lastComplete);
    await recordOutcome(backedUp, BackupStatus.Warn, lastWarning);
    await recordOutcome(backedUp, BackupStatus.Failed, new Date('2026-12-06T12:00:00.000Z'));
    await recordOutcome(neverSucceeded, BackupStatus.Warn, lastWarning);
    await recordOutcome(neverSucceeded, BackupStatus.Failed, new Date('2026-12-06T12:00:00.000Z'));

    const scheduled = await migrator.migrateTo('20261216130000-AddBackupSchedules');
    expect(scheduled.error).toBeUndefined();
    const previous = await db
      .selectFrom('repositoryMetrics')
      .select('lastSuccessfulBackup')
      .where('id', '=', backedUp)
      .executeTakeFirstOrThrow();
    expect(previous.lastSuccessfulBackup).toEqual(lastWarning);

    const { error } = await migrator.migrateToLatest();
    expect(error).toBeUndefined();

    const metrics = await db
      .selectFrom('repositoryMetrics')
      .select(['id', 'lastSuccessfulBackup'])
      .where('id', 'in', [backedUp, neverSucceeded])
      .execute();
    expect(metrics).toEqual(
      expect.arrayContaining([
        { id: backedUp, lastSuccessfulBackup: lastComplete },
        { id: neverSucceeded, lastSuccessfulBackup: null },
      ]),
    );
  });
});
