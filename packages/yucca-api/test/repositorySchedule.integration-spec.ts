import { MetricService } from '@common/server/otel';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/modules/api.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

type TestUser = Awaited<ReturnType<typeof testUtils.createUser>>;

describe('PUT /repository/:id/schedule (e2e)', () => {
  let app: INestApplication<App>;
  let owner: TestUser;
  let other: TestUser;
  let repository: { id: string };

  const daily = { cron: '0 12 * * *', timezone: 'Europe/Paris' };
  const hourly = { cron: '0 * * * *', timezone: 'UTC' };

  const as = ({ session }: TestUser) => `yucca-access-token=${session.accessToken}`;

  const report = (body: Record<string, unknown>, user = owner) =>
    request(app.getHttpServer()).put(`/api/repository/${repository.id}/schedule`).set('Cookie', as(user)).send(body);

  const fetchRepository = async () => {
    const { body } = await request(app.getHttpServer())
      .get(`/api/repository/${repository.id}`)
      .set('Cookie', as(owner))
      .expect(200);
    return body.repository;
  };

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
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await testUtils.resetDatabase();
    owner = await testUtils.createUser('Owner', 'owner@example.com', 'owner');
    other = await testUtils.createUser('Other', 'other@example.com', 'other');
    repository = await testUtils.createRepositoryForConnection(owner.user.id, owner.connection.id, 'Photos');
  });

  it('has no schedule until the client reports one', async () => {
    await expect(fetchRepository()).resolves.toMatchObject({ schedule: null });
  });

  it('stores the schedule and shows its status on the repository', async () => {
    await report({ schedules: [daily], paused: false, graceSeconds: 3600 }).expect(204);

    await expect(testUtils.getRepositorySchedule(repository.id)).resolves.toMatchObject({
      schedules: [daily],
      paused: false,
      graceSeconds: 3600,
      overdueSince: null,
    });
    await expect(fetchRepository()).resolves.toMatchObject({ schedule: { paused: false, overdueSince: null } });
  });

  it('accepts manual-only backups', async () => {
    await report({ schedules: [], paused: false }).expect(204);

    await expect(testUtils.getRepositorySchedule(repository.id)).resolves.toMatchObject({
      schedules: [],
      graceSeconds: 0,
    });
  });

  it('rejects an invalid cron expression or time zone', async () => {
    await report({ schedules: [{ cron: 'daily', timezone: 'UTC' }], paused: false }).expect(400);
    await report({ schedules: [{ cron: '0 12 * * *', timezone: 'Mars/Olympus' }], paused: false }).expect(400);
  });

  it("refuses another user's repository", async () => {
    await report({ schedules: [daily], paused: false }, other).expect(404);
  });

  it('keeps the same schedule untouched when it is reported again', async () => {
    await report({ schedules: [daily, hourly], paused: false }).expect(204);
    const first = await testUtils.getRepositorySchedule(repository.id);

    await report({ schedules: [hourly, daily, hourly], paused: false }).expect(204);

    await expect(testUtils.getRepositorySchedule(repository.id)).resolves.toEqual(first);
  });

  it('restarts the missed backup check when the schedule changes', async () => {
    const updatedAt = new Date('2026-12-01T00:00:00Z');
    await testUtils.setRepositorySchedule(repository.id, {
      ...daily,
      updatedAt,
      overdueSince: new Date('2026-12-03T11:00:00Z'),
    });

    await report({ schedules: [daily], paused: true }).expect(204);

    const saved = await testUtils.getRepositorySchedule(repository.id);
    expect(saved).toMatchObject({ paused: true, overdueSince: null });
    expect(saved!.updatedAt.getTime()).toBeGreaterThan(updatedAt.getTime());
  });
});
