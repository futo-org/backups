import type { Generated } from 'kysely';
import { MigrationHarness, openBefore } from './harness.js';

type Db = {
  futo_backups_schedule: { id: Generated<string>; name: string; cron: string; concurrent: Generated<boolean> };
  futo_backups_jobs: {
    id: Generated<string>;
    name: string;
    data: string;
    repositoryId: string;
    status: string;
    logFilePath: string;
    batchId: string | null;
  };
};

let harness: MigrationHarness<Db>;

beforeEach(async () => {
  harness = await openBefore<Db>('1797465600000-ConcurrentSchedules');
});

afterEach(() => harness.close());

it('keeps existing schedules running one after another and existing jobs outside any batch', async () => {
  const schedule = await harness.db
    .insertInto('futo_backups_schedule')
    .values({ name: 'Nightly', cron: '@daily' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const job = await harness.db
    .insertInto('futo_backups_jobs')
    .values({
      name: 'repository-backup',
      data: JSON.stringify({ repositoryId: 'repository' }),
      repositoryId: 'repository',
      status: 'complete',
      logFilePath: 'logs/jobs/existing.jsonl',
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  await harness.up();

  await expect(
    harness.db.selectFrom('futo_backups_schedule').select('concurrent').where('id', '=', schedule.id).execute(),
  ).resolves.toEqual([{ concurrent: false }]);
  await expect(
    harness.db.selectFrom('futo_backups_jobs').select('batchId').where('id', '=', job.id).execute(),
  ).resolves.toEqual([{ batchId: null }]);

  await harness.migrateTo('1796331000000-RepositoryExcludes');

  await expect(harness.db.selectFrom('futo_backups_schedule').select('name').execute()).resolves.toEqual([
    { name: 'Nightly' },
  ]);
});
