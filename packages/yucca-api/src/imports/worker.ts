import { EmailRepository } from '@common/server/email';
import { Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Kysely, sql, type Selectable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { DatabaseLock } from 'src/enum.js';
import { env } from 'src/env.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { TopologyRepository } from 'src/repositories/topology.repository.js';
import type { DB } from 'src/schema/index.js';
import {
  terminal,
  type Candidate,
  type ImportJobTable,
  type ImportObject,
  type ImportScanTable,
} from 'src/schema/tables/import.table.js';
import { z } from 'zod';
import { ImportBilling } from './billing.js';
import { unseal } from './credentials.js';
import { ImportMonitor } from './monitor.js';
import { activeLifetime, draining, emergencyEpoch } from './policy.js';

type Scan = Selectable<ImportScanTable>;
type Job = Selectable<ImportJobTable>;
type Discovery = {
  candidates: Omit<Candidate, 'id'>[];
  partial: boolean;
};
const chunkSize = 128;
const ago = (ms: number) => new Date(Date.now() - ms);
const hour = 3_600_000;
const agentRequest = z.strictObject({
  cluster: z.string(),
  node: z.string().min(1).max(120),
  lease: z.union([z.uuid(), z.literal('')]),
  reason: z.string(),
});
type AgentRequest = z.infer<typeof agentRequest>;
class ImportFailure extends Error {}
class EmergencyStop extends Error {}
const source = (scan: Scan, prefix = scan.prefix) => ({
  provider: scan.provider,
  region: scan.region,
  bucket: scan.bucket,
  prefix,
  ...unseal(scan.userId + scan.id, scan.sealed ?? ''),
});
function candidate(scan: Scan, job: Job) {
  const item = scan.results.items.find((i) => i.id === job.candidateId);
  if (!item || item.reason || !scan.quote?.selection.includes(item.id)) {
    throw new ImportFailure('invalid');
  }
  return item;
}

@Injectable()
export class ImportWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private server?: Server;
  private running = new Set<DatabaseLock>();

  private readonly cluster = process.env.IMPORT_CLUSTER;
  private readonly token = process.env.IMPORT_RPC_TOKEN;
  constructor(
    @InjectKysely() private db: Kysely<DB>,
    private locks: DatabaseRepository,
    private billing: ImportBilling,
    private topology: TopologyRepository,
    private email: EmailRepository,
    private monitor: ImportMonitor,
  ) {}
  onApplicationBootstrap() {
    if (!this.cluster) {
      return;
    }
    if (!this.token || this.token.length < 32 || !process.env.IMPORT_MASTER_KEY) {
      throw new Error('Invalid import worker configuration');
    }
    this.server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    this.server.listen(3046, '127.0.0.1');
  }
  private async handleRequest(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + this.token) {
      res.writeHead(403).end();
      return;
    }
    try {
      let body = '';
      for await (const part of req) {
        body += String(part);
        if (body.length > 2048) {
          throw new Error('Invalid control request');
        }
      }
      const input = agentRequest.parse(JSON.parse(body));
      if (input.cluster !== this.cluster) {
        throw new Error('Mismatched cluster');
      }
      const result = await this.agent(req.url ?? '', input);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    } catch {
      res.writeHead(409).end();
    }
  }
  onApplicationShutdown() {
    this.server?.close();
  }
  private async rpc<T>(
    operation: string,
    payload: Record<string, unknown>,
    prepare?: { job: Job; count: number },
    scanId?: string,
  ): Promise<T> {
    const initial = await emergencyEpoch(this.db);
    if (initial?.action === 'stop') {
      throw new EmergencyStop();
    }
    const controller = new AbortController();
    let interrupted = false;
    let checking = false;
    const interrupt = () => {
      interrupted = true;
      controller.abort();
    };
    const poll = setInterval(() => {
      if (checking) {
        return;
      }
      checking = true;
      const deadline = setTimeout(interrupt, 2000);
      void emergencyEpoch(this.db)
        .then((latest) => {
          if (latest?.id !== initial?.id) {
            interrupt();
          }
        })
        .catch(interrupt)
        .finally(() => {
          clearTimeout(deadline);
          checking = false;
        });
    }, 1000);

    const timeout = setTimeout(() => controller.abort(), 180_000);
    let received = 0;
    let part = 0;
    let lastCheck = Date.now();
    const job = prepare?.job;
    try {
      if (job && !job.provisioned) {
        await this.db.deleteFrom('importChunks').where('candidateId', '=', job.candidateId).execute();
      }
      const res = await fetch('http://127.0.0.1:3045/' + operation, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: { authorization: 'Bearer ' + this.token, 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, cluster: this.cluster }),
      });
      if (!res.ok || !res.body) {
        throw new ImportFailure('unavailable');
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          throw new ImportFailure('unavailable');
        }
        timeout.refresh();
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 2_000_000) {
          throw new ImportFailure('invalid');
        }
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
          const frame = JSON.parse(buffer.slice(0, end)) as { objects?: ImportObject[]; result?: T; error?: string };
          buffer = buffer.slice(end + 1);
          if (frame.error) {
            throw new ImportFailure(frame.error);
          }
          if (frame.objects) {
            const objects = frame.objects;
            if (
              !prepare ||
              !job ||
              job.provisioned ||
              received !== part * chunkSize ||
              objects.length === 0 ||
              objects.length > chunkSize ||
              received + objects.length >= prepare.count
            ) {
              throw new ImportFailure('invalid');
            }
            await this.db
              .insertInto('importChunks')
              .values({ scanId: job.scanId, candidateId: job.candidateId, part, manifest: { items: objects } })
              .execute();
            received += objects.length;
            part++;
          }
          if (scanId && Date.now() - lastCheck > 60_000) {
            const renewal = await this.db
              .updateTable('importScans')
              .set({ expiresAt: ago(-30 * 60_000) })
              .where('id', '=', scanId)
              .where('state', '=', 'scanning')
              .where('expiresAt', '>', new Date())
              .executeTakeFirst();
            if (!renewal.numUpdatedRows) {
              throw new ImportFailure('interrupted');
            }
            lastCheck = Date.now();
          }
          if (job && Date.now() - lastCheck > 15_000) {
            const current = await this.db
              .selectFrom('importJobs')
              .select('state')
              .where('id', '=', job.id)
              .executeTakeFirst();
            if (current?.state !== 'preparing') {
              throw new ImportFailure('interrupted');
            }
            lastCheck = Date.now();
          }
          if (frame.result !== undefined) {
            if (prepare && !prepare.job.provisioned && received !== prepare.count - 1) {
              throw new ImportFailure('invalid');
            }
            return frame.result;
          }
        }
      }
    } catch (error) {
      if (interrupted) {
        throw new EmergencyStop();
      }
      throw error;
    } finally {
      clearInterval(poll);
      clearTimeout(timeout);
      controller.abort();
    }
  }
  @Interval(3000)
  async tick() {
    if (!this.cluster) {
      return;
    }
    await Promise.all([
      this.schedule(DatabaseLock.ResticDiscovery, () => this.discover()),
      this.schedule(DatabaseLock.ResticImport, async () => {
        await this.expire();
        await this.processJob(true);
        await this.processJob(false);
        await this.notify();
      }),
    ]);
  }
  private async schedule(lock: DatabaseLock, task: () => Promise<void>) {
    if (this.running.has(lock)) {
      return;
    }
    this.running.add(lock);
    try {
      await this.locks.tryWithLock(lock, task);
    } catch {
      this.monitor.event('maintenance_error', {}, true);
    } finally {
      this.running.delete(lock);
    }
  }
  private async beginWork(change: (tx: Kysely<DB>) => Promise<{ numUpdatedRows: bigint }>) {
    return this.db.transaction().execute(async (tx) => {
      await sql`select pg_advisory_xact_lock_shared(7544432)`.execute(tx);
      if (await draining(tx)) {
        return false;
      }
      const { numUpdatedRows } = await change(tx);
      return numUpdatedRows > 0n;
    });
  }
  private async discover() {
    if (await draining(this.db)) {
      return;
    }
    const scan = await this.db
      .selectFrom('importScans')
      .selectAll()
      .where('state', 'in', ['pending', 'scanning'])
      .where('expiresAt', '>', new Date())
      .orderBy('createdAt')
      .executeTakeFirst();
    if (!scan) {
      return;
    }
    const started = await this.beginWork((tx) =>
      tx
        .updateTable('importScans')
        .set({ state: 'scanning', expiresAt: ago(-30 * 60_000) })
        .where('id', '=', scan.id)
        .where('state', '=', scan.state)
        .where('expiresAt', '>', new Date())
        .executeTakeFirst(),
    );
    if (!started) {
      return;
    }
    try {
      const result = await this.rpc<Discovery>('scan', { source: source(scan) }, undefined, scan.id);
      const items: Candidate[] = result.candidates.map(({ prefix, bytes, count, digest, snapshots, reason }) => ({
        id: randomUUID(),
        prefix,
        bytes,
        count,
        digest,
        snapshots,
        reason,
      }));
      await this.db
        .updateTable('importScans')
        .set({
          state: 'complete',
          results: { partial: result.partial, items },
          expiresAt: ago(-30 * 60_000),
          sealed: items.some((c) => !c.reason) ? scan.sealed : null,
        })
        .where('id', '=', scan.id)
        .where('state', '=', 'scanning')
        .execute();
      this.monitor.event('scan_complete', { scanId: scan.id, candidates: items.length, partial: result.partial });
    } catch (error) {
      if (error instanceof EmergencyStop) {
        return;
      }
      this.monitor.event(
        'scan_error',
        { scanId: scan.id, reason: error instanceof ImportFailure ? error.message : 'unavailable' },
        true,
      );
      await this.db
        .updateTable('importScans')
        .set({ state: 'error', sealed: null, reason: error instanceof ImportFailure ? error.message : 'unavailable' })
        .where('id', '=', scan.id)
        .where('state', '=', 'scanning')
        .execute();
    }
  }
  private async expire() {
    const now = new Date();
    await this.db
      .updateTable('importScans')
      .set({ state: 'expired', sealed: null, quote: null })
      .where('state', '!=', 'submitted')
      .where('state', '!=', 'expired')
      .where('expiresAt', '<=', now)
      .execute();
    await this.db
      .updateTable('importJobs')
      .set({ state: 'cleanup', progressAt: now, reason: 'expired', lease: null, updatedAt: now, notifiedAt: null })
      .where('state', 'not in', [...terminal, 'cleanup'])
      .where((eb) =>
        eb.or([
          eb('scanId', 'in', this.db.selectFrom('importScans').select('id').where('expiresAt', '<=', now)),
          eb.and([eb('state', 'in', ['billing', 'access']), eb('updatedAt', '<', ago(24 * hour))]),
        ]),
      )
      .execute();
    await this.db
      .updateTable('importJobs')
      .set({ state: 'queued', lease: null, node: null, leaseUntil: null, updatedAt: now })
      .where('state', '=', 'copying')
      .where('leaseUntil', '<', now)
      .execute();
    await this.db
      .updateTable('importScans')
      .set({ sealed: null })
      .where('state', '=', 'submitted')
      .where('sealed', 'is not', null)
      .where(
        'id',
        'not in',
        this.db
          .selectFrom('importJobs')
          .select('scanId')
          .where('state', 'not in', [...terminal, 'cleanup']),
      )
      .execute();
    await this.db
      .deleteFrom('importChunks')
      .where('scanId', 'in', this.db.selectFrom('importScans').select('id').where('sealed', 'is', null))
      .execute();
    await this.db
      .deleteFrom('importScans')
      .where('state', '=', 'expired')
      .where('createdAt', '<', ago(24 * hour))
      .execute();
    await this.db.transaction().execute(async (tx) => {
      const stale = await tx
        .selectFrom('importScans')
        .select('id')
        .where('state', '=', 'submitted')
        .where('sealed', 'is', null)
        .where('expiresAt', '<', ago(30 * 24 * hour))
        .where('id', 'not in', tx.selectFrom('importJobs').select('scanId').where('state', 'not in', terminal))
        .limit(50)
        .forUpdate()
        .execute();
      if (stale.length === 0) {
        return;
      }
      const ids = stale.map((s) => s.id);
      await tx.deleteFrom('importJobs').where('scanId', 'in', ids).execute();
      await tx.deleteFrom('importScans').where('id', 'in', ids).execute();
    });
  }
  private async nextJob() {
    const jobs = await this.db
      .selectFrom('importJobs')
      .selectAll()
      .where('state', 'not in', [...terminal, 'paused', 'cleanup'])
      .orderBy('updatedAt')
      .execute();
    const inProgress = jobs.find((j) => j.state === 'verifying' || j.state === 'preparing');
    if (inProgress) {
      return inProgress;
    }
    if (jobs.filter((j) => j.state === 'copying').length >= 2) {
      return;
    }
    const busy = new Set(jobs.filter((j) => j.state !== 'queued').map((j) => j.scanId));
    return jobs.find(
      (j) => j.state === 'queued' && !busy.has(j.scanId) && (!j.leaseUntil || j.leaseUntil < new Date()),
    );
  }
  private async processJob(cleanup: boolean) {
    const job = cleanup
      ? await this.db
          .selectFrom('importJobs')
          .selectAll()
          .where('state', '=', 'cleanup')
          .where('updatedAt', '<', ago(130_000))
          .where((eb) => eb.or([eb('leaseUntil', 'is', null), eb('leaseUntil', '<', new Date())]))
          .orderBy('progressAt')
          .executeTakeFirst()
      : await this.nextJob();
    if (!job) {
      return;
    }
    const scan = await this.db
      .selectFrom('importScans')
      .selectAll()
      .where('id', '=', job.scanId)
      .executeTakeFirstOrThrow();
    const item = candidate(scan, job);
    if (!scan.quote || scan.quote.cluster !== this.cluster) {
      return;
    }
    const payload = { id: job.id, provisioned: job.provisioned, digest: item.digest };
    const update = () => this.db.updateTable('importJobs').where('id', '=', job.id).where('state', '=', job.state);
    if (job.state === 'cleanup') {
      if (await this.db.selectFrom('repositories').select('id').where('id', '=', job.id).executeTakeFirst()) {
        throw new Error('Refusing to clean a published repository');
      }
      try {
        const cleanupResult = await this.rpc<{ pending: boolean }>('cleanup', payload);
        if (cleanupResult.pending) {
          await update().set({ progressAt: new Date() }).execute();
          return;
        }
        this.monitor.event('cleanup_complete', { jobId: job.id, reason: job.reason });
        await update()
          .set({
            state: job.reason === 'cancelled' ? 'cancelled' : 'failed',
            updatedAt: new Date(),
            node: null,
            leaseUntil: null,
          })
          .execute();
      } catch (error) {
        if (error instanceof EmergencyStop) {
          return;
        }
        this.monitor.event('cleanup_error', { jobId: job.id }, true);
        await update().set({ updatedAt: new Date() }).execute();
      }
      return;
    }
    if (await draining(this.db)) {
      return;
    }
    if (job.state === 'queued') {
      const updated = await this.beginWork((tx) =>
        tx
          .updateTable('importJobs')
          .where('id', '=', job.id)
          .where('state', '=', 'queued')
          .set({ state: 'preparing', updatedAt: new Date() })
          .executeTakeFirst(),
      );
      if (!updated) {
        return;
      }
      job.state = 'preparing';
    }
    try {
      if (!(await this.billing.check(scan.userId))) {
        throw new ImportFailure('billing');
      }
      if (this.topology.getActiveCluster(this.topology.getSite(scan.quote.site)).code !== scan.quote.cluster) {
        throw new ImportFailure('placement');
      }
      const data = { ...payload, source: source(scan, item.prefix) };
      if (job.state === 'verifying') {
        await this.rpc('finish', data);
        if (!(await this.billing.check(scan.userId))) {
          throw new ImportFailure('billing');
        }
        await this.publish(job, scan, item);
      } else {
        await this.rpc('prepare', data, { job, count: item.count });
        this.monitor.event('prepared', { jobId: job.id, bytes: item.bytes });
        await update()
          .set({
            provisioned: true,
            ...(!job.provisioned && { progressAt: new Date() }),
            state: job.cursor === item.count - 1 ? 'verifying' : 'copying',
            leaseUntil: ago(-300_000),
            updatedAt: new Date(),
          })
          .execute();
      }
    } catch (error) {
      if (error instanceof EmergencyStop) {
        return;
      }
      await this.failure(job, error instanceof ImportFailure ? error.message : 'unavailable');
    }
  }
  private async failure(job: Job, reason: string) {
    this.monitor.event('transfer_error', { jobId: job.id, reason, attempt: job.attempts + 1 }, true);
    const retry = reason === 'unavailable' && job.attempts < 4;
    const pause = reason === 'billing' || reason === 'access';
    await this.db
      .updateTable('importJobs')
      .set({
        state: pause ? reason : retry ? 'queued' : 'cleanup',
        reason,
        attempts: job.attempts + 1,
        ...(!pause && !retry && { progressAt: new Date() }),
        node: null,
        lease: null,
        leaseUntil: retry ? ago(-5000 * 2 ** job.attempts) : null,
        updatedAt: new Date(),
        notifiedAt: null,
      })
      .where('id', '=', job.id)
      .where('state', '=', job.state)
      .where('lease', job.lease ? '=' : 'is', job.lease)
      .execute();
  }
  private async publish(job: Job, scan: Scan, item: Candidate) {
    const q = scan.quote!;
    const published = await this.db.transaction().execute(async (tx) => {
      const row = await tx
        .selectFrom('importJobs')
        .selectAll()
        .where('id', '=', job.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (row.state !== 'verifying' || row.cursor !== item.count - 1 || scan.expiresAt <= new Date()) {
        return;
      }
      const name = 'Imported · ' + job.name;
      const connection = await tx
        .insertInto('connections')
        .values({ userId: scan.userId, name, clientName: name, type: 'restic' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const repository = {
        id: job.id,
        userId: scan.userId,
        name: job.name,
        siteCode: q.site,
        storageClusterCode: q.cluster,
        connectionId: connection.id,
        worm: false,
      };
      await tx.insertInto('repositories').values(repository).execute();
      const meter = {
        repositoryId: job.id,
        sizeBytes: item.bytes,
        objectCount: item.count,
        storageClusterCode: q.cluster,
      };
      await tx.insertInto('repositoryMeter').values(meter).execute();
      await tx
        .insertInto('repositoryMeterHistory')
        .values({ ...meter, userId: scan.userId, connectionId: connection.id, connectionType: 'restic' })
        .execute();
      await tx
        .updateTable('importJobs')
        .set({
          state: 'ready',
          reason: null,
          progressAt: new Date(),
          updatedAt: new Date(),
          transferred: item.bytes,
          notifiedAt: null,
        })
        .where('id', '=', job.id)
        .execute();
      return true;
    });
    if (published) {
      this.monitor.event('published', { jobId: job.id, bytes: item.bytes });
    }
  }
  async agent(path: string, req: AgentRequest) {
    if (!this.cluster || this.cluster !== req.cluster) {
      throw new Error('Draining or invalid cluster');
    }
    if (path === '/claim') {
      await this.monitor.agent(req.node, req.cluster);
      return this.db.transaction().execute(async (tx) => {
        await sql`select pg_advisory_xact_lock(7544433)`.execute(tx);
        if (await draining(tx)) {
          return {};
        }
        const busy = await tx
          .selectFrom('importJobs')
          .select('id')
          .where('state', '=', 'copying')
          .where('node', '=', req.node)
          .where('lease', 'is not', null)
          .executeTakeFirst();
        if (busy) {
          return {};
        }
        const job = await tx
          .selectFrom('importJobs')
          .selectAll()
          .where('state', '=', 'copying')
          .where('lease', 'is', null)
          .where('leaseUntil', '>', new Date())
          .where((eb) => eb.or([eb('node', 'is', null), eb('node', '=', req.node)]))
          .orderBy('node', 'asc')
          .orderBy('updatedAt')
          .forUpdate()
          .skipLocked()
          .executeTakeFirst();
        if (!job) {
          return {};
        }
        const scan = await tx
          .selectFrom('importScans')
          .selectAll()
          .where('id', '=', job.scanId)
          .executeTakeFirstOrThrow();
        if (scan.quote?.cluster !== this.cluster || !scan.sealed || scan.expiresAt <= new Date()) {
          return {};
        }
        if (!(await this.billing.check(scan.userId, false))) {
          await tx
            .updateTable('importJobs')
            .set({
              state: 'billing',
              leaseUntil: null,
              updatedAt: new Date(),
              node: null,
              reason: 'billing',
              notifiedAt: null,
            })
            .where('id', '=', job.id)
            .execute();
          return {};
        }
        const value = await this.object(tx, job);
        const lease = randomUUID();
        await tx
          .updateTable('importJobs')
          .set({ node: req.node, lease, leaseUntil: ago(-300_000), updatedAt: new Date() })
          .where('id', '=', job.id)
          .execute();
        return {
          id: job.id,
          lease,
          cluster: this.cluster,
          object: value,
          source: source(scan, candidate(scan, job).prefix),
        };
      });
    }
    if (!req.lease) {
      throw new Error('Missing lease');
    }
    const job = await this.db
      .selectFrom('importJobs')
      .selectAll()
      .where('state', '=', 'copying')
      .where('node', '=', req.node)
      .where('lease', '=', req.lease)
      .where('leaseUntil', '>', new Date())
      .executeTakeFirstOrThrow();
    if (path === '/check') {
      return {};
    }
    if (path === '/fail') {
      await this.failure(job, req.reason);
      return {};
    }
    const object = await this.object(this.db, job);
    if (path === '/authorize') {
      return { id: job.id, lease: req.lease, cluster: this.cluster, object };
    }
    if (path !== '/ack') {
      throw new Error('Unknown operation');
    }
    const scan = await this.db
      .selectFrom('importScans')
      .selectAll()
      .where('id', '=', job.scanId)
      .executeTakeFirstOrThrow();
    const finished = job.cursor + 1 === candidate(scan, job).count - 1;
    const result = await this.db
      .updateTable('importJobs')
      .set({
        state: finished ? 'verifying' : 'copying',
        cursor: job.cursor + 1,
        progressAt: new Date(),
        transferred: Number(job.transferred) + object.size,
        lease: null,
        leaseUntil: finished ? null : ago(-300_000),
        node: finished ? null : req.node,
        attempts: 0,
        reason: null,
        updatedAt: new Date(),
      })
      .where('id', '=', job.id)
      .where('state', '=', 'copying')
      .where('lease', '=', req.lease)
      .executeTakeFirst();
    if (!result.numUpdatedRows) {
      throw new Error('Lost lease');
    }
    this.monitor.verified(object.size, req.node);
    if (scan.expiresAt.getTime() - Date.now() < activeLifetime - 3_600_000) {
      await this.db
        .updateTable('importScans')
        .set({ expiresAt: ago(-activeLifetime) })
        .where('id', '=', scan.id)
        .where('sealed', 'is not', null)
        .execute();
    }
    return {};
  }
  private async object(db: Kysely<DB>, job: Job) {
    const row = await db
      .selectFrom('importChunks')
      .select('manifest')
      .where('candidateId', '=', job.candidateId)
      .where('part', '=', Math.floor(job.cursor / chunkSize))
      .executeTakeFirstOrThrow();
    const object = row.manifest.items[job.cursor % chunkSize];
    if (!object) {
      throw new Error('Missing manifest entry');
    }
    return object;
  }
  private async notify() {
    if (!this.email.isEnabled()) {
      return;
    }
    const row = await this.db
      .selectFrom('importJobs as j')
      .innerJoin('importScans as s', 's.id', 'j.scanId')
      .innerJoin('users as u', 'u.id', 's.userId')
      .select(['j.id', 'j.state', 'u.email', 'j.updatedAt'])
      .where('j.notifiedAt', 'is', null)
      .where('j.state', 'in', ['ready', 'access', 'billing', 'failed'])
      .executeTakeFirst();
    if (!row) {
      return;
    }
    const message =
      row.state === 'ready'
        ? 'Your repository was copied. Test a restore before removing your original backups.'
        : 'Your backup import needs attention. Check its status in Backups.';
    const url = new URL('/dashboard/backups/import', env.WEB_BASE_URL).href;
    await this.email.send(
      {
        to: row.email,
        tag: 'restic-import',
        subject: 'FUTO Backups import update',
        textBody: message + ' ' + url,
        htmlBody: '<p>' + message + '</p><a href="' + url + '">View imports</a>',
      },
      { idempotencyKey: 'import/' + row.id + '/' + row.updatedAt.getTime() },
    );
    await this.db
      .updateTable('importJobs')
      .set({ notifiedAt: new Date() })
      .where('id', '=', row.id)
      .where('state', '=', row.state)
      .execute();
  }
}
