import { MetricService } from '@common/server/otel';
import { INestApplication } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Test, TestingModule } from '@nestjs/testing';
import { createServer, IncomingHttpHeaders, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { WebhookEventType } from 'src/enum.js';
import { BackupStatus } from 'src/schema/enum.js';
import { MAX_WEBHOOK_ENDPOINTS_PER_USER } from 'src/services/api/webhookEndpoint.service.js';
import {
  WEBHOOK_DISABLE_AFTER_FAILING_MS,
  WEBHOOK_RETRY_DELAYS_MS,
  WebhookDeliveryService,
} from 'src/services/worker/webhookDelivery.service.js';
import { verifySvixSignature } from 'src/utils/svix.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/modules/api.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

interface Received {
  headers: IncomingHttpHeaders;
  body: Buffer;
}

describe('Webhooks (e2e)', () => {
  let app: INestApplication<App>;
  let receiver: Server;
  let receiverUrl: string;
  let received: Received[];
  let responseStatus: number;

  let user: { id: string };
  let session: { accessToken: string };
  let repository: { id: string; name: string };

  const cookie = (accessToken = session.accessToken) => `yucca-access-token=${accessToken}`;
  const api = () => request(app.getHttpServer());

  const createEndpoint = async (
    body: Record<string, unknown> = { url: receiverUrl, eventTypes: Object.values(WebhookEventType).slice(0, -1) },
    accessToken = session.accessToken,
  ) => {
    const { body: created } = await api()
      .post('/api/notifications/webhooks')
      .set('Cookie', cookie(accessToken))
      .send(body)
      .expect(201);
    return created as { endpoint: { id: string; enabled: boolean }; secret: string };
  };

  const deliveries = async (endpointId: string) => {
    const { body } = await api()
      .get(`/api/notifications/webhooks/${endpointId}/deliveries`)
      .set('Cookie', cookie())
      .expect(200);
    return body.items as {
      id: string;
      messageId: string;
      eventType: string;
      status: string;
      attempts: number;
      payload: { type: string; data: Record<string, unknown> };
      responseStatus: number | null;
      error: string | null;
      nextAttemptAt: string | null;
    }[];
  };

  const makeDue = (endpointId: string) => testUtils.scheduleWebhookDeliveries(endpointId, new Date(Date.now() - 1000));

  beforeAll(async () => {
    receiver = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        received.push({ headers: req.headers, body: Buffer.concat(chunks) });
        res.writeHead(responseStatus).end(responseStatus === 200 ? 'ok' : 'nope');
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers, WebhookDeliveryService],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('/api');
    await app.init();
    for (const job of app.get(SchedulerRegistry).getCronJobs().values()) {
      await job.stop();
    }
  });

  afterAll(async () => {
    await app.close();
    await new Promise((resolve) => receiver.close(resolve));
  });

  beforeEach(async () => {
    received = [];
    responseStatus = 200;
    await testUtils.resetDatabase();
    ({ user, session } = await testUtils.createUser());
    repository = await testUtils.createRepository(user.id);
  });

  describe('endpoint management', () => {
    it('returns the secret once and lists the endpoint without it', async () => {
      const { endpoint, secret } = await createEndpoint({
        url: receiverUrl,
        description: 'Home Assistant',
        eventTypes: [WebhookEventType.BackupFailed, WebhookEventType.BackupFailed],
      });

      expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);

      const { body } = await api().get('/api/notifications/webhooks').set('Cookie', cookie()).expect(200);
      expect(body).toEqual({
        endpoints: [
          {
            id: endpoint.id,
            url: receiverUrl,
            description: 'Home Assistant',
            eventTypes: [WebhookEventType.BackupFailed],
            enabled: true,
            disabledAt: null,
            disabledReason: null,
            failingSince: null,
            createdAt: expect.any(String),
          },
        ],
      });
      expect(JSON.stringify(body)).not.toContain(secret);
    });

    it('rejects invalid URLs and the test event as a subscription', async () => {
      await api()
        .post('/api/notifications/webhooks')
        .set('Cookie', cookie())
        .send({ url: 'ftp://example.com', eventTypes: [WebhookEventType.BackupFailed] })
        .expect(400);
      await api()
        .post('/api/notifications/webhooks')
        .set('Cookie', cookie())
        .send({ url: 'https://user:pass@example.com', eventTypes: [WebhookEventType.BackupFailed] })
        .expect(400);
      await api()
        .post('/api/notifications/webhooks')
        .set('Cookie', cookie())
        .send({ url: receiverUrl, eventTypes: [WebhookEventType.Test] })
        .expect(400);
      await api()
        .post('/api/notifications/webhooks')
        .set('Cookie', cookie())
        .send({ url: receiverUrl, eventTypes: [] })
        .expect(400);
    });

    it(`caps an account at ${MAX_WEBHOOK_ENDPOINTS_PER_USER} endpoints`, async () => {
      for (let index = 0; index < MAX_WEBHOOK_ENDPOINTS_PER_USER; index++) {
        await createEndpoint();
      }
      await api()
        .post('/api/notifications/webhooks')
        .set('Cookie', cookie())
        .send({ url: receiverUrl, eventTypes: [WebhookEventType.BackupFailed] })
        .expect(400);
    });

    it("hides another user's endpoints", async () => {
      const { endpoint } = await createEndpoint();
      const other = await testUtils.createUser('bar', 'other@example.com', 'bar');

      await api().get('/api/notifications/webhooks').set('Cookie', cookie(other.session.accessToken)).expect(200, {
        endpoints: [],
      });
      for (const [method, path] of [
        ['patch', ''],
        ['delete', ''],
        ['post', '/rotate-secret'],
        ['post', '/test'],
        ['get', '/deliveries'],
      ] as const) {
        await api()
          [method](`/api/notifications/webhooks/${endpoint.id}${path}`)
          .set('Cookie', cookie(other.session.accessToken))
          .send({})
          .expect(404);
      }
    });

    it('updates, disables, re-enables and deletes an endpoint', async () => {
      const { endpoint } = await createEndpoint();

      const { body: disabled } = await api()
        .patch(`/api/notifications/webhooks/${endpoint.id}`)
        .set('Cookie', cookie())
        .send({ enabled: false, description: 'paused', eventTypes: [WebhookEventType.BackupOverdue] })
        .expect(200);
      expect(disabled).toMatchObject({
        enabled: false,
        disabledReason: 'user',
        description: 'paused',
        eventTypes: [WebhookEventType.BackupOverdue],
      });

      const { body: enabled } = await api()
        .patch(`/api/notifications/webhooks/${endpoint.id}`)
        .set('Cookie', cookie())
        .send({ enabled: true })
        .expect(200);
      expect(enabled).toMatchObject({ enabled: true, disabledReason: null, disabledAt: null });

      await api().delete(`/api/notifications/webhooks/${endpoint.id}`).set('Cookie', cookie()).expect(204);
      await api().get('/api/notifications/webhooks').set('Cookie', cookie()).expect(200, { endpoints: [] });
    });
  });

  describe('POST /notifications/webhooks/:id/test', () => {
    it('sends a signed Standard Webhooks request and logs the delivery', async () => {
      const { endpoint, secret } = await createEndpoint();

      const { body: delivery } = await api()
        .post(`/api/notifications/webhooks/${endpoint.id}/test`)
        .set('Cookie', cookie())
        .expect(201);

      expect(delivery).toMatchObject({
        eventType: WebhookEventType.Test,
        status: 'succeeded',
        attempts: 1,
        responseStatus: 200,
        responseBody: 'ok',
        error: null,
        payload: { type: WebhookEventType.Test, data: { endpointId: endpoint.id } },
      });

      expect(received).toHaveLength(1);
      const [{ headers, body }] = received as [Received];
      expect(headers['content-type']).toBe('application/json');
      expect(headers['webhook-id']).toBe(delivery.messageId);
      expect(
        verifySvixSignature(
          {
            id: headers['webhook-id'] as string,
            timestamp: headers['webhook-timestamp'] as string,
            signature: headers['webhook-signature'] as string,
          },
          body,
          secret,
        ),
      ).toBe(true);
      expect(JSON.parse(body.toString())).toEqual(delivery.payload);

      expect(await deliveries(endpoint.id)).toEqual([expect.objectContaining({ id: delivery.id })]);
    });

    it('records the failing response', async () => {
      responseStatus = 500;
      const { endpoint } = await createEndpoint();

      const { body } = await api()
        .post(`/api/notifications/webhooks/${endpoint.id}/test`)
        .set('Cookie', cookie())
        .expect(201);

      expect(body).toMatchObject({ status: 'failed', responseStatus: 500, responseBody: 'nope', error: 'HTTP 500' });
    });

    it('signs with both secrets for a day after a rotation', async () => {
      const { endpoint, secret: previous } = await createEndpoint();

      const { body: rotated } = await api()
        .post(`/api/notifications/webhooks/${endpoint.id}/rotate-secret`)
        .set('Cookie', cookie())
        .expect(201);
      expect(rotated.secret).not.toBe(previous);

      await api().post(`/api/notifications/webhooks/${endpoint.id}/test`).set('Cookie', cookie()).expect(201);

      const [{ headers, body }] = received as [Received];
      const signed = {
        id: headers['webhook-id'] as string,
        timestamp: headers['webhook-timestamp'] as string,
        signature: headers['webhook-signature'] as string,
      };
      expect(signed.signature.split(' ')).toHaveLength(2);
      expect(verifySvixSignature(signed, body, rotated.secret)).toBe(true);
      expect(verifySvixSignature(signed, body, previous)).toBe(true);
    });
  });

  describe('backup events', () => {
    const start = () =>
      api().post(`/api/metrics/submit/${repository.id}/backup/start`).set('Cookie', cookie()).expect(204);
    const end = (status: BackupStatus) =>
      api()
        .post(`/api/metrics/submit/${repository.id}/backup/end`)
        .set('Cookie', cookie())
        .send({ status, durationMs: 4200 })
        .expect(204);

    it('queues one delivery per subscribed event with the repository and connection', async () => {
      const { endpoint } = await createEndpoint({
        url: receiverUrl,
        eventTypes: [WebhookEventType.BackupStarted, WebhookEventType.BackupFailed],
      });

      await start();
      await end(BackupStatus.Complete);
      await end(BackupStatus.Failed);

      const queued = await deliveries(endpoint.id);
      expect(queued.map(({ eventType, status }) => [eventType, status])).toEqual([
        [WebhookEventType.BackupFailed, 'pending'],
        [WebhookEventType.BackupStarted, 'pending'],
      ]);
      expect(queued[0]!.payload).toEqual({
        type: WebhookEventType.BackupFailed,
        timestamp: expect.any(String),
        data: {
          repository: { id: repository.id, name: repository.name },
          connection: { id: expect.any(String), name: expect.any(String), type: 'immich' },
          status: BackupStatus.Failed,
          previousStatus: BackupStatus.Complete,
          finishedAt: expect.any(String),
          durationMs: 4200,
        },
      });
    });

    it('queues nothing for disabled endpoints', async () => {
      const { endpoint } = await createEndpoint();
      await api()
        .patch(`/api/notifications/webhooks/${endpoint.id}`)
        .set('Cookie', cookie())
        .send({ enabled: false })
        .expect(200);

      await start();

      expect(await deliveries(endpoint.id)).toEqual([]);
    });

    it('sends a recovery once a successful backup clears an overdue episode', async () => {
      const { endpoint } = await createEndpoint({ url: receiverUrl, eventTypes: [WebhookEventType.BackupRecovered] });
      const overdueSince = new Date('2026-12-12T12:00:00Z');
      await testUtils.setRepositorySchedule(repository.id, {
        cron: '0 12 * * *',
        timezone: 'UTC',
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        overdueSince,
      });

      await end(BackupStatus.Complete);
      await end(BackupStatus.Complete);

      const queued = await deliveries(endpoint.id);
      expect(queued).toHaveLength(1);
      expect(queued[0]!.payload.data).toMatchObject({ overdueSince: overdueSince.toISOString() });
    });
  });

  describe('delivery worker', () => {
    const deliverDue = () => app.get(WebhookDeliveryService).deliverDue();

    it('delivers queued events with the queued message id', async () => {
      const { endpoint, secret } = await createEndpoint();
      await api().post(`/api/metrics/submit/${repository.id}/backup/start`).set('Cookie', cookie()).expect(204);

      await deliverDue();

      const [delivery] = await deliveries(endpoint.id);
      expect(delivery).toMatchObject({ status: 'succeeded', attempts: 1, responseStatus: 200, nextAttemptAt: null });
      const [{ headers, body }] = received as [Received];
      expect(headers['webhook-id']).toBe(delivery!.messageId);
      expect(
        verifySvixSignature(
          {
            id: headers['webhook-id'] as string,
            timestamp: headers['webhook-timestamp'] as string,
            signature: headers['webhook-signature'] as string,
          },
          body,
          secret,
        ),
      ).toBe(true);
    });

    it('retries with backoff, then gives up after the last attempt', async () => {
      responseStatus = 503;
      const { endpoint } = await createEndpoint();
      await api().post(`/api/metrics/submit/${repository.id}/backup/start`).set('Cookie', cookie()).expect(204);

      await deliverDue();
      let [delivery] = await deliveries(endpoint.id);
      expect(delivery).toMatchObject({ status: 'pending', attempts: 1, error: 'HTTP 503' });
      expect(new Date(delivery!.nextAttemptAt!).getTime()).toBeGreaterThan(Date.now());

      await deliverDue();
      expect(received).toHaveLength(1);

      for (let attempt = 2; attempt <= WEBHOOK_RETRY_DELAYS_MS.length + 1; attempt++) {
        await makeDue(endpoint.id);
        await deliverDue();
      }

      [delivery] = await deliveries(endpoint.id);
      expect(delivery).toMatchObject({ status: 'failed', attempts: WEBHOOK_RETRY_DELAYS_MS.length + 1 });
      expect(delivery!.nextAttemptAt).toBeNull();
      expect(received).toHaveLength(WEBHOOK_RETRY_DELAYS_MS.length + 1);
    });

    it('disables an endpoint that kept failing for 5 days and abandons its queue', async () => {
      responseStatus = 500;
      const { endpoint } = await createEndpoint();
      await testUtils.setWebhookFailingSince(
        endpoint.id,
        new Date(Date.now() - WEBHOOK_DISABLE_AFTER_FAILING_MS - 1000),
      );
      await api().post(`/api/metrics/submit/${repository.id}/backup/start`).set('Cookie', cookie()).expect(204);
      await api()
        .post(`/api/metrics/submit/${repository.id}/backup/end`)
        .set('Cookie', cookie())
        .send({ status: BackupStatus.Failed, durationMs: 1 })
        .expect(204);
      const [failed] = await deliveries(endpoint.id);
      await testUtils.scheduleWebhookDeliveries(endpoint.id, new Date(Date.now() + 60_000), failed!.id);

      await deliverDue();

      const { body } = await api().get('/api/notifications/webhooks').set('Cookie', cookie()).expect(200);
      expect(body.endpoints[0]).toMatchObject({ enabled: false, disabledReason: 'failing' });
      const statuses = (await deliveries(endpoint.id)).map(({ eventType, status }) => [eventType, status]);
      expect(statuses).toEqual([
        [WebhookEventType.BackupFailed, 'failed'],
        [WebhookEventType.BackupStarted, 'failed'],
      ]);
    });

    it('clears the failing streak on success', async () => {
      const { endpoint } = await createEndpoint();
      await testUtils.setWebhookFailingSince(endpoint.id, new Date());
      await api().post(`/api/metrics/submit/${repository.id}/backup/start`).set('Cookie', cookie()).expect(204);

      await deliverDue();

      const { body } = await api().get('/api/notifications/webhooks').set('Cookie', cookie()).expect(200);
      expect(body.endpoints[0]).toMatchObject({ enabled: true, failingSince: null });
    });
  });
});
