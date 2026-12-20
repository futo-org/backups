import { EmailRepository } from '@common/server/email';
import { LoggerRepository, MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Kysely } from 'kysely';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { ImportAlarm } from 'src/imports/alarm.js';
import { ImportBilling } from 'src/imports/billing.js';
import { ImportMonitor } from 'src/imports/monitor.js';
import { ImportWorker } from 'src/imports/worker.js';
import * as adminModule from 'src/modules/admin.module.js';
import { controllers, imports, providers } from 'src/modules/api.module.js';
import { AdminOidcRepository } from 'src/repositories/adminOidc.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { OidcRepository } from 'src/repositories/oidc.repository.js';
import { TopologyRepository } from 'src/repositories/topology.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import type { DB } from 'src/schema/index.js';
import { getKyselyConfig } from 'src/utils/database.js';
import request from 'supertest';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

describe('Restic imports', () => {
  const db = new Kysely<DB>(getKyselyConfig());
  let app: INestApplication<Server>;
  let worker: ImportWorker;
  let admin: INestApplication<Server>;
  let monitor: ImportMonitor;
  const staff = ['yucca-admin-sub=admin', 'yucca-admin-access-token=token'];
  const route = '/api/import-operations';
  const adminRequest = () => request(admin.getHttpServer());
  const metrics = newMetricServiceMock();
  let cookie: string;
  const gate = {
    check: jest.fn<() => Promise<boolean>>(),
    price: () => Promise.resolve({ amount: 20, currency: 'usd', rate: '500' }),
  };
  const values = {
    bucket: 'my-backups',
    provider: 'b2',
    region: 'eu-central-003',
    access: 'fixture',
    secret: 'secret-fixture',
    prefix: '',
  };
  const original = { ...process.env };
  const post = (path: string, data: object = {}) =>
    request(app.getHttpServer())
      .post('/api/imports/' + path)
      .set('Cookie', cookie)
      .send(data);
  const get = () => request(app.getHttpServer()).get('/api/imports').set('Cookie', cookie);
  const agent = { cluster: 'local-dev', node: 'one', lease: '', reason: '' };
  beforeAll(async () => {
    process.env.IMPORT_CLUSTER = 'local-dev';
    process.env.IMPORT_MASTER_KEY = randomBytes(32).toString('hex');
    const mod = await Test.createTestingModule({ imports, controllers, providers: [MetricService, ...providers] })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(OidcRepository)
      .useValue({})
      .overrideProvider(ImportBilling)
      .useValue(gate)
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('/api');
    await app.init();
    process.env.IMPORT_NODES = 'one,two';
    monitor = new ImportMonitor(db, app.get(LoggerRepository), metrics as unknown as MetricService);
    const staffMod = await Test.createTestingModule({
      imports: adminModule.imports,
      controllers: adminModule.controllers,
      providers: [MetricService, ...adminModule.providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(AdminOidcRepository)
      .useValue({ fetchUserInfo: () => Promise.resolve({ sub: 'admin' }) })
      .compile();
    admin = staffMod.createNestApplication();
    admin.setGlobalPrefix('/api');
    await admin.init();
    worker = new ImportWorker(
      db,
      app.get(DatabaseRepository),
      app.get(ImportBilling),
      app.get(TopologyRepository),
      {
        isEnabled: () => false,
      } as EmailRepository,
      monitor,
    );
  });
  afterAll(async () => {
    process.env = original;
    await db.destroy();
    await app?.close();
    await admin?.close();
  });
  beforeEach(async () => {
    delete process.env.IMPORT_DRAIN;
    await testUtils.resetDatabase();
    const { user } = await testUtils.createUser();
    const token = randomUUID();
    await testUtils.createWebSession(user.id, token);
    cookie = 'yucca-access-token=' + token;
    for (const flag of ['restic-import', 'connection-restic']) {
      await db
        .insertInto('userFeatureFlagOverride')
        .values({ userId: user.id, flag, value: true, setBy: 'test' })
        .execute();
    }
    gate.check.mockResolvedValue(true);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  const emergency = (suffix = 'stop') =>
    adminRequest()
      .post(route + '/' + suffix)
      .set('Cookie', staff)
      .send({ reason: 'Incident 27' });
  const queue = async () => {
    const { body } = await adminRequest().get(route).set('Cookie', staff).expect(200);
    return body;
  };
  const setDrain = (drain: boolean) =>
    adminRequest()
      .put(route + '/drain')
      .set('Cookie', staff)
      .send({ drain, reason: 'Maintenance' });
  const blockRequest = (path: string) => {
    let begin!: () => void;
    const started = new Promise<void>((resolve) => {
      begin = resolve;
    });
    const rpc = jest.spyOn(globalThis, 'fetch').mockImplementationOnce((url, init) => {
      expect(String(url)).toMatch(new RegExp(path + '$'));
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              stream.enqueue(new TextEncoder().encode('{}\n'));
              init!.signal!.addEventListener('abort', () => stream.error(new Error('aborted')), { once: true });
              begin();
            },
          }),
        ),
      );
    });
    return { rpc, started };
  };
  it('aborts an active scan, persists the emergency stop and requires a separate reopening', async () => {
    await adminRequest()
      .post(route + '/stop')
      .send({ reason: 'Incident 27' })
      .expect(401);
    await adminRequest()
      .post(route + '/stop')
      .set('Cookie', staff)
      .send({ reason: '' })
      .expect(400);
    const { rpc, started } = blockRequest('/scan');
    await post('scans', values).expect(201);
    const tick = worker.tick();
    await started;
    await emergency().expect(204);
    const gauge = new Map<string, number>();
    const alarm = new ImportAlarm(db, app.get(LoggerRepository), {
      getGauge: (name: string) => ({ record: (value: number) => gauge.set(name, value) }),
    } as unknown as MetricService);
    await alarm.sample();
    expect(gauge.get('restic_import_emergency_hold')).toBe(1);
    const lastStop = gauge.get('restic_import_last_stop_seconds');
    expect(lastStop).toBeGreaterThan(Date.now() / 1000 - 60);
    const { emergencyStopId } = await queue();
    expect(emergencyStopId).toBeTruthy();
    await setDrain(false).expect(409);
    await setDrain(true).expect(409);
    await emergency('stops/' + randomUUID() + '/clear').expect(409);
    await post('scans', values).expect(503);
    await tick;
    const scan = await db.selectFrom('importScans').selectAll().executeTakeFirstOrThrow();
    expect(scan.state).toBe('pending');
    expect(scan.sealed).not.toBeNull();
    await worker.tick();
    await emergency('stops/' + emergencyStopId + '/clear').expect(204);
    expect(await queue()).toMatchObject({ paused: true, recovering: true, emergencyStopId: null });
    await alarm.sample();
    expect(gauge.get('restic_import_emergency_hold')).toBe(1);
    await worker.tick();
    expect(rpc).toHaveBeenCalledTimes(1);
    await emergency().expect(204);
    await emergency('stops/' + emergencyStopId + '/clear').expect(409);
    const second = await queue();
    await emergency('stops/' + second.emergencyStopId + '/clear').expect(204);
    rpc.mockResolvedValueOnce(new Response(JSON.stringify({ result: { candidates: [], partial: false } }) + '\n'));
    await setDrain(false).expect(204);
    await worker.tick();
    expect(rpc).toHaveBeenCalledTimes(2);
    await alarm.sample();
    expect(gauge.get('restic_import_emergency_hold')).toBe(0);
    expect(gauge.get('restic_import_last_stop_seconds')).toBeGreaterThanOrEqual(lastStop!);
    const { actions } = await queue();
    expect(actions.map((a: { action: string }) => a.action)).toEqual(['open', 'clear', 'stop', 'clear', 'stop']);
  });
  it('rejects a second scan while an older discovery is still renewing its lease', async () => {
    await post('scans', values).expect(201);
    await db
      .updateTable('importScans')
      .set({
        state: 'scanning',
        createdAt: new Date(Date.now() - 31 * 60_000),
        expiresAt: new Date(Date.now() + 29 * 60_000),
      })
      .execute();
    await post('scans', values).expect(409);
    expect(await db.selectFrom('importScans').select('id').execute()).toHaveLength(1);
  });

  it('keeps scans private, expires unused credentials, and removes abandoned scans with the account', async () => {
    process.env.IMPORT_DRAIN = 'true';
    await post('scans', values).expect(503);
    await get().expect(200, { scans: [], limitTB: 10, draining: true });
    delete process.env.IMPORT_DRAIN;
    const {
      body: { id },
    } = await post('scans', values).expect(201);
    const scan = await db.selectFrom('importScans').selectAll().executeTakeFirstOrThrow();
    const { user } = await testUtils.createUser('another', 'another@example.org', 'another');
    const token = randomUUID();
    await testUtils.createWebSession(user.id, token);
    for (const flag of ['restic-import', 'connection-restic']) {
      await db
        .insertInto('userFeatureFlagOverride')
        .values({ userId: user.id, flag, value: true, setBy: 'test' })
        .execute();
    }
    cookie = 'yucca-access-token=' + token;
    await get().expect(200, { scans: [], limitTB: 10, draining: false });
    await post(id + '/quote', { selection: [randomUUID()] }).expect(404);
    await post(id + '/start', { quoteId: randomUUID(), paused: true }).expect(404);
    await db
      .updateTable('importScans')
      .set({ expiresAt: new Date(0) })
      .where('id', '=', id)
      .execute();
    await worker.tick();
    expect(await db.selectFrom('importScans').select('sealed').executeTakeFirstOrThrow()).toEqual({ sealed: null });
    await app.get(UserRepository).delete(scan.userId);
    expect(await db.selectFrom('importScans').selectAll().execute()).toHaveLength(0);
  });
  it('enforces 10 decimal TB at quote and submission and accepts a documented payer override', async () => {
    await adminRequest().get(route).expect(401);
    const {
      body: { id },
    } = await post('scans', values).expect(201);
    const { userId } = await db.selectFrom('importScans').select('userId').executeTakeFirstOrThrow();
    const base = route + '/users/' + userId;
    const reason = 'Support ticket 752';
    const change = (limitTB: number) => adminRequest().put(base).set('Cookie', staff).send({ limitTB, reason });
    const candidates = [6_000_000_000_000, 4_000_000_000_000, 4_000_000_000_001].map((bytes, i) => ({
      prefix: i + '/',
      bytes,
      digest: 'b'.repeat(64),
      reason: '',
      snapshots: 5,
      count: 700_000,
    }));
    jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ result: { candidates, partial: false } }) + '\n')),
      );
    await worker.tick();
    const { body } = await get().expect(200);
    expect(body.limitTB).toBe(10);
    const [one, two, three] = body.scans[0].items;
    await post(id + '/quote', { selection: [one.id, two.id] }).expect(201);
    const selection = [one.id, three.id];
    await post(id + '/quote', { selection }).expect(400);
    await adminRequest().put(base).send({ limitTB: 11, reason }).expect(401);
    await adminRequest().put(base).set('Cookie', staff).send({ limitTB: 11, reason: '' }).expect(400);
    await change(9).expect(400);
    await change(12).expect(200);
    const { user: other } = await testUtils.createUser('another', 'another@example.org', 'another');
    const otherLimit = await adminRequest()
      .get(route + '/users/' + other.id)
      .set('Cookie', staff)
      .expect(200);
    expect(otherLimit.body.limitTB).toBe(10);
    const { body: q } = await post(id + '/quote', { selection }).expect(201);
    const start = { quoteId: q.id, paused: true };
    await change(10).expect(200);
    await post(id + '/start', start).expect(400);
    await change(12).expect(200);
    await post(id + '/start', start).expect(201);
    const { body: queue } = await adminRequest().get(route).set('Cookie', staff).expect(200);
    expect(queue.jobs).toHaveLength(2);
    expect(queue.actions[0]).toMatchObject({ limitTB: 12, staffSub: 'admin', reason });
    expect(JSON.stringify(queue)).not.toContain(values.bucket);
    const job = queue.jobs[0];
    const control = (action: string) =>
      adminRequest()
        .post(route + '/jobs/' + job.id)
        .set('Cookie', staff)
        .send({ action, reason });
    await control('pause').expect(204);
    await control('pause').expect(409);
    await post(id + '/resume').expect(409);
    await control('resume').expect(204);
    await control('cancel').expect(204);
    await control('resume').expect(409);
    const drain = (value: boolean) =>
      adminRequest()
        .put(route + '/drain')
        .set('Cookie', staff)
        .send({ drain: value, reason });
    await drain(true).expect(204);
    await post('scans', values).expect(503);
    expect(await worker.agent('/claim', agent)).toEqual({});
    await monitor.sample();
    const status = await adminRequest().get(route).set('Cookie', staff).expect(200);
    expect(status.body).toMatchObject({
      paused: true,
      counts: { queued: 1, cleanup: 1 },
      cluster: 'local-dev',
      nodes: [{ node: 'one' }],
    });
    expect(metrics.getGauge).toHaveBeenCalledWith('restic_import_jobs', expect.anything());
    await drain(false).expect(204);
    await post('scans', values).expect(201);
  });
  it('gates, leases, fences, cancels and publishes each repository independently', async () => {
    const objects = Array.from({ length: 130 }, (_, i) => ({
      key: 'data/' + i.toString(16).padStart(64, '0'),
      size: 100,
      etag: 'abc',
    }));
    const items = ['one/', 'two/'].map((prefix) => ({
      prefix,
      digest: 'a'.repeat(64),
      reason: '',
      bytes: objects.length * 100 + 112,
      count: objects.length + 1,
      snapshots: 1,
    }));
    let cleaned = false;
    jest.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      const path = String(url);
      const body = JSON.parse(String(init?.body));
      const lines =
        path.endsWith('/prepare') && !body.provisioned
          ? [{ objects: objects.slice(0, 128) }, { objects: objects.slice(128) }]
          : [];
      if (path.endsWith('/cleanup')) {
        const pending = !cleaned;
        cleaned = true;
        return Promise.resolve(new Response(JSON.stringify({ result: { pending } }) + '\n'));
      }
      return Promise.resolve(
        new Response(
          [{}, ...lines, { result: path.endsWith('/scan') ? { candidates: items, partial: false } : {} }]
            .map((row) => JSON.stringify(row) + '\n')
            .join(''),
        ),
      );
    });
    const {
      body: { id },
    } = await post('scans', values).expect(201);
    const scan = await db.selectFrom('importScans').selectAll().executeTakeFirstOrThrow();
    expect(scan.sealed).not.toContain(values.secret);
    await post(id + '/start', { quoteId: randomUUID(), paused: true }).expect(409);
    await worker.tick();
    const {
      body: { scans },
    } = await get().expect(200);
    expect(JSON.stringify(scans)).not.toContain(values.secret);
    const selection = scans[0].items.map((c: { id: string }) => c.id);
    expect(selection).toHaveLength(2);
    await post(id + '/quote', { selection: [randomUUID()] }).expect(400);
    const { body: q } = await post(id + '/quote', { selection }).expect(201);
    const start = { quoteId: q.id, paused: true };
    await post(id + '/start', { ...start, paused: false }).expect(400);
    gate.check.mockResolvedValue(false);
    await post(id + '/start', start).expect(403);
    expect(await db.selectFrom('importJobs').selectAll().execute()).toHaveLength(0);
    gate.check.mockResolvedValue(true);
    await post(id + '/start', start).expect(201);
    await post(id + '/start', start).expect(201);
    await worker.tick();
    const jobs = await db.selectFrom('importJobs').selectAll().execute();
    expect(jobs).toHaveLength(2);
    const cancelled = jobs.find((j) => j.state === 'queued')!;
    await post('jobs/' + cancelled.id + '/cancel').expect(201);
    await expect(app.get(UserRepository).delete(scan.userId)).rejects.toThrow('Wait for imports');
    gate.check.mockResolvedValue(false);
    expect(await worker.agent('/claim', agent)).toEqual({});
    await post(id + '/resume').expect(403);
    gate.check.mockResolvedValue(true);
    await post(id + '/resume').expect(201);
    await worker.tick();
    const stale = (await worker.agent('/claim', agent)) as { lease: string };
    expect(stale.lease).toBeTruthy();
    await db
      .updateTable('importJobs')
      .set({ leaseUntil: new Date(0) })
      .where('lease', '=', stale.lease)
      .execute();
    await worker.tick();
    await expect(worker.agent('/ack', { ...agent, lease: stale.lease })).rejects.toThrow();
    await db
      .updateTable('importScans')
      .set({ expiresAt: new Date(Date.now() + 3_600_000) })
      .where('id', '=', id)
      .execute();
    for (let i = 0; i < objects.length; i++) {
      const grant = (await worker.agent('/claim', agent)) as { lease: string };
      expect(grant).toMatchObject({ object: objects[i] });
      expect(grant.lease).toBeTruthy();
      const input = { ...agent, lease: grant.lease };
      expect(await worker.agent('/claim', agent)).toEqual({});
      await expect(worker.agent('/authorize', { ...input, node: 'other' })).rejects.toThrow();
      if (i === 1) {
        await setDrain(true).expect(204);
        await expect(worker.agent('/check', input)).resolves.toEqual({});
        await expect(worker.agent('/authorize', input)).resolves.toMatchObject({ lease: grant.lease });
        await emergency().expect(204);
        for (const path of ['/authorize', '/ack', '/check', '/fail']) {
          await expect(worker.agent(path, input)).rejects.toThrow();
        }
        const status = await queue();
        expect(status.jobs.find((j: { state: string }) => j.state === 'queued')).toMatchObject({
          cursor: 1,
          transferred: 100,
          attempts: 0,
          node: null,
        });
        await db
          .updateTable('importJobs')
          .set({ updatedAt: new Date(0) })
          .where('id', '=', cancelled.id)
          .execute();
        await worker.tick();
        expect(cleaned).toBe(false);
        expect(await worker.agent('/claim', agent)).toEqual({});
        await emergency('stops/' + status.emergencyStopId + '/clear').expect(204);
        await db.updateTable('importJobs').set({ updatedAt: new Date() }).where('id', '=', cancelled.id).execute();
        await setDrain(false).expect(204);
        await worker.tick();
        const next = (await worker.agent('/claim', agent)) as { lease: string };
        expect(next).toMatchObject({ object: objects[i] });
        expect(next.lease).not.toEqual(grant.lease);
        await expect(worker.agent('/ack', input)).rejects.toThrow();
        input.lease = next.lease;
      }
      await worker.agent('/ack', input);
      await expect(worker.agent('/ack', input)).rejects.toThrow();
    }
    const extended = await db.selectFrom('importScans').select('expiresAt').executeTakeFirstOrThrow();
    expect(extended.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    expect(await db.selectFrom('repositories').selectAll().execute()).toHaveLength(0);
    const finishing = blockRequest('/finish');
    const verifying = worker.tick();
    await finishing.started;
    await emergency().expect(204);
    const status = await queue();
    await emergency('stops/' + status.emergencyStopId + '/clear').expect(204);
    await verifying;
    expect(await db.selectFrom('repositories').selectAll().execute()).toHaveLength(0);
    await setDrain(false).expect(204);
    await worker.tick();
    await worker.tick();
    await worker.tick();
    const repo = await db.selectFrom('repositories').selectAll().executeTakeFirstOrThrow();
    expect(repo.id).not.toEqual(cancelled.id);
    expect(await db.selectFrom('repositoryMeterHistory').selectAll().execute()).toHaveLength(1);
    const completed = await db.selectFrom('importScans').selectAll().executeTakeFirstOrThrow();
    expect(completed.sealed).toBeNull();
    await post('jobs/' + repo.id + '/cancel').expect(404);
    await db
      .updateTable('importJobs')
      .set({ updatedAt: new Date(0) })
      .where('id', '=', cancelled.id)
      .execute();
    await worker.tick();
    expect(
      await db.selectFrom('importJobs').select('state').where('id', '=', cancelled.id).executeTakeFirstOrThrow(),
    ).toEqual({ state: 'cleanup' });
    await worker.tick();
    expect(
      await db.selectFrom('importJobs').select('state').where('id', '=', cancelled.id).executeTakeFirstOrThrow(),
    ).toEqual({ state: 'cancelled' });
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000 - 1000);
    for (const days of [0, 29]) {
      await db
        .updateTable('importScans')
        .set({ expiresAt: daysAgo(days) })
        .execute();
      await worker.tick();
      expect(await db.selectFrom('importScans').select(['state', 'sealed']).execute()).toEqual([
        { state: 'submitted', sealed: null },
      ]);
    }
    await db
      .updateTable('importScans')
      .set({ expiresAt: daysAgo(31) })
      .execute();
    await worker.tick();
    expect(await db.selectFrom('importScans').selectAll().execute()).toHaveLength(0);
    expect(await db.selectFrom('repositories').selectAll().execute()).toHaveLength(1);
  }, 30_000);
});
