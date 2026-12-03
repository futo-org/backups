import type { Generated } from 'kysely';
import { MigrationHarness, openBefore } from './harness.js';

type Db = {
  futo_backups_backends: { id: Generated<string>; configuration: string };
  futo_backups_repositories: {
    id: Generated<string>;
    backendId: string;
    remoteId: string;
    excludePaths: Generated<string[]>;
    excludePatterns: Generated<string[]>;
  };
};

let harness: MigrationHarness<Db>;

beforeEach(async () => {
  harness = await openBefore<Db>('1796331000000-RepositoryExcludes');
});

afterEach(() => harness.close());

it('excludes nothing from existing repositories and stores exclusions afterwards', async () => {
  const backend = await harness.db
    .insertInto('futo_backups_backends')
    .values({ configuration: JSON.stringify({ type: 'local', path: '/backups' }) })
    .returning('id')
    .executeTakeFirstOrThrow();
  const repository = await harness.db
    .insertInto('futo_backups_repositories')
    .values({ backendId: backend.id, remoteId: 'existing-repository' })
    .returning('id')
    .executeTakeFirstOrThrow();

  await harness.up();

  const select = () =>
    harness.db
      .selectFrom('futo_backups_repositories')
      .select(['excludePaths', 'excludePatterns'])
      .where('id', '=', repository.id)
      .executeTakeFirstOrThrow();
  await expect(select()).resolves.toEqual({ excludePaths: [], excludePatterns: [] });

  await harness.db
    .updateTable('futo_backups_repositories')
    .set({ excludePaths: ['/target/tmp'], excludePatterns: ['node_modules'] })
    .where('id', '=', repository.id)
    .execute();
  await expect(select()).resolves.toEqual({ excludePaths: ['/target/tmp'], excludePatterns: ['node_modules'] });

  await harness.migrateTo('1796330988000-RepositoryRestoreOnly');

  await expect(
    harness.db.selectFrom('futo_backups_repositories').select(['id', 'remoteId']).execute(),
  ).resolves.toEqual([{ id: repository.id, remoteId: 'existing-repository' }]);
});
