import { LoggerRepository } from '@common/server/otel';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import type { DB } from 'src/schema/index.js';
import { terminal } from 'src/schema/tables/import.table.js';
import type { ChangeImportLimitDto, ImportControlDto, ImportQueueDto, ImportQueueQueryDto } from './admin.dto.js';
import { ImportAlarm } from './alarm.js';
import { activeLifetime, limitFor, queueMode, workerNode } from './policy.js';

@Injectable()
export class ImportOperations {
  constructor(
    @InjectKysely() private db: Kysely<DB>,
    private log: LoggerRepository,
    private alarm: ImportAlarm,
  ) {}
  async getLimit(userId: string) {
    if (!(await this.db.selectFrom('users').select('id').where('id', '=', userId).executeTakeFirst())) {
      throw new NotFoundException();
    }
    return limitFor(this.db, userId);
  }
  async setLimit(userId: string, staffSub: string, { limitTB, reason }: ChangeImportLimitDto) {
    const result = await this.db.transaction().execute(async (tx) => {
      if (!(await tx.selectFrom('users').select('id').where('id', '=', userId).forUpdate().executeTakeFirst())) {
        throw new NotFoundException();
      }
      await tx.insertInto('importActions').values({ userId, staffSub, limitTB, reason, action: 'limit' }).execute();
      return limitFor(tx, userId);
    });
    this.log.info({ component: 'restic-import', event: 'limit', limitTB }, 'Import allowance changed');
    return result;
  }
  async setQueueMode(staffSub: string, action: 'stop' | 'clear' | 'open' | 'drain', reason: string, stopId?: string) {
    const result = await this.db.transaction().execute(async (tx) => {
      await sql`select pg_advisory_xact_lock(7544432)`.execute(tx);
      await sql`select pg_advisory_xact_lock(7544433)`.execute(tx);
      const { emergencyStopId } = await queueMode(tx);
      if (action === 'clear' ? !stopId || emergencyStopId !== stopId : emergencyStopId !== null) {
        throw new ConflictException('Check the current emergency stop before changing the queue.');
      }
      const record = await tx
        .insertInto('importActions')
        .values({ staffSub, reason, action })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (action !== 'stop') {
        return { actionId: record.id };
      }
      const jobs = await tx
        .updateTable('importJobs')
        .set({ state: 'queued', node: null, lease: null, leaseUntil: null, updatedAt: new Date() })
        .where('state', 'in', ['preparing', 'copying', 'verifying'])
        .executeTakeFirst();
      const scans = await tx
        .updateTable('importScans')
        .set({ state: 'pending' })
        .where('state', '=', 'scanning')
        .executeTakeFirst();
      return {
        actionId: record.id,
        interruptedJobs: Number(jobs.numUpdatedRows),
        interruptedScans: Number(scans.numUpdatedRows),
      };
    });
    void this.alarm.sample();
    this.log.warn({ component: 'restic-import', event: action, ...result }, 'Import queue changed');
  }
  async control(jobId: string, staffSub: string, { action, reason }: ImportControlDto) {
    await this.db.transaction().execute(async (tx) => {
      const job = await tx.selectFrom('importJobs').selectAll().where('id', '=', jobId).forUpdate().executeTakeFirst();
      if (!job) {
        throw new NotFoundException();
      }
      const scan = await tx
        .selectFrom('importScans')
        .select(['id', 'userId', 'sealed', 'expiresAt'])
        .where('id', '=', job.scanId)
        .executeTakeFirstOrThrow();
      if (terminal.includes(job.state) || job.state === 'cleanup') {
        throw new ConflictException('This job can no longer be changed.');
      }
      const update = tx
        .updateTable('importJobs')
        .where('id', '=', jobId)
        .set({ updatedAt: new Date(), lease: null, notifiedAt: null });
      if (action === 'cancel') {
        await update.set({ state: 'cleanup', progressAt: new Date(), reason: 'cancelled' }).execute();
      } else if (action === 'pause') {
        if (!['queued', 'preparing', 'copying', 'verifying'].includes(job.state)) {
          throw new ConflictException('Only active jobs can be paused.');
        }
        await update.set({ state: 'paused', reason: null, node: null }).execute();
      } else {
        if (job.state !== 'paused' || !scan.sealed || scan.expiresAt <= new Date()) {
          throw new ConflictException('Only a current staff pause can be resumed.');
        }
        await update
          .set({ state: 'queued', node: null, reason: null, leaseUntil: null, attempts: 0, progressAt: new Date() })
          .execute();
        await tx
          .updateTable('importScans')
          .set({ expiresAt: new Date(Date.now() + activeLifetime) })
          .where('id', '=', scan.id)
          .execute();
      }
      await tx.insertInto('importActions').values({ userId: scan.userId, jobId, staffSub, reason, action }).execute();
    });
    this.log.info({ component: 'restic-import', event: action, jobId }, 'Staff changed an import');
  }
  async getQueue({ userId, state, offset }: ImportQueueQueryDto): Promise<ImportQueueDto> {
    let jobs = this.db
      .selectFrom('importJobs as j')
      .innerJoin('importScans as s', 's.id', 'j.scanId')
      .innerJoin('users as u', 'u.id', 's.userId');
    let actions = this.db.selectFrom('importActions');
    if (userId) {
      jobs = jobs.where('s.userId', '=', userId);
      actions = actions.where('userId', '=', userId);
    }
    const totals = await jobs
      .select(['j.state', (eb) => eb.fn.countAll().as('n')])
      .groupBy('j.state')
      .execute();
    if (state) {
      jobs = jobs.where('j.state', '=', state);
    }
    const rows = await jobs
      .select([
        'j.id',
        'j.state',
        'j.reason',
        'j.attempts',
        'j.node',
        'j.updatedAt',
        'j.progressAt',
        'j.transferred',
        'j.candidateId',
        'j.cursor',
        's.provider',
        's.userId',
        's.results',
        's.expiresAt',
        'u.email',
      ])
      .orderBy(sql`case when j.state in ('ready','cancelled','failed') then 1 else 0 end`)
      .orderBy('j.updatedAt', 'desc')
      .orderBy('j.id')
      .limit(51)
      .offset(offset ?? 0)
      .execute();
    const nodes = await this.db.selectFrom('importHeartbeats').selectAll().orderBy('node').execute();
    const worker = nodes.find((n) => n.node === workerNode);
    let scans = this.db.selectFrom('importScans').where('state', 'in', ['pending', 'scanning']);
    if (userId) {
      scans = scans.where('userId', '=', userId);
    }
    const scanning = await scans.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow();
    const recent = await actions.selectAll().orderBy('createdAt', 'desc').limit(15).execute();
    return {
      ...(await queueMode(this.db)),
      workerDrain: worker?.drained ?? false,
      workerSeenAt: worker?.seenAt.toISOString() ?? null,
      cluster: worker?.cluster ?? null,
      nodes: nodes
        .filter((n) => n.node !== workerNode && n.cluster === worker?.cluster)
        .map((n) => ({ node: n.node, seenAt: n.seenAt.toISOString() })),
      scanning: Number(scanning.n),
      counts: Object.fromEntries(totals.map((t) => [t.state, Number(t.n)])),
      hasMore: rows.length > 50,
      jobs: rows.slice(0, 50).map(({ results, candidateId, updatedAt, progressAt, expiresAt, transferred, ...row }) => {
        const item = results.items.find((i) => i.id === candidateId);
        return {
          ...row,
          bytes: item?.bytes ?? 0,
          count: item?.count ?? 0,
          transferred: Number(transferred),
          updatedAt: updatedAt.toISOString(),
          progressAt: progressAt.toISOString(),
          expiresAt: expiresAt.toISOString(),
        };
      }),
      actions: recent.map(({ createdAt, id: _, ...a }) => ({ ...a, at: createdAt.toISOString() })),
    };
  }
}
