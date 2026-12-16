import { EmailRepository } from '@common/server/email';
import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { BackupNotificationService } from 'src/services/api/backupNotification.service.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/modules/api.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

type TestUser = Awaited<ReturnType<typeof testUtils.createUser>>;

describe('BackupNotificationController (e2e)', () => {
  let app: INestApplication<App>;
  const email = { isEnabled: jest.fn(() => true), send: jest.fn(), sendBatch: jest.fn() };
  let notifyBackupEnd: jest.SpiedFunction<BackupNotificationService['notifyBackupEnd']>;

  let owner: TestUser;
  let other: TestUser;
  let repository: { id: string };

  const as = ({ session }: TestUser) => `yucca-access-token=${session.accessToken}`;

  const settings = async (user: TestUser) => {
    const { body } = await request(app.getHttpServer())
      .get('/api/notifications/backups')
      .set('Cookie', as(user))
      .expect(200);
    return body;
  };

  const preferences = (overrides: Record<string, unknown> = {}) => ({
    onSuccess: false,
    onWarning: false,
    onFailure: true,
    frequency: 'change',
    onOverdue: true,
    overdueGraceHours: 24,
    ...overrides,
  });

  const reportBackupEnd = (status: string) =>
    request(app.getHttpServer())
      .post(`/api/metrics/submit/${repository.id}/backup/end`)
      .set('Cookie', as(owner))
      .send({ status, durationMs: 90_000 })
      .expect(204);

  const finishBackup = async (status: string) => {
    await reportBackupEnd(status);
    await notifyBackupEnd.mock.results.at(-1)?.value;
  };

  const sentSubjects = () => email.send.mock.calls.map(([message]) => (message as { subject: string }).subject);

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(EmailRepository)
      .useValue(email)
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('/api');
    await app.init();
    notifyBackupEnd = jest.spyOn(app.get(BackupNotificationService), 'notifyBackupEnd');
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    await testUtils.resetDatabase();
    owner = await testUtils.createUser('Owner', 'owner@example.com', 'owner');
    other = await testUtils.createUser('Other', 'other@example.com', 'other');
    repository = await testUtils.createRepositoryForConnection(owner.user.id, owner.connection.id, 'Photos');
  });

  describe('GET /notifications/backups', () => {
    it('defaults to failures only, on status change', async () => {
      await expect(settings(owner)).resolves.toEqual({
        email: 'owner@example.com',
        emailEnabled: true,
        defaults: preferences(),
        connections: [
          {
            connectionId: owner.connection.id,
            connectionName: 'Immich',
            connectionType: 'immich',
            override: null,
            reportsSchedule: false,
          },
        ],
      });
    });

    it('rejects unauthenticated requests', async () => {
      await request(app.getHttpServer()).get('/api/notifications/backups').expect(401);
    });
  });

  describe('PUT /notifications/backups/defaults', () => {
    it('saves the defaults', async () => {
      const updated = preferences({ onSuccess: true, frequency: 'every' });
      await request(app.getHttpServer())
        .put('/api/notifications/backups/defaults')
        .set('Cookie', as(owner))
        .send(updated)
        .expect(200);

      await expect(settings(owner)).resolves.toMatchObject({ defaults: updated });
      await expect(settings(other)).resolves.toMatchObject({ defaults: preferences() });
    });

    it('rejects an unknown frequency', async () => {
      await request(app.getHttpServer())
        .put('/api/notifications/backups/defaults')
        .set('Cookie', as(owner))
        .send(preferences({ frequency: 'hourly' }))
        .expect(400);
    });

    it('accepts preferences from clients that predate missed backup alerts', async () => {
      const {
        onOverdue: _onOverdue,
        overdueGraceHours: _overdueGraceHours,
        ...legacy
      } = preferences({ onSuccess: true });

      await request(app.getHttpServer())
        .put('/api/notifications/backups/defaults')
        .set('Cookie', as(owner))
        .send(legacy)
        .expect(200);

      await expect(settings(owner)).resolves.toMatchObject({ defaults: preferences({ onSuccess: true }) });
    });

    it('keeps the missed backup settings an older client leaves out', async () => {
      await request(app.getHttpServer())
        .put('/api/notifications/backups/defaults')
        .set('Cookie', as(owner))
        .send(preferences({ onOverdue: false, overdueGraceHours: 72 }))
        .expect(200);
      const {
        onOverdue: _onOverdue,
        overdueGraceHours: _overdueGraceHours,
        ...legacy
      } = preferences({ onWarning: true });

      await request(app.getHttpServer())
        .put('/api/notifications/backups/defaults')
        .set('Cookie', as(owner))
        .send(legacy)
        .expect(200);
      await request(app.getHttpServer())
        .put(`/api/notifications/backups/connections/${owner.connection.id}`)
        .set('Cookie', as(owner))
        .send(legacy)
        .expect(200);

      await expect(settings(owner)).resolves.toMatchObject({
        defaults: preferences({ onWarning: true, onOverdue: false, overdueGraceHours: 72 }),
        connections: [{ override: preferences({ onWarning: true }) }],
      });
    });

    it('rejects a missed backup grace outside one hour to two weeks', async () => {
      for (const overdueGraceHours of [0, 337]) {
        await request(app.getHttpServer())
          .put('/api/notifications/backups/defaults')
          .set('Cookie', as(owner))
          .send(preferences({ overdueGraceHours }))
          .expect(400);
      }
    });
  });

  describe('/notifications/backups/connections/:connectionId', () => {
    it('overrides and resets a connection', async () => {
      const override = preferences({ onFailure: false });
      await request(app.getHttpServer())
        .put(`/api/notifications/backups/connections/${owner.connection.id}`)
        .set('Cookie', as(owner))
        .send(override)
        .expect(200);
      await expect(settings(owner)).resolves.toMatchObject({ connections: [{ override }] });

      await request(app.getHttpServer())
        .delete(`/api/notifications/backups/connections/${owner.connection.id}`)
        .set('Cookie', as(owner))
        .expect(200);
      await expect(settings(owner)).resolves.toMatchObject({ connections: [{ override: null }] });
    });

    it('flags the connections that report a schedule', async () => {
      await request(app.getHttpServer())
        .put(`/api/repository/${repository.id}/schedule`)
        .set('Cookie', as(owner))
        .send({ schedules: [{ cron: '0 12 * * *', timezone: 'UTC' }], paused: false })
        .expect(204);

      await expect(settings(owner)).resolves.toMatchObject({ connections: [{ reportsSchedule: true }] });
    });

    it("refuses another user's connection", async () => {
      await request(app.getHttpServer())
        .put(`/api/notifications/backups/connections/${other.connection.id}`)
        .set('Cookie', as(owner))
        .send(preferences())
        .expect(404);
    });

    it('rejects a malformed id', async () => {
      await request(app.getHttpServer())
        .delete('/api/notifications/backups/connections/not-a-uuid')
        .set('Cookie', as(owner))
        .expect(400);
    });
  });

  describe('backup end emails', () => {
    it('emails the first failure and not the repeats', async () => {
      await finishBackup('failed');
      await finishBackup('failed');

      expect(email.send).toHaveBeenCalledTimes(1);
      expect(email.send).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'owner@example.com', tag: 'backup-failure', subject: 'Backup failed: Photos' }),
      );
    });

    it('emails every failure when asked to', async () => {
      await request(app.getHttpServer())
        .put('/api/notifications/backups/defaults')
        .set('Cookie', as(owner))
        .send(preferences({ frequency: 'every' }))
        .expect(200);

      await finishBackup('failed');
      await finishBackup('failed');

      expect(email.send).toHaveBeenCalledTimes(2);
    });

    it('stays quiet about successes and warnings by default', async () => {
      await finishBackup('complete');
      await finishBackup('warn');
      await finishBackup('cancelled');
      await finishBackup('skipped');

      expect(email.send).not.toHaveBeenCalled();
    });

    it('applies a connection override and reports a recovery', async () => {
      await request(app.getHttpServer())
        .put(`/api/notifications/backups/connections/${owner.connection.id}`)
        .set('Cookie', as(owner))
        .send(preferences({ onSuccess: true }))
        .expect(200);

      await finishBackup('failed');
      await finishBackup('complete');
      await finishBackup('complete');

      expect(sentSubjects()).toEqual(['Backup failed: Photos', 'Backups are working again: Photos']);
    });

    it('treats a cancelled run as no change', async () => {
      await finishBackup('failed');
      await finishBackup('cancelled');
      await finishBackup('failed');

      expect(email.send).toHaveBeenCalledTimes(1);
    });

    it('skips addresses that bounced', async () => {
      await app.get(EmailSuppressionRepository).add('owner@example.com', 'bounced', 'test');

      await finishBackup('failed');

      expect(email.send).not.toHaveBeenCalled();
    });

    it('skips sending when email delivery is off', async () => {
      email.isEnabled.mockReturnValue(false);
      try {
        await finishBackup('failed');
      } finally {
        email.isEnabled.mockReturnValue(true);
      }

      expect(email.send).not.toHaveBeenCalled();
    });

    it('emails once when the same failure is reported concurrently', async () => {
      await finishBackup('complete');

      await Promise.all([reportBackupEnd('failed'), reportBackupEnd('failed'), reportBackupEnd('failed')]);
      await Promise.all(notifyBackupEnd.mock.results.map(({ value }) => value));

      expect(sentSubjects()).toEqual(['Backup failed: Photos']);
    });

    it('announces the first success after a missed backup', async () => {
      await testUtils.setRepositorySchedule(repository.id, {
        cron: '0 12 * * *',
        timezone: 'UTC',
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        overdueSince: new Date('2026-12-03T12:00:00Z'),
        overdueNotifiedAt: new Date('2026-12-03T12:10:00Z'),
      });

      await finishBackup('complete');
      await finishBackup('complete');

      expect(sentSubjects()).toEqual(['Backups are working again: Photos']);
      await expect(testUtils.getRepositorySchedule(repository.id)).resolves.toMatchObject({ overdueSince: null });
    });

    it('stays quiet about a recovery from a missed backup that was never announced', async () => {
      await testUtils.setRepositorySchedule(repository.id, {
        cron: '0 12 * * *',
        timezone: 'UTC',
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        overdueSince: new Date('2026-12-03T12:00:00Z'),
      });

      await finishBackup('complete');

      expect(email.send).not.toHaveBeenCalled();
      await expect(testUtils.getRepositorySchedule(repository.id)).resolves.toMatchObject({ overdueSince: null });
    });

    it('keeps a missed backup open through failures', async () => {
      const overdueSince = new Date('2026-12-03T12:00:00Z');
      await testUtils.setRepositorySchedule(repository.id, {
        cron: '0 12 * * *',
        timezone: 'UTC',
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        overdueSince,
      });

      await finishBackup('failed');

      await expect(testUtils.getRepositorySchedule(repository.id)).resolves.toMatchObject({ overdueSince });
    });

    it('stays quiet about the recovery when missed backup emails are off', async () => {
      await request(app.getHttpServer())
        .put('/api/notifications/backups/defaults')
        .set('Cookie', as(owner))
        .send(preferences({ onOverdue: false }))
        .expect(200);
      await testUtils.setRepositorySchedule(repository.id, {
        cron: '0 12 * * *',
        timezone: 'UTC',
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        overdueSince: new Date('2026-12-03T12:00:00Z'),
        overdueNotifiedAt: new Date('2026-12-03T12:10:00Z'),
      });

      await finishBackup('complete');

      expect(email.send).not.toHaveBeenCalled();
    });

    it('still records the backup when the email fails', async () => {
      email.send.mockImplementationOnce(() => Promise.reject(new Error('Resend down')));

      await finishBackup('failed');

      expect(email.send).toHaveBeenCalledTimes(1);
      const { body: saved } = await request(app.getHttpServer())
        .get(`/api/repository/${repository.id}`)
        .set('Cookie', as(owner))
        .expect(200);
      expect(saved.repository.metrics).toMatchObject({ lastBackupStatus: 'failed', lastBackupDuration: 90_000 });
      const { body: history } = await request(app.getHttpServer())
        .get(`/api/metrics/${repository.id}/history`)
        .set('Cookie', as(owner))
        .expect(200);
      expect(history.items).toEqual([expect.objectContaining({ backupStatus: 'failed', backupDuration: 90_000 })]);
    });
  });
});
