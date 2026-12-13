import { sql } from 'kysely';
import { MigrationHarness, openBefore } from './harness.js';

type Db = {
  futo_backups_config: { key: string; value: unknown };
};

let harness: MigrationHarness<Db>;

beforeEach(async () => {
  harness = await openBefore<Db>('1796400000000-StrandedRepositories');
});

afterEach(() => harness.close());

const insertConfig = (key: string) =>
  sql`INSERT INTO "futo_backups_config" ("key", "value") VALUES (${key}, '{}')`.execute(harness.db);

describe('StrandedRepositories', () => {
  it('accepts the stranded-repositories configuration key', async () => {
    await harness.up();

    await expect(insertConfig('stranded-repositories')).resolves.toBeDefined();
  });

  it('removes the stored warning and keeps other configuration when migrating down', async () => {
    await harness.up();
    await insertConfig('stranded-repositories');
    await insertConfig('installation-id');

    await harness.migrateTo('1796331000000-RepositoryExcludes');

    expect(await harness.db.selectFrom('futo_backups_config').select('key').execute()).toEqual([
      { key: 'installation-id' },
    ]);
    await expect(insertConfig('stranded-repositories')).rejects.toThrow();
  });
});
