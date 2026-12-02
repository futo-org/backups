import { Kysely, sql } from 'kysely';
import type { GatewayEvent } from '../src/events/events.gateway.js';
import { createPostgresDatabase, PostgresEventBus } from '../src/postgres.js';
import type { DB } from '../src/schema/index.js';
import { waitFor } from './testUtils.js';

const url = `postgres://${process.env.POSTGRES_USERNAME ?? 'postgres'}:${process.env.POSTGRES_PASSWORD ?? 'postgres'}@${
  process.env.POSTGRES_HOST ?? 'localhost'
}:${process.env.POSTGRES_PORT ?? 15_432}/${process.env.POSTGRES_DATABASE ?? 'yucca'}`;

const instances: Array<Kysely<DB>> = [];

const startInstance = async (reconcileIntervalMs?: number) => {
  const { dialect, events } = createPostgresDatabase(url);
  const db = new Kysely<DB>({ dialect });
  instances.push(db);

  const received: GatewayEvent[] = [];
  let reconciled = 0;
  await events.listen(
    {
      emit: (event) => received.push(event),
      reconcile: () => {
        reconciled++;
        return Promise.resolve();
      },
    },
    reconcileIntervalMs,
  );

  return { db, events, received, reconciled: () => reconciled };
};

const jobUpdate = (errors: string[]): GatewayEvent => ({
  type: 'JobUpdate',
  jobId: 'job-1',
  repositoryId: 'repository-1',
  job: { outcome: { errors } } as never,
});

const largeJobUpdate = () => jobUpdate(Array.from({ length: 400 }, (_, index) => `${index}: ${'é'.repeat(50)}`));

afterEach(async () => {
  await Promise.all(instances.splice(0).map((db) => db.destroy()));
});

describe(PostgresEventBus.name, () => {
  it('delivers an event to the other instances but not back to its publisher', async () => {
    const publisher = await startInstance();
    const subscriber = await startInstance();
    const event: GatewayEvent = { type: 'ScheduleDelete', scheduleId: 'schedule-1' };

    await publisher.events.publish(event);
    await waitFor(() => subscriber.received.length > 0, 5000);

    expect(subscriber.received).toEqual([event]);
    expect(publisher.received).toEqual([]);
  });

  it('delivers an event larger than a single notification intact', async () => {
    const publisher = await startInstance();
    const subscriber = await startInstance();
    const event = largeJobUpdate();
    expect(Buffer.byteLength(JSON.stringify(event))).toBeGreaterThan(8000);

    await publisher.events.publish(event);
    await waitFor(() => subscriber.received.length > 0, 5000);

    expect(subscriber.received).toEqual([event]);
  });

  it('keeps the order events were published in', async () => {
    const publisher = await startInstance();
    const subscriber = await startInstance();
    const events = [jobUpdate(['first']), largeJobUpdate(), jobUpdate(['third'])];

    await Promise.all(events.map((event) => publisher.events.publish(event)));
    await waitFor(() => subscriber.received.length === events.length, 5000);

    expect(subscriber.received).toEqual(events);
  });

  it('reconciles periodically so a notification that never went out is caught up', async () => {
    const subscriber = await startInstance(100);

    await waitFor(() => subscriber.reconciled() >= 2, 5000);
  });

  it('reconciles once the listener reconnects after losing its connection', async () => {
    const subscriber = await startInstance();

    await sql`
      SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE pid <> pg_backend_pid() AND query ILIKE 'listen%futo_backups_events%'
    `.execute(subscriber.db);

    await waitFor(() => subscriber.reconciled() > 0, 10_000);
  });
});
