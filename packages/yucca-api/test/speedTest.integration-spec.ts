import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Kysely, sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { SpeedTestMeasurementDto } from 'src/dto/api/speedTest.dto.js';
import { SpeedTestDirection, SpeedTestTrigger } from 'src/enum.js';
import { apiEnv } from 'src/env.api.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { SpeedTestRepository } from 'src/repositories/speedTest.repository.js';
import { DB } from 'src/schema/index.js';
import { getKyselyConfig } from 'src/utils/database.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/modules/api.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

type Tester = { userId: string; connectionId: string; cookie: string };

const measurement: SpeedTestMeasurementDto = {
  rttMs: 23.4,
  jitterMs: 1.4,
  loadedRttMs: 85.2,
  maxBitsPerSecond: 10_000_000_000,
  stages: [
    {
      connections: 16,
      openedConnections: 16,
      bitsPerSecond: 938_000_000,
      capped: false,
      samples: [938_000_000, 938_000_000],
    },
  ],
};

const decodeJwt = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());

describe('Speed tests (e2e)', () => {
  const settings = { ...apiEnv };
  let app: INestApplication<App>;
  let db: Kysely<DB>;
  let userCount = 0;

  const newTester = async (): Promise<Tester> => {
    const name = `tester-${++userCount}`;
    const { user, connection } = await testUtils.createUser(name, `${name}@example.com`, name);
    const session = await testUtils.createSession(user.id, connection.id);
    await testUtils.setFeatureOverride(user.id, 'speed-test', true);
    return { userId: user.id, connectionId: connection.id, cookie: `yucca-access-token=${session.accessToken}` };
  };

  const join = ({ cookie }: Tester, trigger = 'manual', connections = 16) =>
    request(app.getHttpServer())
      .post('/api/speed-tests')
      .set('Cookie', cookie)
      .set('x-host-app', 'immich')
      .set('x-host-version', '2.4.0')
      .set('x-sdk-version', '1.40.0')
      .set('x-host-os', 'linux')
      .set('x-forwarded-for', '9.9.9.9, 203.0.113.7')
      .send({ trigger, connections });

  const poll = ({ cookie }: Tester, id: string) =>
    request(app.getHttpServer()).get(`/api/speed-tests/${id}`).set('Cookie', cookie);

  const read = async (tester: Tester, id: string) => {
    const { body } = await poll(tester, id).expect(200);
    return body;
  };

  const joined = async (tester: Tester, trigger = 'manual') => {
    const { body } = await join(tester, trigger).expect(201);
    return body;
  };

  const refused = async (tester: Tester, trigger = 'manual') => {
    const { body } = await join(tester, trigger).expect(429);
    return body;
  };

  const cancel = ({ cookie }: Tester, id: string) =>
    request(app.getHttpServer()).delete(`/api/speed-tests/${id}`).set('Cookie', cookie);

  const results = async ({ cookie }: Tester) => {
    const { body } = await request(app.getHttpServer()).get('/api/speed-tests').set('Cookie', cookie).expect(200);
    return body.results;
  };

  const start = (id: string, direction: string) =>
    request(app.getHttpServer())
      .post(`/api/internal/speed-tests/${id}/start`)
      .set('X-Internal-Secret', apiEnv.INTERNAL_SECRET)
      .send({ direction });

  const finish = (id: string, direction: string, completed = true) =>
    request(app.getHttpServer())
      .post(`/api/internal/speed-tests/${id}/finish`)
      .set('X-Internal-Secret', apiEnv.INTERNAL_SECRET)
      .send({ direction, completed, ...(completed && { result: measurement }) });

  const moveBack = (id: string, seconds: number) =>
    db
      .updateTable('speedTests')
      .set((eb) => {
        const earlier = (column: 'createdAt' | 'queuedAt' | 'lastSeenAt' | 'startedAt' | 'expiresAt' | 'measuredAt') =>
          sql<Date>`${eb.ref(column)} - make_interval(secs => ${seconds})`;
        return {
          createdAt: earlier('createdAt'),
          queuedAt: earlier('queuedAt'),
          lastSeenAt: earlier('lastSeenAt'),
          startedAt: earlier('startedAt'),
          expiresAt: earlier('expiresAt'),
          measuredAt: earlier('measuredAt'),
        };
      })
      .where('id', '=', id)
      .execute();

  const runWholeTest = async (tester: Tester, trigger = 'manual') => {
    const { body } = await join(tester, trigger).expect(201);
    await start(body.id, 'upload').expect(200);
    await finish(body.id, 'upload').expect(204);
    await poll(tester, body.id).expect(200);
    await start(body.id, 'download').expect(200);
    await finish(body.id, 'download').expect(204);
    return body.id as string;
  };

  const insertResults = (tester: Tester, connectionId: string, count: number, daysAgo: number) =>
    db
      .insertInto('speedTestResults')
      .values(
        Array.from({ length: count }, (_, index) => ({
          id: randomUUID(),
          userId: tester.userId,
          connectionId,
          siteCode: 'local',
          trigger: SpeedTestTrigger.Manual,
          connections: 16,
          upload: measurement,
          download: measurement,
          createdAt: new Date(Date.now() - daysAgo * 86_400_000 - index * 1000),
        })),
      )
      .execute();

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('/api');
    await app.init();
    db = new Kysely(getKyselyConfig());
  });

  afterAll(async () => {
    Object.assign(apiEnv, settings);
    await db.destroy();
    await app.close();
    await app.get(DatabaseRepository).shutdown();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  beforeEach(async () => {
    Object.assign(apiEnv, settings, {
      SPEED_TEST_URL: 'https://speed.example/',
      SPEED_TEST_MAX_CONCURRENT: 1,
      SPEED_TEST_MAX_BITS_PER_SECOND: 10_000_000_000,
    });
    await testUtils.resetDatabase();
  });

  describe('a whole test', () => {
    it('is ready at once on an idle site, with a token for the upload only', async () => {
      const tester = await newTester();

      const { body } = await join(tester).expect(201);

      expect(body).toMatchObject({ direction: 'upload', state: 'ready', position: null, result: null });
      expect(body.run).toMatchObject({ url: 'https://speed.example', maxBitsPerSecond: 10_000_000_000 });
      expect(body.run.stages.map(({ connections }: { connections: number }) => connections)).toEqual([4, 8, 16, 32]);
      expect(decodeJwt(body.run.token)).toMatchObject({
        aud: 'speed-test',
        sub: tester.userId,
        sid: body.id,
        dir: 'upload',
        stages: body.run.stages,
      });
    });

    it('goes from the upload to the download and saves both with the client that ran them', async () => {
      const tester = await newTester();
      const { body } = await join(tester, 'manual', 24).expect(201);

      const { body: lease } = await start(body.id, 'upload').expect(200);
      expect(lease.leaseMs).toBe(34_000);
      expect(await read(tester, body.id)).toMatchObject({ state: 'running' });
      await finish(body.id, 'upload').expect(204);

      const { body: download } = await poll(tester, body.id).expect(200);
      expect(download).toMatchObject({ direction: 'download', state: 'ready' });
      expect(decodeJwt(download.run.token)).toMatchObject({ dir: 'download' });
      expect(await results(tester)).toMatchObject([{ id: body.id, download: null }]);

      await start(body.id, 'download').expect(200);
      await finish(body.id, 'download').expect(204);

      const { body: finished } = await poll(tester, body.id).expect(200);
      expect(finished).toMatchObject({ state: 'finished', run: null });
      expect(finished.result).toMatchObject({
        id: body.id,
        trigger: 'manual',
        siteCode: 'local',
        connectionId: tester.connectionId,
        connections: 24,
        hostApp: 'immich',
        hostVersion: '2.4.0',
        sdkVersion: '1.40.0',
        os: 'linux',
        upload: measurement,
        download: measurement,
      });
      expect(await results(tester)).toEqual([finished.result]);
    });

    it('saves the address the gateway saw, without returning it', async () => {
      const tester = await newTester();
      const { id } = await joined(tester);
      await start(id, 'upload').expect(200);
      await finish(id, 'upload').expect(204);

      expect(await new SpeedTestRepository(db).getResult(id)).toMatchObject({ ipAddress: '203.0.113.7' });
      const { body: polled } = await poll(tester, id).expect(200);
      expect(JSON.stringify([polled, await results(tester)])).not.toMatch(/203\.0\.113\.7|ipAddress/);
    });

    it('returns the result to a poll that overlaps the end of the download', async () => {
      const tester = await newTester();
      const { id } = await joined(tester);
      await start(id, 'upload').expect(200);
      await finish(id, 'upload').expect(204);
      await read(tester, id);
      await start(id, 'download').expect(200);
      const running = await new SpeedTestRepository(db).getById(id);
      await finish(id, 'download').expect(204);
      jest.spyOn(SpeedTestRepository.prototype, 'getById').mockResolvedValueOnce(running);

      expect(await read(tester, id)).toMatchObject({ state: 'finished', result: { id, download: measurement } });
    });

    it('keeps the upload when the download is abandoned', async () => {
      const tester = await newTester();
      const { body } = await join(tester).expect(201);
      await start(body.id, 'upload').expect(200);
      await finish(body.id, 'upload').expect(204);
      await poll(tester, body.id).expect(200);
      await start(body.id, 'download').expect(200);

      await finish(body.id, 'download', false).expect(204);

      expect(await read(tester, body.id)).toMatchObject({ state: 'expired' });
      expect(await results(tester)).toMatchObject([{ id: body.id, upload: measurement, download: null }]);
    });

    it('gives a repeated start what is left of the same lease', async () => {
      const tester = await newTester();
      const { id } = await joined(tester);
      const { body: first } = await start(id, 'upload').expect(200);
      await moveBack(id, 10);

      const { body: repeated } = await start(id, 'upload').expect(200);

      expect(repeated.leaseMs).toBeGreaterThan(first.leaseMs - 15_000);
      expect(repeated.leaseMs).toBeLessThanOrEqual(first.leaseMs - 10_000);
      await start(id, 'download').expect(409);
      await moveBack(id, 30);
      await start(id, 'upload').expect(409);
    });

    it('applies a repeated finish once', async () => {
      const tester = await newTester();
      const { body } = await join(tester).expect(201);
      await start(body.id, 'upload').expect(200);

      await finish(body.id, 'upload').expect(204);
      await finish(body.id, 'upload').expect(204);
      await finish(body.id, 'upload', false).expect(204);

      expect(await read(tester, body.id)).toMatchObject({ direction: 'download', state: 'ready' });
      expect(await results(tester)).toHaveLength(1);
    });
  });

  describe('the queues', () => {
    it('never lets two tests hold a slot, and serves everyone in the order they joined', async () => {
      const testers: Tester[] = [];
      while (testers.length < 12) {
        testers.push(await newTester());
      }
      const tests = await Promise.all(
        testers.map(async (tester) => {
          const { id } = await joined(tester);
          return { tester, id: id as string };
        }),
      );
      const order = await db.selectFrom('speedTests').select('id').orderBy('queuedAt').orderBy('id').execute();

      const served: string[] = [];
      while (served.length < tests.length) {
        const waiting = tests.filter(({ id }) => !served.includes(id));
        const polls = await Promise.all(waiting.map(({ tester, id }) => poll(tester, id)));
        const ready = polls.map(({ body }) => body).filter(({ state }) => state === 'ready');
        expect(ready).toHaveLength(1);

        const starts = await Promise.all(waiting.map(({ id }) => start(id, 'upload')));
        expect(starts.filter(({ status }) => status === 200)).toHaveLength(1);
        expect(starts.filter(({ status }) => status === 409)).toHaveLength(waiting.length - 1);

        served.push(ready[0].id);
        await finish(ready[0].id, 'upload').expect(204);
      }

      expect(served).toEqual(order.map(({ id }) => id));
    });

    it('runs one upload and one download at the same time', async () => {
      const [first, second, third] = [await newTester(), await newTester(), await newTester()];
      const { body: a } = await join(first).expect(201);
      const { body: b } = await join(second).expect(201);
      const { body: c } = await join(third).expect(201);
      expect(b).toMatchObject({ state: 'queued', position: 1 });
      expect(c).toMatchObject({ state: 'queued', position: 2 });

      await start(a.id, 'upload').expect(200);
      await finish(a.id, 'upload').expect(204);

      expect(await read(first, a.id)).toMatchObject({ direction: 'download', state: 'ready' });
      expect(await read(second, b.id)).toMatchObject({ direction: 'upload', state: 'ready' });
      await start(a.id, 'download').expect(200);
      await start(b.id, 'upload').expect(200);
      expect(await read(third, c.id)).toMatchObject({ direction: 'upload', state: 'queued', position: 1 });

      await finish(b.id, 'upload').expect(204);
      expect(await read(second, b.id)).toMatchObject({ direction: 'download', state: 'queued', position: 1 });
    });

    it('estimates the wait from the running test and everyone ahead', async () => {
      const [first, second, third] = [await newTester(), await newTester(), await newTester()];
      const { body: a } = await join(first).expect(201);
      await start(a.id, 'upload').expect(200);
      await moveBack(a.id, 13);

      const { body: b } = await join(second).expect(201);
      const { body: c } = await join(third).expect(201);

      expect(b.estimatedWaitSeconds).toBe(10);
      expect(c.estimatedWaitSeconds).toBe(33);
    });

    it('puts automatic tests behind every manual one', async () => {
      const [running, automatic, manual] = [await newTester(), await newTester(), await newTester()];
      await join(running).expect(201);

      const { body: waiting } = await join(automatic, 'automatic').expect(201);
      expect(waiting.position).toBe(1);
      await join(manual).expect(201);

      expect(await read(automatic, waiting.id)).toMatchObject({ position: 2 });
    });

    it('drops someone who stopped asking and moves the rest up', async () => {
      const [running, silent, patient] = [await newTester(), await newTester(), await newTester()];
      await join(running).expect(201);
      const { body: lost } = await join(silent).expect(201);
      const { body: waiting } = await join(patient).expect(201);
      await moveBack(lost.id, 11);

      expect(await read(patient, waiting.id)).toMatchObject({ position: 1 });
      expect(await read(silent, lost.id)).toMatchObject({ state: 'expired', position: null });
    });

    it.each([
      ['never starts', false, 11],
      ['outlives its lease', true, 35],
    ])('frees the slot of a test that %s', async (_, started, seconds) => {
      const [stuck, next] = [await newTester(), await newTester()];
      const { body: a } = await join(stuck).expect(201);
      if (started) {
        await start(a.id, 'upload').expect(200);
      }
      const { body: b } = await join(next).expect(201);
      expect(b.state).toBe('queued');

      await moveBack(a.id, seconds);

      expect(await read(next, b.id)).toMatchObject({ state: 'ready' });
      await start(a.id, 'upload').expect(409);
      await finish(a.id, 'upload').expect(204);
      expect(await results(stuck)).toEqual([]);
    });

    it('frees a cancelled place, but keeps the slot of a running test until its traffic stopped', async () => {
      const [first, second] = [await newTester(), await newTester()];
      const { body: a } = await join(first).expect(201);
      const { body: b } = await join(second).expect(201);

      await cancel(first, a.id).expect(204);
      expect(await read(first, a.id)).toMatchObject({ state: 'cancelled' });
      await start(a.id, 'upload').expect(409);
      expect(await read(second, b.id)).toMatchObject({ state: 'ready' });

      await start(b.id, 'upload').expect(200);
      await cancel(second, b.id).expect(204);
      expect(await read(second, b.id)).toMatchObject({ state: 'running' });
      expect(await joined(first)).toMatchObject({ state: 'queued' });
    });

    it('counts only the people still waiting, and forgets old tests but not their results', async () => {
      const [running, silent, patient] = [await newTester(), await newTester(), await newTester()];
      const repository = new SpeedTestRepository(db);
      const id = await runWholeTest(running);
      await moveBack(id, 3 * 86_400);
      await joined(running);
      const { id: lost } = await joined(silent);
      await joined(patient);
      await moveBack(lost, 11);

      expect(await repository.getQueueLengths(new Date())).toEqual([
        { siteCode: 'local', direction: 'upload', count: 1 },
      ]);

      await repository.deleteFinished(new Date(Date.now() - 2 * 86_400_000), new Date());
      await poll(running, id).expect(404);
      expect(await results(running)).toHaveLength(1);
    });

    it('never deletes a test that is still waiting or running, however long ago it joined', async () => {
      const [running, waiting, silent] = [await newTester(), await newTester(), await newTester()];
      const { id: runningId } = await joined(running);
      await start(runningId, 'upload').expect(200);
      const { id: waitingId } = await joined(waiting);
      const { id: silentId } = await joined(silent);
      await moveBack(silentId, 11);
      await db
        .updateTable('speedTests')
        .set({ createdAt: new Date(Date.now() - 3 * 86_400_000) })
        .execute();

      await new SpeedTestRepository(db).deleteFinished(new Date(Date.now() - 2 * 86_400_000), new Date());

      const left = await db.selectFrom('speedTests').select('id').orderBy('queuedAt').execute();
      expect(left.map(({ id }) => id)).toEqual([runningId, waitingId]);
    });

    it('lets more tests run at once when the limit is raised', async () => {
      apiEnv.SPEED_TEST_MAX_CONCURRENT = 2;
      const testers = [await newTester(), await newTester(), await newTester()];

      const states = [];
      for (const tester of testers) {
        const { state } = await joined(tester);
        states.push(state);
      }

      expect(states).toEqual(['ready', 'ready', 'queued']);
    });
  });

  describe('refusals', () => {
    it('allows one unfinished test per user, even when two requests race', async () => {
      const tester = await newTester();

      const responses = await Promise.all([join(tester), join(tester), join(tester)]);

      expect(responses.map(({ status }) => status).toSorted()).toEqual([201, 429, 429]);
      expect(responses.find(({ status }) => status === 429)!.body).toMatchObject({
        statusCode: 429,
        reason: 'already_queued',
      });
    });

    it('asks for a pause between manual tests', async () => {
      const tester = await newTester();
      const id = await runWholeTest(tester);

      const { body } = await join(tester).expect(429);
      expect(body.reason).toBe('cooldown');
      expect(body.retryAfterSeconds).toBeGreaterThan(50);

      await moveBack(id, 61);
      await join(tester).expect(201);
    });

    it('asks for the same pause when the download was cancelled', async () => {
      const tester = await newTester();
      const { id } = await joined(tester);
      await start(id, 'upload').expect(200);
      await finish(id, 'upload').expect(204);
      await cancel(tester, id).expect(204);

      expect(await refused(tester)).toMatchObject({ reason: 'cooldown' });
    });

    it('waits for a download that is being polled before deciding if the user already has a test', async () => {
      const tester = await newTester();
      const release = Promise.withResolvers<void>();
      const locked = Promise.withResolvers<void>();
      const holder = new SpeedTestRepository(db).withQueueLock('local', [SpeedTestDirection.Download], () => {
        locked.resolve();
        return release.promise;
      });
      await locked.promise;

      let settled = false;
      const joining = joined(tester).finally(() => (settled = true));
      try {
        await sleep(200);
        expect(settled).toBe(false);
      } finally {
        release.resolve();
        await Promise.allSettled([holder, joining]);
      }

      expect(await joining).toMatchObject({ state: 'ready' });
    });

    it('lets a manual test follow an automatic one straight away', async () => {
      const tester = await newTester();
      await runWholeTest(tester, 'automatic');

      await join(tester).expect(201);
    });

    it('stops after 20 tests in a day', async () => {
      const tester = await newTester();
      const id = await runWholeTest(tester);
      await moveBack(id, 3600);
      const test = await db.selectFrom('speedTests').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
      await db
        .insertInto('speedTests')
        .values(Array.from({ length: 19 }, () => ({ ...test, id: randomUUID() })))
        .execute();

      expect(await refused(tester)).toMatchObject({ reason: 'cooldown', retryAfterSeconds: null });
    });

    it('runs the automatic test once per installation', async () => {
      const tester = await newTester();
      const { body } = await join(tester, 'automatic').expect(201);
      expect(body.run.maxBitsPerSecond).toBe(1_000_000_000);
      expect(body.run.stages).toEqual([{ connections: 16, durationMs: 6000, warmupMs: 2000 }]);
      await cancel(tester, body.id).expect(204);

      await runWholeTest(tester, 'automatic');
      expect(await refused(tester, 'automatic')).toMatchObject({ reason: 'not_needed' });

      const other = await testUtils.createConnection(tester.userId, 'immich', 'Second server');
      const session = await testUtils.createSession(tester.userId, other.id);
      await join({ ...tester, cookie: `yucca-access-token=${session.accessToken}` }, 'automatic').expect(201);
    });

    it('turns people away when the queue is full', async () => {
      const [running, waiting, late] = [await newTester(), await newTester(), await newTester()];
      await join(running).expect(201);
      const { body } = await join(waiting).expect(201);
      const test = await db.selectFrom('speedTests').selectAll().where('id', '=', body.id).executeTakeFirstOrThrow();
      await db
        .insertInto('speedTests')
        .values(Array.from({ length: 49 }, () => ({ ...test, id: randomUUID() })))
        .execute();

      expect(await refused(late)).toMatchObject({ reason: 'queue_full' });
    });

    it.each([
      ['switched off', { SPEED_TEST_MAX_CONCURRENT: 0 }],
      ['not configured', { SPEED_TEST_URL: '' }],
    ])('answers 503 to new and waiting tests when speed tests are %s', async (_, change) => {
      const [running, waiting, late] = [await newTester(), await newTester(), await newTester()];
      await join(running).expect(201);
      const { body } = await join(waiting).expect(201);

      Object.assign(apiEnv, change);

      await join(late).expect(503);
      await poll(waiting, body.id).expect(503);
    });

    it('hides tests from other users and from accounts without the flag', async () => {
      const [owner, stranger] = [await newTester(), await newTester()];
      const { body } = await join(owner).expect(201);
      await start(body.id, 'upload').expect(200);
      await finish(body.id, 'upload').expect(204);
      expect(await results(owner)).toMatchObject([{ id: body.id }]);

      await poll(stranger, body.id).expect(404);
      await cancel(stranger, body.id).expect(404);
      expect(await results(stranger)).toEqual([]);

      await testUtils.setFeatureOverride(owner.userId, 'speed-test', false);
      await poll(owner, body.id).expect(403);
    });

    it('keeps the internal endpoints behind the secret', async () => {
      const { body } = await join(await newTester()).expect(201);

      await request(app.getHttpServer())
        .post(`/api/internal/speed-tests/${body.id}/start`)
        .send({ direction: 'upload' })
        .expect(401);
      await start(randomUUID(), 'upload').expect(404);
      await finish(randomUUID(), 'upload').expect(404);
      await start(body.id, 'download').expect(409);
    });
  });

  describe('saved results', () => {
    it('keeps the newest 20, and always the latest of each installation', async () => {
      const tester = await newTester();
      const other = await testUtils.createConnection(tester.userId, 'immich', 'Quiet server');
      await insertResults(tester, other.id, 2, 300);
      await insertResults(tester, tester.connectionId, 20, 10);

      const id = await runWholeTest(tester);

      const saved = await results(tester);
      expect(saved).toHaveLength(21);
      expect(saved[0].id).toBe(id);
      const quiet = saved.filter(({ connectionId }: { connectionId: string }) => connectionId === other.id);
      expect(quiet).toHaveLength(1);
    });

    it('give support the latest result of each installation', async () => {
      const [first, second] = [await newTester(), await newTester()];
      await insertResults(first, first.connectionId, 3, 5);
      const id = await runWholeTest(first);
      await insertResults(second, second.connectionId, 1, 2);

      const latest = await new SpeedTestRepository(db).getLatestResults();

      expect(latest).toHaveLength(2);
      expect(latest.find(({ userId }) => userId === first.userId)!.id).toBe(id);
    });

    it('disappear with the account', async () => {
      const tester = await newTester();
      await runWholeTest(tester);

      await db.deleteFrom('sessions').execute();
      await db.deleteFrom('connections').execute();
      await db.deleteFrom('users').where('id', '=', tester.userId).execute();

      expect(await db.selectFrom('speedTestResults').selectAll().execute()).toEqual([]);
      expect(await db.selectFrom('speedTests').selectAll().execute()).toEqual([]);
    });
  });
});
