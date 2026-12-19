import { createPostgres } from '@immich/sql-tools';
import { PostgresJSDialect } from 'kysely-postgres-js';
import { randomUUID } from 'node:crypto';
import type { Sql } from 'postgres';
import { CLUSTER_RECONCILE_INTERVAL_MS } from './const.js';
import type { GatewayEvent } from './events/events.gateway.js';
import { LoggingRepository } from './repositories/logging.repository.js';

const CHANNEL = 'futo_backups_events';
// NOTIFY rejects payloads of 8000 bytes or more
const MAX_NOTIFY_BYTES = 7900;
const CHUNK_LENGTH = 7000;
const PARTIAL_TTL_MS = 60_000;

type Chunk = { origin: string; id: string; part: number; parts: number; data: string };
type Envelope = { origin: string; event: GatewayEvent } | Chunk;

export type ClusterEventSink = {
  emit(event: GatewayEvent): void;
  reconcile(): Promise<void>;
};

export class PostgresEventBus {
  private readonly origin = randomUUID();
  private readonly logger = LoggingRepository.create(PostgresEventBus.name);
  private readonly partials = new Map<string, { chunks: string[]; received: number; expiresAt: number }>();
  private publishing: Promise<void> = Promise.resolve();
  private reconciling?: NodeJS.Timeout;

  constructor(private readonly sql: Sql) {}

  publish(event: GatewayEvent): Promise<void> {
    this.publishing = this.publishing
      .then(() => this.send(event))
      .catch((error: unknown) => this.logger.warn(`Failed to publish ${event.type} to the other instances`, error));

    return this.publishing;
  }

  async listen(sink: ClusterEventSink, reconcileIntervalMs = CLUSTER_RECONCILE_INTERVAL_MS) {
    let subscribed = false;

    // a notification that failed to publish is gone, so replicas also resync on a timer to bound how stale they get
    clearInterval(this.reconciling);
    this.reconciling = setInterval(() => this.reconcile(sink), reconcileIntervalMs);
    this.reconciling.unref();

    await this.sql.listen(
      CHANNEL,
      (payload) => this.receive(payload, sink),
      () => {
        // notifications sent while the listener was reconnecting are gone for good
        if (subscribed) {
          this.reconcile(sink);
        }
        subscribed = true;
      },
    );
  }

  private async send(event: GatewayEvent) {
    const payload = JSON.stringify({ origin: this.origin, event });
    if (Buffer.byteLength(payload) <= MAX_NOTIFY_BYTES) {
      await this.sql`SELECT pg_notify(${CHANNEL}, ${payload})`;
      return;
    }

    const data = Buffer.from(JSON.stringify(event)).toString('base64');
    const id = randomUUID();
    const parts = Math.ceil(data.length / CHUNK_LENGTH);

    await this.sql.begin(async (tx) => {
      for (let part = 0; part < parts; part++) {
        const chunk: Chunk = {
          origin: this.origin,
          id,
          part,
          parts,
          data: data.slice(part * CHUNK_LENGTH, (part + 1) * CHUNK_LENGTH),
        };
        await tx.unsafe('SELECT pg_notify($1, $2)', [CHANNEL, JSON.stringify(chunk)]);
      }
    });
  }

  private reconcile(sink: ClusterEventSink) {
    sink.reconcile().catch((error: unknown) => this.logger.warn('Failed to reconcile with the other instances', error));
  }

  private receive(payload: string, sink: ClusterEventSink) {
    try {
      const envelope = JSON.parse(payload) as Envelope;
      if (envelope.origin === this.origin) {
        return;
      }

      const event = 'event' in envelope ? envelope.event : this.assemble(envelope);
      if (event) {
        sink.emit(event);
      }
    } catch (error) {
      this.logger.warn('Dropped an unreadable event from another instance', error);
    }
  }

  private assemble({ id, part, parts, data }: Chunk): GatewayEvent | undefined {
    const now = Date.now();
    for (const [key, { expiresAt }] of this.partials) {
      if (expiresAt < now) {
        this.partials.delete(key);
      }
    }

    const partial = this.partials.get(id) ?? { chunks: [], received: 0, expiresAt: now + PARTIAL_TTL_MS };
    if (partial.chunks[part] === undefined) {
      partial.chunks[part] = data;
      partial.received++;
    }

    if (partial.received < parts) {
      this.partials.set(id, partial);
      return;
    }

    this.partials.delete(id);

    return JSON.parse(Buffer.from(partial.chunks.join(''), 'base64').toString()) as GatewayEvent;
  }
}

export function createPostgresDatabase(url: string) {
  const sql = createPostgres({ connection: { connectionType: 'url', url } });

  return { dialect: new PostgresJSDialect({ postgres: sql }), events: new PostgresEventBus(sql) };
}
