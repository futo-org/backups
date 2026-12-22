import { sql } from 'kysely';
import { MigrationHarness, openBefore } from './harness.js';

type Db = {
  futo_backups_config: { key: string; value: unknown };
};

let harness: MigrationHarness<Db>;

beforeEach(async () => {
  harness = await openBefore<Db>('1797926400000-AutomaticSpeedTest');
});

afterEach(() => harness.close());

const insertConfig = (key: string) =>
  sql`INSERT INTO "futo_backups_config" ("key", "value") VALUES (${key}, '{}')`.execute(harness.db);

describe('AutomaticSpeedTest', () => {
  it('accepts the automatic-speed-test configuration key', async () => {
    await harness.up();

    await expect(insertConfig('automatic-speed-test')).resolves.toBeDefined();
  });

  it('forgets the automatic speed test and keeps other configuration when migrating down', async () => {
    await harness.up();
    await insertConfig('automatic-speed-test');
    await insertConfig('installation-id');

    await harness.migrateTo('1796331000000-RepositoryExcludes');

    expect(await harness.db.selectFrom('futo_backups_config').select('key').execute()).toEqual([
      { key: 'installation-id' },
    ]);
    await expect(insertConfig('automatic-speed-test')).rejects.toThrow();
  });
});
