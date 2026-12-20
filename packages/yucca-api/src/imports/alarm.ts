import { LoggerRepository, MetricService } from '@common/server/otel';
import { Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import type { DB } from 'src/schema/index.js';

@Injectable()
export class ImportAlarm implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer?: ReturnType<typeof setInterval>;
  private readonly held;
  private readonly activated;
  private reading = false;
  constructor(
    @InjectKysely() private db: Kysely<DB>,
    private logger: LoggerRepository,
    metrics: MetricService,
  ) {
    this.held = metrics.getGauge('restic_import_emergency_hold', {
      description: 'Emergency stop or recovery pause awaiting an explicit queue reopen',
    });
    this.activated = metrics.getGauge('restic_import_last_stop_seconds', {
      description: 'Unix time of the last emergency stop, including short interruptions',
    });
  }
  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      void this.sample();
    }, 10_000);
    this.timer.unref();
  }
  onApplicationShutdown() {
    clearInterval(this.timer);
  }
  async sample() {
    if (this.reading) {
      return;
    }
    this.reading = true;
    try {
      const stop = await this.db
        .selectFrom('importActions as s')
        .select([
          's.createdAt',
          (eb) =>
            eb
              .exists(
                eb
                  .selectFrom('importActions as r')
                  .select('r.id')
                  .where('r.action', '=', 'open')
                  .whereRef('r.createdAt', '>', 's.createdAt'),
              )
              .as('reopened'),
        ])
        .where('s.action', '=', 'stop')
        .orderBy('s.createdAt', 'desc')
        .limit(1)
        .executeTakeFirst();
      this.held.record(Number(!!stop && !stop.reopened));
      this.activated.record((stop?.createdAt.getTime() ?? 0) / 1000);
    } catch {
      this.logger.error(
        { component: 'restic-import', event: 'alarm_sample_error' },
        'Could not read import emergency status',
      );
    } finally {
      this.reading = false;
    }
  }
}
