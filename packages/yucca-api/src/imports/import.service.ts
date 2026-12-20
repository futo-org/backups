import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Kysely, sql, type Selectable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { randomUUID } from 'node:crypto';
import type { AuthDto } from 'src/dto/api/auth.dto.js';
import { TopologyRepository } from 'src/repositories/topology.repository.js';
import type { DB } from 'src/schema/index.js';
import { terminal, type ImportScanTable } from 'src/schema/tables/import.table.js';
import { ImportBilling, enabled } from './billing.js';
import { seal } from './credentials.js';
import type { ImportCredentialsDto, ImportsDto, ScanSourceDto } from './import.dto.js';
import { activeLifetime, draining, limitFor, requireWithinLimit } from './policy.js';

type Scan = Selectable<ImportScanTable>;
const future = (minutes: number) => new Date(Date.now() + minutes * 60_000);
export function selectCandidates(scan: Scan, selection: string[]) {
  if (scan.state !== 'complete' || !scan.sealed || scan.expiresAt <= new Date()) {
    throw new ConflictException('Scan the source again.');
  }
  const items = scan.results.items.filter((item) => selection.includes(item.id));
  if (
    items.length === 0 ||
    items.length !== selection.length ||
    items.some((c) => c.reason || !c.digest || !c.snapshots || c.count < 5 || !c.bytes)
  ) {
    throw new BadRequestException('Select valid restic repositories.');
  }
  if (items.some((c) => items.some((o) => c !== o && c.prefix.startsWith(o.prefix)))) {
    throw new BadRequestException('Select non-overlapping folders.');
  }
  return items;
}

@Injectable()
export class ImportService {
  constructor(
    @InjectKysely() private db: Kysely<DB>,
    private billing: ImportBilling,
    private topology: TopologyRepository,
  ) {}
  async account(auth: AuthDto) {
    if (!enabled(auth.features) || auth.connectionId || !process.env.IMPORT_CLUSTER) {
      throw new ForbiddenException('Imports are unavailable.');
    }
    const session = await this.db
      .selectFrom('sessions')
      .select('kind')
      .where('id', '=', auth.sessionId)
      .where('userId', '=', auth.id)
      .executeTakeFirst();
    if (session?.kind !== 'web') {
      throw new ForbiddenException();
    }
    return auth.id;
  }
  async list(userId: string): Promise<ImportsDto> {
    const scans = await this.db
      .selectFrom('importScans')
      .select(['id', 'bucket', 'prefix', 'provider', 'region', 'state', 'reason', 'expiresAt', 'results'])
      .where('userId', '=', userId)
      .where('state', '!=', 'expired')
      .orderBy('createdAt', 'desc')
      .limit(50)
      .execute();
    const jobs =
      scans.length > 0
        ? await this.db
            .selectFrom('importJobs')
            .select(['id', 'scanId', 'candidateId', 'state', 'reason', 'name', 'updatedAt', 'transferred'])
            .where(
              'scanId',
              'in',
              scans.map((s) => s.id),
            )
            .execute()
        : [];
    const { limitTB } = await limitFor(this.db, userId);
    return {
      limitTB,
      draining: await draining(this.db),
      scans: scans.map(({ results, ...s }) => ({
        ...s,
        expiresAt: s.expiresAt.toISOString(),
        partial: results.partial,
        items: results.items.map(({ digest: _, ...item }) => item),
        jobs: jobs
          .filter((j) => j.scanId === s.id)
          .map(({ scanId: _, ...j }) => ({
            ...j,
            transferred: Number(j.transferred),
            updatedAt: j.updatedAt.toISOString(),
          })),
      })),
    };
  }
  private async requireCapacity(db = this.db) {
    if (await draining(db)) {
      throw new ServiceUnavailableException('Imports are temporarily paused.');
    }
  }
  async scan(userId: string, input: ScanSourceDto) {
    await this.requireCapacity();
    const { provider, bucket, region, access, secret, token } = input;
    const prefix = input.prefix && !input.prefix.endsWith('/') ? input.prefix + '/' : input.prefix;
    if (
      prefix &&
      prefix
        .slice(0, -1)
        .split('/')
        .some((p) => !p || p === '..' || p === '.')
    ) {
      throw new BadRequestException('Invalid folder prefix');
    }
    const id = randomUUID();
    const sealed = seal(userId + id, { access, secret, token });
    return this.db.transaction().execute(async (tx) => {
      await sql`select pg_advisory_xact_lock(7544432)`.execute(tx);
      await this.requireCapacity(tx);
      await tx.selectFrom('users').select('id').where('id', '=', userId).forUpdate().executeTakeFirstOrThrow();
      const scans = tx.selectFrom('importScans').select('id').where('userId', '=', userId);
      const active = await scans
        .where('state', 'in', ['pending', 'scanning'])
        .where('expiresAt', '>', new Date())
        .executeTakeFirst();
      const recent = await scans.where('createdAt', '>', future(-30)).limit(10).execute();
      if (active || recent.length >= 10) {
        throw new ConflictException('Please wait before starting another scan.');
      }
      await tx
        .insertInto('importScans')
        .values({
          id,
          userId,
          bucket,
          region,
          provider,
          prefix,
          sealed,
          state: 'pending',
          results: { items: [], partial: false },
          reason: null,
          quote: null,
          expiresAt: future(30),
        })
        .execute();
      return { id };
    });
  }
  private async owned(userId: string, id: string) {
    const scan = await this.db
      .selectFrom('importScans')
      .selectAll()
      .where('userId', '=', userId)
      .where('id', '=', id)
      .executeTakeFirst();
    if (!scan) {
      throw new NotFoundException();
    }
    return scan;
  }
  async quote(userId: string, id: string, selection: string[]) {
    const items = selectCandidates(await this.owned(userId, id), selection);
    await requireWithinLimit(this.db, userId, items);
    const site = this.topology.getSite();
    const cluster = this.topology.getActiveCluster(site).code;
    if (cluster !== process.env.IMPORT_CLUSTER) {
      throw new ServiceUnavailableException('No import destination available.');
    }
    const price = await this.billing.price(userId, items);
    const billingReady = await this.billing.check(userId);
    const quote = { ...price, id: randomUUID(), selection, cluster, site: site.code, expires: future(10).getTime() };
    const updated = await this.db
      .updateTable('importScans')
      .set({ quote })
      .where('id', '=', id)
      .where('state', '=', 'complete')
      .executeTakeFirst();
    if (!updated.numUpdatedRows) {
      throw new ConflictException();
    }
    return { ...price, id: quote.id, expires: quote.expires, site: site.display_name, billingReady };
  }
  async start(userId: string, id: string, quoteId: string) {
    const s = await this.owned(userId, id);
    const q = s.quote;
    if (!q || q.id !== quoteId) {
      throw new ConflictException('Review the import again.');
    }
    if (s.state === 'submitted') {
      return { id };
    }
    await this.requireCapacity();
    const items = selectCandidates(s, q.selection);
    if (!(await this.billing.check(userId))) {
      throw new ForbiddenException('Verify your billing information before importing.');
    }
    const price = await this.billing.price(userId, items);
    if (
      q.cluster !== process.env.IMPORT_CLUSTER ||
      this.topology.getActiveCluster(this.topology.getSite(q.site)).code !== q.cluster ||
      price.rate !== q.rate ||
      price.currency !== q.currency ||
      price.amount !== q.amount
    ) {
      throw new ConflictException('The estimate has changed. Review again.');
    }
    return this.db.transaction().execute(async (tx) => {
      await sql`select pg_advisory_xact_lock(7544432)`.execute(tx);
      await this.requireCapacity(tx);
      await tx.selectFrom('users').select('id').where('id', '=', userId).forUpdate().executeTakeFirstOrThrow();
      const current = await tx
        .selectFrom('importScans')
        .selectAll()
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (current.quote?.id !== quoteId) {
        throw new ConflictException();
      }
      if (current.state === 'submitted') {
        return { id };
      }
      if (q.expires <= Date.now()) {
        throw new ConflictException('Review the import again.');
      }
      await requireWithinLimit(tx, userId, selectCandidates(current, q.selection));
      const active = await tx
        .selectFrom('importJobs as j')
        .innerJoin('importScans as s', 's.id', 'j.scanId')
        .select('j.id')
        .where('s.userId', '=', userId)
        .where('j.state', 'not in', terminal)
        .executeTakeFirst();
      if (active) {
        throw new ConflictException('Finish your current import first.');
      }
      await tx
        .insertInto('importJobs')
        .values(
          items.map((c) => ({
            scanId: id,
            candidateId: c.id,
            name: (c.prefix.slice(0, -1).split('/').at(-1) || s.bucket).slice(0, 255),
            state: 'queued' as const,
          })),
        )
        .execute();
      await tx
        .updateTable('importScans')
        .set({ state: 'submitted', expiresAt: new Date(Date.now() + activeLifetime) })
        .where('id', '=', id)
        .execute();
      return { id };
    });
  }
  async resume(userId: string, id: string, keys?: ImportCredentialsDto) {
    await this.requireCapacity();
    const s = await this.owned(userId, id);
    if (s.state !== 'submitted' || s.expiresAt <= new Date() || !s.sealed) {
      throw new ConflictException();
    }
    if (!(await this.billing.check(userId))) {
      throw new ForbiddenException('Update your billing information.');
    }
    await this.db.transaction().execute(async (tx) => {
      const changed = await tx
        .updateTable('importJobs')
        .set({ state: 'queued', leaseUntil: null, reason: null, attempts: 0, updatedAt: new Date(), notifiedAt: null })
        .where('scanId', '=', id)
        .where('state', 'in', keys ? ['access', 'billing'] : ['billing'])
        .executeTakeFirst();
      if (!changed.numUpdatedRows) {
        throw new ConflictException('No paused import to resume.');
      }
      await tx
        .updateTable('importScans')
        .set({ expiresAt: new Date(Date.now() + activeLifetime), ...(keys && { sealed: seal(userId + id, keys) }) })
        .where('id', '=', id)
        .execute();
    });
    return { id };
  }
  async cancel(userId: string, id: string) {
    const result = await this.db
      .updateTable('importJobs')
      .set({
        state: 'cleanup',
        progressAt: new Date(),
        reason: 'cancelled',
        updatedAt: new Date(),
        lease: null,
        notifiedAt: null,
      })
      .where('id', '=', id)
      .where('scanId', 'in', this.db.selectFrom('importScans').select('id').where('userId', '=', userId))
      .where('state', 'not in', [...terminal, 'cleanup'])
      .executeTakeFirst();
    if (!result.numUpdatedRows) {
      throw new NotFoundException();
    }
    return { id };
  }
}
