import { Kysely, sql } from 'kysely';
import { FileMigrationProvider, Migrator } from 'kysely/migration';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { getKyselyConfig } from 'src/utils/database.js';
import { remapSubs, reverseSubMappings } from 'src/utils/subRemap.js';

describe('remapSubs', () => {
  const schema = `sub_remap_test_${new CryptoRepository().randomHex(8)}`;
  const mappings = [
    { from: '312345678901234567', to: 'user_a' },
    { from: '312345678901234568', to: 'user_b' },
  ];
  let adminDb: Kysely<DB>;
  let db: Kysely<DB>;
  let users: UserRepository;

  const getSubs = async () => {
    const rows = await db.selectFrom('users').select('sub').orderBy('email').execute();
    return rows.map(({ sub }) => sub);
  };

  beforeAll(async () => {
    adminDb = new Kysely(getKyselyConfig());
    await sql`CREATE SCHEMA ${sql.id(schema)}`.execute(adminDb);

    db = new Kysely(getKyselyConfig({ connection: { TimeZone: 'UTC', search_path: schema } }));
    const migrator = new Migrator({
      db,
      migrationTableSchema: schema,
      migrationLockTableName: 'kysely_migrations_lock',
      migrationTableName: 'kysely_migrations',
      provider: new FileMigrationProvider({
        fs: { readdir },
        path: { join },
        migrationFolder: join(import.meta.dirname, '..', 'src/schema/migrations'),
      }),
    });

    const { error } = await migrator.migrateToLatest();
    expect(error).toBeUndefined();

    users = new UserRepository(db);
  });

  beforeEach(async () => {
    await db.deleteFrom('sessions').execute();
    await db.deleteFrom('users').execute();
    await users.create({ name: 'a', email: 'a@example.com', sub: mappings[0].from });
    await users.create({ name: 'b', email: 'b@example.com', sub: mappings[1].from });
  });

  afterAll(async () => {
    await db.destroy();
    await sql`DROP SCHEMA ${sql.id(schema)} CASCADE`.execute(adminDb);
    await adminDb.destroy();
  });

  it('rewrites subs and keeps sessions attached to the same users', async () => {
    const user = await db
      .selectFrom('users')
      .select('id')
      .where('sub', '=', mappings[0].from)
      .executeTakeFirstOrThrow();
    const accessToken = new CryptoRepository().randomHex(32);
    await new SessionRepository(db).create({ userId: user.id, accessToken });

    await users.withTransaction((transaction) =>
      remapSubs(transaction, mappings, { apply: true, allowUnmapped: false }),
    );

    expect(await getSubs()).toEqual(['user_a', 'user_b']);
    expect(await users.getByAccessToken(accessToken)).toMatchObject({ id: user.id, sub: 'user_a' });
  });

  it('restores the original subs with the reversed mapping', async () => {
    await users.withTransaction((transaction) =>
      remapSubs(transaction, mappings, { apply: true, allowUnmapped: false }),
    );
    await users.withTransaction((transaction) =>
      remapSubs(transaction, reverseSubMappings(mappings), { apply: true, allowUnmapped: false }),
    );

    expect(await getSubs()).toEqual(mappings.map(({ from }) => from));
  });

  it('changes nothing when it refuses to apply', async () => {
    await users.create({ name: 'z', email: 'z@example.com', sub: 'unmapped' });

    await expect(
      users.withTransaction((transaction) => remapSubs(transaction, mappings, { apply: true, allowUnmapped: false })),
    ).rejects.toThrow('1 users have no mapping');

    expect(await getSubs()).toEqual([mappings[0].from, mappings[1].from, 'unmapped']);
  });
});
