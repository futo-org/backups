import { LoggerRepository, MetricService } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import type { Gauge } from '@opentelemetry/api';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import type { DB } from 'src/schema/index.js';
import { terminal, type JobState } from 'src/schema/tables/import.table.js';
import { queueMode, workerNode } from './policy.js';

const states: JobState[] = [
  'queued',
  'preparing',
  'copying',
  'verifying',
  'billing',
  'access',
  'paused',
  'cleanup',
  ...terminal,
];
const fiveMinutes = 300_000;

@Injectable()
export class ImportMonitor {
  private gauges = new Map<string, Gauge>();
  private readonly events;
  private readonly bytes;
  private agents = new Map<string, number>();
  private readonly cluster = process.env.IMPORT_CLUSTER;
  private readonly nodes = process.env.IMPORT_NODES?.split(',').filter(Boolean) ?? [];
  private running = false;
  constructor(
    @InjectKysely() private db: Kysely<DB>,
    private log: LoggerRepository,
    private metrics: MetricService,
  ) {
    this.events = metrics.getCounter('restic_import_events_total', { description: 'Import operations by outcome' });
    this.bytes = metrics.getCounter('restic_import_verified_bytes_total', {
      description: 'Ciphertext bytes acknowledged after destination readback',
    });
  }
  event(event: string, fields: Record<string, unknown>, error = false) {
    const values = { component: 'restic-import', event, ...fields };
    this.events.add(1, { event });
    if (error) {
      this.log.error(values, 'Import operation failed');
    } else {
      this.log.info(values, 'Import operation');
    }
  }
  verified(bytes: number, node: string) {
    this.bytes.add(bytes, { agent: node });
  }
  private record(name: string, value: number, labels: Record<string, string> = {}) {
    let gauge = this.gauges.get(name);
    if (!gauge) {
      gauge = this.metrics.getGauge('restic_import_' + name, {
        description: 'Restic imports ' + name.replaceAll('_', ' '),
      });
      this.gauges.set(name, gauge);
    }
    gauge.record(value, labels);
  }
  private async heartbeat(node: string, cluster: string, drained = false) {
    const data = { node, cluster, seenAt: new Date(), drained };
    await this.db
      .insertInto('importHeartbeats')
      .values(data)
      .onConflict((c) => c.column('node').doUpdateSet(data))
      .execute();
  }
  async agent(node: string, cluster: string) {
    if (node === workerNode || (this.nodes.length > 0 && !this.nodes.includes(node))) {
      throw new Error('Unknown agent');
    }
    if ((this.agents.get(node) ?? 0) > Date.now() - 20_000) {
      return;
    }
    await this.heartbeat(node, cluster);
    this.agents.set(node, Date.now());
  }
  @Interval(15_000)
  async sample() {
    if (!this.cluster || this.running) {
      return;
    }
    this.running = true;
    try {
      const cluster = this.cluster;
      const now = Date.now();
      const mode = await queueMode(this.db);
      const paused = mode.paused || process.env.IMPORT_DRAIN === 'true';
      const jobs = await this.db
        .selectFrom('importJobs as j')
        .innerJoin('importScans as s', 's.id', 'j.scanId')
        .select(['j.state', 'j.progressAt', 'j.updatedAt', 'j.candidateId', 'j.transferred', 's.results'])
        .where('j.state', 'not in', terminal)
        .execute();
      const completed = await this.db
        .selectFrom('importJobs')
        .select(['state', (eb) => eb.fn.countAll().as('n')])
        .where('updatedAt', '>', new Date(now - 3_600_000))
        .where('state', 'in', terminal)
        .groupBy('state')
        .execute();
      const nodes = await this.db
        .selectFrom('importHeartbeats')
        .select(['node', 'seenAt'])
        .where('cluster', '=', cluster)
        .where('node', '!=', workerNode)
        .execute();
      const scans = await this.db
        .selectFrom('importScans')
        .select(['state', (eb) => eb.fn.countAll().as('n'), (eb) => eb.fn.min('createdAt').as('first')])
        .where('state', 'in', ['pending', 'scanning'])
        .groupBy('state')
        .execute();
      for (const state of states) {
        if (terminal.includes(state)) {
          this.record('outcomes_last_hour', Number(completed.find((c) => c.state === state)?.n ?? 0), { state });
          continue;
        }
        const matching = jobs.filter((j) => j.state === state);
        this.record('jobs', matching.length, { state });
        let since = now;
        for (const j of matching) {
          const last = state === 'copying' || state === 'cleanup' ? j.progressAt : j.updatedAt;
          since = Math.min(since, last.getTime());
        }
        this.record('oldest_seconds', (now - since) / 1000, { state });
      }
      for (const state of ['pending', 'scanning']) {
        const row = scans.find((s) => s.state === state);
        this.record('scans', Number(row?.n ?? 0), { state });
        this.record('oldest_seconds', (now - (row?.first?.getTime() ?? now)) / 1000, { state });
      }
      let remaining = 0;
      for (const job of jobs) {
        if (job.state !== 'cleanup') {
          const size = job.results.items.find((item) => item.id === job.candidateId)?.bytes ?? 0;
          remaining += Math.max(0, size - Number(job.transferred));
        }
      }
      this.record('remaining_bytes', remaining);
      let online = 0;
      for (const agent of this.nodes) {
        const last = nodes.find((n) => n.node === agent)?.seenAt.getTime() ?? 0;
        const live = Number(last >= now - fiveMinutes);
        this.record('agent_up', live, { agent });
        online += live;
      }
      this.record('agents_online', online);
      this.record('agents_expected', this.nodes.length);
      this.record('draining', Number(paused));
      this.record('emergency_stop', Number(!!mode.emergencyStopId));
      await this.heartbeat(workerNode, cluster, process.env.IMPORT_DRAIN === 'true');
      this.record('heartbeat_seconds', now / 1000);
    } catch {
      this.event('monitor_error', {}, true);
    } finally {
      this.running = false;
    }
  }
}
