import { Kysely } from 'kysely';
import { randomUUID } from 'node:crypto';
import { MeterRepository } from 'src/repositories/meter.repository.js';
import { DB } from 'src/schema/index.js';
import { getKyselyConfig } from 'src/utils/database.js';

describe('MeterRepository (integration)', () => {
  let db: Kysely<DB>;
  let userId: string;

  beforeAll(() => {
    db = new Kysely(getKyselyConfig());
  });

  afterAll(async () => {
    await db.deleteFrom('repositoryMeterHistory').where('userId', '=', userId).execute();
    await db.deleteFrom('repositoryMeter').execute();
    await db.deleteFrom('repositories').where('userId', '=', userId).execute();
    await db.deleteFrom('connections').where('userId', '=', userId).execute();
    await db.deleteFrom('users').where('id', '=', userId).execute();
    await db.destroy();
  });

  it('keeps who owned a reading after its repository is deleted', async () => {
    const sub = randomUUID();
    const user = await db
      .insertInto('users')
      .values({ sub, name: 'Meter', email: `${sub}@example.test` })
      .returningAll()
      .executeTakeFirstOrThrow();
    userId = user.id;
    const connection = await db
      .insertInto('connections')
      .values({ userId, type: 'restic', name: 'Laptop' })
      .returningAll()
      .executeTakeFirstOrThrow();
    const repository = await db
      .insertInto('repositories')
      .values({
        userId,
        connectionId: connection.id,
        name: 'Photos',
        worm: false,
        siteCode: 'local',
        storageClusterCode: 'local-dev',
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await new MeterRepository(db).record(repository.id, {
      sizeBytes: 2048,
      objectCount: 2,
      storageClusterCode: 'local-dev',
    });
    await db.deleteFrom('repositories').where('id', '=', repository.id).execute();

    const history = await db.selectFrom('repositoryMeterHistory').selectAll().where('userId', '=', userId).execute();
    expect(history).toEqual([
      expect.objectContaining({
        repositoryId: repository.id,
        connectionId: connection.id,
        connectionType: 'restic',
        sizeBytes: '2048',
        objectCount: '2',
      }),
    ]);
  });
});
