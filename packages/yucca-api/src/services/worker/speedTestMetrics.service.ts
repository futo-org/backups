import { MS_PER_DAY } from '@common/server';
import { LoggerRepository, MetricService } from '@common/server/otel';
import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Attributes, Gauge } from '@opentelemetry/api';
import { SpeedTestDirection } from 'src/enum.js';
import { env } from 'src/env.js';
import { GeoIpRepository } from 'src/repositories/geoIp.repository.js';
import { SpeedTestRepository, SpeedTestResult } from 'src/repositories/speedTest.repository.js';
import { SeriesRecorder } from 'src/utils/seriesRecorder.js';

const DIRECTIONS = Object.values(SpeedTestDirection);
const TEST_RETENTION_DAYS = 2;

@Injectable()
export class SpeedTestMetricsService implements OnApplicationBootstrap {
  private readonly speed: Record<SpeedTestDirection, Gauge>;
  private readonly best: Record<SpeedTestDirection, Gauge>;
  private readonly latency: Gauge;
  private readonly jitter: Gauge;
  private readonly loadedLatency: Record<SpeedTestDirection, Gauge>;
  private readonly measuredAt: Gauge;
  private readonly queueLength: Gauge;
  private readonly series = new SeriesRecorder();

  constructor(
    private readonly logger: LoggerRepository,
    private readonly speedTests: SpeedTestRepository,
    private readonly geoIp: GeoIpRepository,
    metricService: MetricService,
  ) {
    this.speed = {
      upload: metricService.getGauge('speed_test_upload_bits_per_second', {
        description: 'Upload speed in the latest speed test of an installation, by connection count',
      }),
      download: metricService.getGauge('speed_test_download_bits_per_second', {
        description: 'Download speed in the latest speed test of an installation, by connection count',
      }),
    };
    this.best = {
      upload: metricService.getGauge('speed_test_best_upload_bits_per_second', {
        description: 'Fastest upload speed in the latest speed test of an installation',
      }),
      download: metricService.getGauge('speed_test_best_download_bits_per_second', {
        description: 'Fastest download speed in the latest speed test of an installation',
      }),
    };
    this.latency = metricService.getGauge('speed_test_latency_seconds', {
      description: 'Lowest round trip time in the latest speed test of an installation',
    });
    this.jitter = metricService.getGauge('speed_test_jitter_seconds', {
      description: 'Average change between round trip times in the latest speed test of an installation',
    });
    this.loadedLatency = {
      [SpeedTestDirection.Upload]: metricService.getGauge('speed_test_upload_latency_seconds', {
        description: 'Median round trip time while uploading in the latest speed test of an installation',
      }),
      [SpeedTestDirection.Download]: metricService.getGauge('speed_test_download_latency_seconds', {
        description: 'Median round trip time while downloading in the latest speed test of an installation',
      }),
    };
    this.measuredAt = metricService.getGauge('speed_test_measured_at_seconds', {
      description: 'When the latest speed test of an installation ran, in unix seconds',
    });
    this.queueLength = metricService.getGauge('speed_test_queue_length', {
      description: 'Speed tests waiting for their turn, by site and direction',
    });
  }

  async onApplicationBootstrap() {
    if (env.NODE_ENV === 'development') {
      await this.sync();
    }
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async syncQueue() {
    try {
      const queues = await this.speedTests.getQueueLengths(new Date());
      this.series.record(
        this.queueLength,
        queues.map(({ siteCode, direction, count }) => ({ value: count, attributes: { siteCode, direction } })),
      );
    } catch (error) {
      this.logger.error(error, 'Failed to measure the speed test queues; skipping');
    }
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async sync() {
    try {
      this.record(await this.speedTests.getLatestResults());
    } catch (error) {
      this.logger.error(error, 'Failed to read speed test results; skipping');
    }
  }

  @Cron(CronExpression.EVERY_HOUR)
  deleteOld() {
    const now = new Date();
    return this.speedTests.deleteFinished(new Date(now.getTime() - TEST_RETENTION_DAYS * MS_PER_DAY), now);
  }

  private record(results: SpeedTestResult[]) {
    for (const direction of DIRECTIONS) {
      const measured = results.flatMap((result) => {
        const measurement = result[direction];
        return measurement ? [{ ...measurement, attributes: this.attributesOf(result) }] : [];
      });

      this.series.record(
        this.speed[direction],
        measured.flatMap(({ stages, attributes }) =>
          stages.map(({ connections, bitsPerSecond }) => ({
            value: bitsPerSecond,
            attributes: { ...attributes, connections },
          })),
        ),
      );
      this.series.record(
        this.best[direction],
        measured.map(({ stages, attributes }) => ({
          value: Math.max(...stages.map(({ bitsPerSecond }) => bitsPerSecond)),
          attributes,
        })),
      );
      this.series.record(
        this.loadedLatency[direction],
        measured.flatMap(({ loadedRttMs, attributes }) => inSeconds(loadedRttMs, attributes)),
      );
    }

    const latencies = results.map((result) => ({ ...latencyOf(result), attributes: this.attributesOf(result) }));
    this.series.record(
      this.latency,
      latencies.flatMap(({ rttMs, attributes }) => inSeconds(rttMs, attributes)),
    );
    this.series.record(
      this.jitter,
      latencies.flatMap(({ jitterMs, attributes }) => inSeconds(jitterMs, attributes)),
    );

    this.series.record(
      this.measuredAt,
      results.map((result) => ({
        value: Math.floor(result.createdAt.getTime() / 1000),
        attributes: this.attributesOf(result),
      })),
    );
  }

  private attributesOf({ userId, connectionId, hostApp, hostVersion, os, trigger, ipAddress }: SpeedTestResult) {
    return {
      customerId: userId,
      connectionId: connectionId ?? 'none',
      hostApp: hostApp ?? 'unknown',
      hostVersion: hostVersion ?? 'unknown',
      os: os ?? 'unknown',
      trigger,
      ...this.geoIp.locate(ipAddress),
    };
  }
}

const latencyOf = ({ upload, download }: SpeedTestResult) => (upload.rttMs === null && download ? download : upload);

const inSeconds = (milliseconds: number | null, attributes: Attributes) =>
  milliseconds === null ? [] : [{ value: milliseconds / 1000, attributes }];
