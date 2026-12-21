import { EmailRepository } from '@common/server/email';
import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { WebhookEventType } from 'src/enum.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { RepositoryScheduleRepository } from 'src/repositories/repositorySchedule.repository.js';
import { WebhookRepository } from 'src/repositories/webhook.repository.js';
import { BackupStatus } from 'src/schema/enum.js';
import { BackupOverdueService } from 'src/services/worker/backupOverdue.service.js';
import { BetaInvitesService } from 'src/services/worker/betaInvites.service.js';
import { InviteMetricsService } from 'src/services/worker/inviteMetrics.service.js';
import { MetricsService } from 'src/services/worker/metrics.service.js';
import { imports, providers } from '../src/modules/worker.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

type TestUser = Awaited<ReturnType<typeof testUtils.createUser>>;

describe('Missed backups (e2e)', () => {
  let app: INestApplication;
  const email = { isEnabled: jest.fn(() => true), send: jest.fn(), sendBatch: jest.fn() };

  let owner: TestUser;
  let photos: { id: string };
  let documents: { id: string };

  const lastSuccess = new Date('2026-12-10T12:30:00Z');
  const deadline = new Date('2026-12-12T12:00:00Z');

  const scheduleDaily = async (repositoryId: string, overrides: { paused?: boolean } = {}) => {
    await testUtils.setRepositorySchedule(repositoryId, {
      cron: '0 12 * * *',
      timezone: 'UTC',
      updatedAt: new Date('2026-12-01T00:00:00Z'),
      ...overrides,
    });
  };

  const succeededAt = (repositoryId: string, metrics: Parameters<typeof testUtils.setRepositoryMetrics>[1] = {}) =>
    testUtils.setRepositoryMetrics(repositoryId, {
      lastStarted: new Date('2026-12-10T12:00:00Z'),
      lastBackup: lastSuccess,
      lastSuccessfulBackup: lastSuccess,
      lastBackupStatus: BackupStatus.Complete,
      ...metrics,
    });

  const markOverdue = (now: Date) => app.get(BackupOverdueService).markOverdue(now);

  const sent = () =>
    email.send.mock.calls.map(([message]) => message as { to: string; subject: string; tag: string; textBody: string });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(MetricsService)
      .useValue({})
      .overrideProvider(BetaInvitesService)
      .useValue({})
      .overrideProvider(InviteMetricsService)
      .useValue({})
      .overrideProvider(EmailRepository)
      .useValue(email)
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    await testUtils.resetDatabase();
    owner = await testUtils.createUser('Owner', 'owner@example.com', 'owner');
    photos = await testUtils.createRepositoryForConnection(owner.user.id, owner.connection.id, 'Photos');
    documents = await testUtils.createRepositoryForConnection(owner.user.id, owner.connection.id, 'Documents');
  });

  it('waits for the grace after the next scheduled run', async () => {
    await scheduleDaily(photos.id);
    await succeededAt(photos.id);

    await markOverdue(new Date(deadline.getTime() - 60_000));

    expect(email.send).not.toHaveBeenCalled();
    await expect(testUtils.getRepositorySchedule(photos.id)).resolves.toMatchObject({ overdueSince: null });
  });

  it('emails one missed backup per connection, once', async () => {
    for (const repository of [photos, documents]) {
      await scheduleDaily(repository.id);
      await succeededAt(repository.id);
    }

    await markOverdue(deadline);
    await markOverdue(new Date(deadline.getTime() + 3_600_000));

    expect(sent()).toEqual([
      expect.objectContaining({ to: 'owner@example.com', tag: 'backup-overdue', subject: 'Missed backups on Immich' }),
    ]);
    expect(sent()[0]!.textBody).toContain("We haven't heard from Immich since 10 Dec 2026, 12:30 UTC.");
    for (const repository of [photos, documents]) {
      await expect(testUtils.getRepositorySchedule(repository.id)).resolves.toMatchObject({ overdueSince: deadline });
    }
  });

  it('queues one backup.overdue webhook per repository and episode, even with email off', async () => {
    const endpoint = await testUtils.createWebhookEndpoint(owner.user.id, [WebhookEventType.BackupOverdue]);
    await testUtils.setBackupNotificationDefaults(owner.user.id, { onOverdue: false, overdueGraceHours: 24 });
    await scheduleDaily(photos.id);
    await succeededAt(photos.id);

    await markOverdue(deadline);
    await markOverdue(new Date(deadline.getTime() + 3_600_000));

    expect(email.send).not.toHaveBeenCalled();
    const deliveries = await testUtils.getWebhookDeliveries(endpoint.id);
    expect(deliveries).toEqual([
      expect.objectContaining({
        eventType: WebhookEventType.BackupOverdue,
        status: 'pending',
        payload: {
          type: WebhookEventType.BackupOverdue,
          timestamp: deadline.toISOString(),
          data: {
            repository: { id: photos.id, name: 'Photos' },
            connection: { id: owner.connection.id, name: 'Immich', type: 'immich' },
            overdueSince: deadline.toISOString(),
            lastSuccessfulBackup: lastSuccess.toISOString(),
            cause: { kind: 'silent', lastSeen: lastSuccess.toISOString() },
          },
        },
      }),
    ]);
  });

  it('keeps a repository unmarked until its overdue webhook can be queued', async () => {
    const endpoint = await testUtils.createWebhookEndpoint(owner.user.id, [WebhookEventType.BackupOverdue]);
    await testUtils.setBackupNotificationDefaults(owner.user.id, { onOverdue: false, overdueGraceHours: 24 });
    await scheduleDaily(photos.id);
    await succeededAt(photos.id);
    const enqueue = jest
      .spyOn(WebhookRepository.prototype, 'enqueue')
      .mockRejectedValueOnce(new Error('database unavailable'));

    await markOverdue(deadline);
    await expect(testUtils.getRepositorySchedule(photos.id)).resolves.toMatchObject({ overdueSince: null });
    expect(await testUtils.getWebhookDeliveries(endpoint.id)).toEqual([]);

    await markOverdue(new Date(deadline.getTime() + 600_000));
    await markOverdue(new Date(deadline.getTime() + 1_200_000));
    enqueue.mockRestore();

    await expect(testUtils.getRepositorySchedule(photos.id)).resolves.toMatchObject({ overdueSince: deadline });
    const deliveries = await testUtils.getWebhookDeliveries(endpoint.id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.payload).toMatchObject({ data: { overdueSince: deadline.toISOString() } });
  });

  it('retries a missed backup email that could not be sent', async () => {
    await scheduleDaily(photos.id);
    await succeededAt(photos.id);
    email.send.mockImplementationOnce(() => Promise.reject(new Error('Resend down')));

    await markOverdue(deadline);
    await expect(testUtils.getRepositorySchedule(photos.id)).resolves.toMatchObject({
      overdueSince: deadline,
      overdueNotifiedAt: null,
    });
    await markOverdue(new Date(deadline.getTime() + 600_000));
    await markOverdue(new Date(deadline.getTime() + 1_200_000));

    expect(sent().map(({ subject }) => subject)).toEqual(['Missed backup: Photos', 'Missed backup: Photos']);
    const keys = email.send.mock.calls.map(([, options]) => (options as { idempotencyKey: string }).idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
    await expect(testUtils.getRepositorySchedule(photos.id)).resolves.toMatchObject({
      overdueNotifiedAt: expect.any(Date),
    });
  });

  it('does not mark a repository that succeeded after it was found overdue', async () => {
    await scheduleDaily(photos.id);
    await succeededAt(photos.id);
    const schedules = app.get(RepositoryScheduleRepository);
    const [candidate] = await schedules.getOverdueCandidates();
    await testUtils.recordSuccessfulBackup(photos.id, new Date(deadline.getTime() + 60_000));

    await expect(schedules.markOverdue(photos.id, deadline, candidate!.lastSuccessfulBackup!)).resolves.toBe(false);
  });

  it('does not mark a repository whose schedule was paused after it was found overdue', async () => {
    await scheduleDaily(photos.id);
    await succeededAt(photos.id);
    const schedules = app.get(RepositoryScheduleRepository);
    const [candidate] = await schedules.getOverdueCandidates();
    await schedules.save(photos.id, { schedules: candidate!.schedules, paused: true, graceSeconds: 0 });

    await expect(schedules.markOverdue(photos.id, deadline, candidate!.lastSuccessfulBackup!)).resolves.toBe(false);
  });

  it('explains repeated failures', async () => {
    await scheduleDaily(photos.id);
    await succeededAt(photos.id, {
      lastBackup: new Date('2026-12-11T12:30:00Z'),
      lastBackupStatus: BackupStatus.Failed,
    });
    await testUtils.addBackupHistory(photos.id, BackupStatus.Failed, new Date('2026-12-11T12:30:00Z'));
    await testUtils.addBackupHistory(photos.id, BackupStatus.Failed, new Date('2026-12-12T00:30:00Z'));

    await markOverdue(deadline);

    expect(sent()).toEqual([expect.objectContaining({ subject: 'Missed backup: Photos' })]);
    expect(sent()[0]!.textBody).toContain('The last 2 backups failed.');
  });

  it('explains skipped runs', async () => {
    await scheduleDaily(photos.id);
    await succeededAt(photos.id);
    await testUtils.addBackupHistory(photos.id, BackupStatus.Skipped, new Date('2026-12-11T12:00:00Z'));

    await markOverdue(deadline);

    expect(sent()[0]!.textBody).toContain('A scheduled backup was skipped');
  });

  it('records the missed backup without emailing when asked not to', async () => {
    await testUtils.setBackupNotificationDefaults(owner.user.id, { onOverdue: false, overdueGraceHours: 24 });
    await scheduleDaily(photos.id);
    await succeededAt(photos.id);

    await markOverdue(deadline);

    expect(email.send).not.toHaveBeenCalled();
    await expect(testUtils.getRepositorySchedule(photos.id)).resolves.toMatchObject({
      overdueSince: deadline,
      overdueNotifiedAt: null,
    });
  });

  it('emails a missed backup once alerts are turned back on', async () => {
    await testUtils.setBackupNotificationDefaults(owner.user.id, { onOverdue: false, overdueGraceHours: 24 });
    await scheduleDaily(photos.id);
    await succeededAt(photos.id);
    await markOverdue(deadline);

    await testUtils.setBackupNotificationDefaults(owner.user.id, { onOverdue: true, overdueGraceHours: 24 });
    await markOverdue(new Date(deadline.getTime() + 600_000));

    expect(sent().map(({ subject }) => subject)).toEqual(['Missed backup: Photos']);
    await expect(testUtils.getRepositorySchedule(photos.id)).resolves.toMatchObject({
      overdueNotifiedAt: expect.any(Date),
    });
  });

  it('leaves a missed backup unannounced for an address that bounced', async () => {
    await app.get(EmailSuppressionRepository).add('owner@example.com', 'bounced', 'test');
    await scheduleDaily(photos.id);
    await succeededAt(photos.id);

    await markOverdue(deadline);

    expect(email.send).not.toHaveBeenCalled();
    await expect(testUtils.getRepositorySchedule(photos.id)).resolves.toMatchObject({ overdueNotifiedAt: null });
  });

  it('applies the grace from the notification settings', async () => {
    await testUtils.setBackupNotificationDefaults(owner.user.id, { onOverdue: true, overdueGraceHours: 72 });
    await scheduleDaily(photos.id);
    await succeededAt(photos.id);

    await markOverdue(deadline);

    expect(email.send).not.toHaveBeenCalled();
  });

  it('ignores paused and unreported schedules', async () => {
    await scheduleDaily(photos.id, { paused: true });
    await succeededAt(photos.id);
    await succeededAt(documents.id);

    await markOverdue(new Date('2027-01-01T00:00:00Z'));

    expect(email.send).not.toHaveBeenCalled();
  });

  it('skips disabled users', async () => {
    await scheduleDaily(photos.id);
    await succeededAt(photos.id);
    await testUtils.disableUser(owner.user.id);

    await markOverdue(deadline);

    expect(email.send).not.toHaveBeenCalled();
  });
});
