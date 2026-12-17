import { INestApplication } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Kysely, sql } from 'kysely';
import { FileMigrationProvider, Migrator } from 'kysely/migration';
import { ZodValidationPipe } from 'nestjs-zod';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DiscordInternalController } from 'src/controllers/api/discordInternal.controller.js';
import { apiEnv } from 'src/env.api.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DiscordRepository } from 'src/repositories/discord.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { DiscordService } from 'src/services/api/discord.service.js';
import { getKyselyConfig } from 'src/utils/database.js';
import request from 'supertest';
import { App } from 'supertest/types.js';

describe('Discord tester role (integration)', () => {
  const schema = `discord_testers_${randomUUID().replaceAll('-', '')}`;
  let adminDb: Kysely<DB>;
  let db: Kysely<DB>;
  let app: INestApplication<App>;

  const listPending = async () => {
    const { body } = await request(app.getHttpServer())
      .get('/api/internal/discord/testers/pending')
      .set('X-Internal-Secret', apiEnv.INTERNAL_SECRET)
      .expect(200);
    return body as unknown;
  };

  const markGranted = (discordUserId: string, needsWelcome = true) =>
    request(app.getHttpServer())
      .put(`/api/internal/discord/testers/${discordUserId}/granted`)
      .set('X-Internal-Secret', apiEnv.INTERNAL_SECRET)
      .send({ needsWelcome })
      .expect(204);

  const markWelcomed = (discordUserId: string) =>
    request(app.getHttpServer())
      .put(`/api/internal/discord/testers/${discordUserId}/welcomed`)
      .set('X-Internal-Secret', apiEnv.INTERNAL_SECRET)
      .expect(204);

  const createUser = async (name: string, discordUserId?: string, disabled = false) => {
    const user = await new UserRepository(db).create({ sub: name, name, email: `${name}@example.test` });
    if (disabled) {
      await db.updateTable('users').set({ disabled: true }).where('id', '=', user.id).execute();
    }
    if (discordUserId) {
      await new DiscordRepository(db).linkDirect(user.id, discordUserId, name);
    }
    return user.id;
  };

  const createGroup = (name: string, discordTesterRole: boolean, userIds: string[]) =>
    db.transaction().execute(async (trx) => {
      const group = await trx
        .insertInto('testingGroups')
        .values({ name, stage: 'beta', discordTesterRole })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('testingGroupMembers')
        .values(userIds.map((userId) => ({ testingGroupId: group.id, userId, addedBy: 'admin-sub' })))
        .execute();
    });

  beforeAll(async () => {
    adminDb = new Kysely(getKyselyConfig());
    await sql`CREATE SCHEMA ${sql.id(schema)}`.execute(adminDb);
    db = new Kysely({
      ...getKyselyConfig({ connection: { TimeZone: 'UTC', search_path: schema, application_name: schema } }),
      log: [],
    });
    const migrator = new Migrator({
      db,
      migrationTableSchema: schema,
      migrationTableName: 'kysely_migrations',
      migrationLockTableName: 'kysely_migrations_lock',
      provider: new FileMigrationProvider({
        fs: { readdir },
        path: { join },
        migrationFolder: join(import.meta.dirname, '..', 'src/schema/migrations'),
      }),
    });
    const { error } = await migrator.migrateToLatest();
    if (error) {
      throw error;
    }
    const module = await Test.createTestingModule({
      controllers: [DiscordInternalController],
      providers: [
        { provide: DiscordService, useValue: new DiscordService(new DiscordRepository(db), new CryptoRepository()) },
        { provide: APP_PIPE, useClass: ZodValidationPipe },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('/api');
    await app.init();
  }, 30_000);

  beforeEach(async () => {
    await db.deleteFrom('testingGroups').execute();
    await db.deleteFrom('discordLinks').execute();
    await db.deleteFrom('users').execute();
  });

  afterAll(async () => {
    await app?.close();
    await db?.destroy();
    await sql`DROP SCHEMA ${sql.id(schema)} CASCADE`.execute(adminDb);
    await adminDb.destroy();
  });

  it('lists linked members of tester-role groups once, until the grant is recorded', async () => {
    const tester = await createUser('tester', '111');
    const twice = await createUser('twice', '222');
    await createGroup('Discord testers', true, [tester, twice]);
    await createGroup('Also discord testers', true, [twice]);

    expect(await listPending()).toEqual({
      grants: [{ discordUserId: '111' }, { discordUserId: '222' }],
      welcomes: [],
    });

    await markGranted('111');

    expect(await listPending()).toEqual({ grants: [{ discordUserId: '222' }], welcomes: [{ discordUserId: '111' }] });
  });

  it('keeps a granted tester pending a welcome until the welcome is recorded', async () => {
    const tester = await createUser('tester', '111');
    await createGroup('Discord testers', true, [tester]);

    await markGranted('111');
    await markWelcomed('111');

    expect(await listPending()).toEqual({ grants: [], welcomes: [] });
  });

  it('owes no welcome to a member who already had the role', async () => {
    const tester = await createUser('tester', '111');
    await createGroup('Discord testers', true, [tester]);

    await markGranted('111', false);

    expect(await listPending()).toEqual({ grants: [], welcomes: [] });
  });

  it('rejects a grant without the welcome decision', async () => {
    await request(app.getHttpServer())
      .put('/api/internal/discord/testers/111/granted')
      .set('X-Internal-Secret', apiEnv.INTERNAL_SECRET)
      .send({})
      .expect(400);
  });

  it('skips unlinked users, disabled users and groups without the tester role', async () => {
    const unlinked = await createUser('unlinked');
    const disabled = await createUser('disabled', '111', true);
    const plain = await createUser('plain', '222');
    await createGroup('Discord testers', true, [unlinked, disabled]);
    await createGroup('Quiet testers', false, [plain]);

    expect(await listPending()).toEqual({ grants: [], welcomes: [] });
  });

  it('accepts a grant and a welcome for an unknown Discord user', async () => {
    await markGranted('999');
    await markWelcomed('999');
  });
});
