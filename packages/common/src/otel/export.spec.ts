import { metrics } from '@opentelemetry/api';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SERIES_COUNT = 2500;

describe('metric export', () => {
  let server: Server;
  let exported = '';

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        if (request.url === '/metrics') {
          exported += Buffer.concat(chunks).toString('latin1');
        }
        response.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.OTEL_METRICS = `${url}/metrics`;
    process.env.OTEL_TRACING = `${url}/traces`;
    process.env.OTEL_LOGGING = `${url}/logs`;
    process.env.OTEL_METRICS_EXPORT_INTERVAL = '60000';
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('exports every series recorded within one export interval', { timeout: 30_000 }, async () => {
    const { shutdownOtel } = await import('./index.js');
    const gauge = metrics.getMeter('test').createGauge('series_count');

    for (let index = 0; index < SERIES_COUNT; index++) {
      gauge.record(index, { seriesId: `series-${index.toString().padStart(4, '0')}` });
    }
    await shutdownOtel();

    expect(new Set(exported.match(/series-\d{4}/g)).size).toBe(SERIES_COUNT);
    expect(exported).not.toContain('otel.metric.overflow');
  });
});
