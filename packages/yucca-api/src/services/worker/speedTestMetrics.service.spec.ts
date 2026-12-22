import { SpeedTestDirection, SpeedTestTrigger } from 'src/enum.js';
import { Origin } from 'src/repositories/geoIp.repository.js';
import { SpeedTestResult } from 'src/repositories/speedTest.repository.js';
import { SpeedTestMetricsService } from 'src/services/worker/speedTestMetrics.service.js';
import { SpeedTestMeasurement } from 'src/types/speedTest.js';
import { Mocks, newMocks } from '../../../test/mocks.js';

const measurement = (speeds: Record<number, number>): SpeedTestMeasurement => ({
  rttMs: 20,
  jitterMs: 1.5,
  loadedRttMs: 80,
  maxBitsPerSecond: 10_000_000_000,
  stages: Object.entries(speeds).map(([connections, bitsPerSecond]) => ({
    connections: Number(connections),
    openedConnections: Number(connections),
    bitsPerSecond,
    capped: false,
    samples: [],
  })),
});

const result: SpeedTestResult = {
  id: 'test-1',
  userId: 'user-1',
  connectionId: 'connection-1',
  siteCode: 'local',
  trigger: SpeedTestTrigger.Manual,
  connections: 16,
  hostApp: 'immich',
  hostVersion: '2.4.0',
  sdkVersion: '1.40.0',
  os: 'linux',
  ipAddress: '203.0.113.7',
  upload: measurement({ 4: 60, 16: 90 }),
  download: null,
  createdAt: new Date('2026-12-22T10:00:00Z'),
};

const ORIGINS: Record<string, Origin> = {
  '203.0.113.7': { country: 'DE', asn: 'AS64496', asOrg: 'Example Transit' },
  none: { country: 'unknown', asn: 'unknown', asOrg: 'unknown' },
};

const attributes = {
  customerId: 'user-1',
  connectionId: 'connection-1',
  hostApp: 'immich',
  hostVersion: '2.4.0',
  os: 'linux',
  trigger: 'manual',
  country: 'DE',
  asn: 'AS64496',
  asOrg: 'Example Transit',
};

describe(SpeedTestMetricsService.name, () => {
  let sut: SpeedTestMetricsService;
  let mocks: Mocks;
  let recorded: [string, number, object][];

  beforeEach(() => {
    mocks = newMocks();
    recorded = [];
    mocks.metrics.getGauge.mockImplementation((name: string) => ({
      record: (value: number, labels: object) => recorded.push([name, value, labels]),
    }));
    mocks.geoIp.locate.mockImplementation((ipAddress) => ORIGINS[ipAddress ?? 'none']);
    sut = new SpeedTestMetricsService(
      mocks.logger as never,
      mocks.speedTest as never,
      mocks.geoIp as never,
      mocks.metrics as never,
    );
  });

  it('reports the latest result by connection count, with the best speed and its date', async () => {
    mocks.speedTest.getLatestResults.mockResolvedValue([result]);

    await sut.sync();

    expect(recorded).toEqual([
      ['speed_test_upload_bits_per_second', 60, { ...attributes, connections: 4 }],
      ['speed_test_upload_bits_per_second', 90, { ...attributes, connections: 16 }],
      ['speed_test_best_upload_bits_per_second', 90, attributes],
      ['speed_test_upload_latency_seconds', 0.08, attributes],
      ['speed_test_latency_seconds', 0.02, attributes],
      ['speed_test_jitter_seconds', 0.0015, attributes],
      ['speed_test_measured_at_seconds', 1_797_933_600, attributes],
    ]);
  });

  it('reports where a test came from, but never the address', async () => {
    mocks.speedTest.getLatestResults.mockResolvedValue([result, { ...result, userId: 'user-2', ipAddress: null }]);

    await sut.sync();

    const best = recorded.filter(([name]) => name === 'speed_test_best_upload_bits_per_second');
    expect(best.map((series) => series[2])).toEqual([
      attributes,
      { ...attributes, customerId: 'user-2', country: 'unknown', asn: 'unknown', asOrg: 'unknown' },
    ]);
    expect(JSON.stringify(recorded)).not.toContain('203.0.113.7');
  });

  const latencyIn = async (latest: SpeedTestResult) => {
    mocks.speedTest.getLatestResults.mockResolvedValue([latest]);
    await sut.sync();
    return recorded.filter(([name]) => /latency|jitter/.test(name)).map(([name, value]) => [name, value]);
  };

  it('takes the latency from the download when the upload has none', async () => {
    const upload = { ...result.upload, rttMs: null, jitterMs: null };
    const download = { ...result.upload, rttMs: 30, jitterMs: 0, loadedRttMs: 45 };

    await expect(latencyIn({ ...result, upload, download })).resolves.toEqual([
      ['speed_test_upload_latency_seconds', 0.08],
      ['speed_test_download_latency_seconds', 0.045],
      ['speed_test_latency_seconds', 0.03],
      ['speed_test_jitter_seconds', 0],
    ]);
  });

  it('leaves out a latency that was not measured', async () => {
    const upload = { ...result.upload, rttMs: null, jitterMs: null, loadedRttMs: null };

    await expect(latencyIn({ ...result, upload })).resolves.toEqual([]);
  });

  it('clears the series of a client version that was replaced', async () => {
    mocks.speedTest.getLatestResults.mockResolvedValueOnce([result]);
    await sut.sync();
    recorded = [];
    mocks.speedTest.getLatestResults.mockResolvedValueOnce([{ ...result, hostVersion: '2.5.0' }]);

    await sut.sync();

    const best = recorded.filter(([name]) => name === 'speed_test_best_upload_bits_per_second');
    expect(best).toEqual([
      ['speed_test_best_upload_bits_per_second', 90, { ...attributes, hostVersion: '2.5.0' }],
      ['speed_test_best_upload_bits_per_second', 0, attributes],
    ]);

    recorded = [];
    mocks.speedTest.getLatestResults.mockResolvedValueOnce([{ ...result, hostVersion: '2.5.0' }]);
    await sut.sync();
    expect(JSON.stringify(recorded)).not.toContain('2.4.0');
  });

  it('reports a queue as empty once nobody waits in it', async () => {
    const queue = { siteCode: 'local', direction: SpeedTestDirection.Upload, count: 3 };
    mocks.speedTest.getQueueLengths.mockResolvedValueOnce([queue]).mockResolvedValueOnce([]);

    await sut.syncQueue();
    await sut.syncQueue();

    const labels = { siteCode: 'local', direction: 'upload' };
    expect(recorded).toEqual([
      ['speed_test_queue_length', 3, labels],
      ['speed_test_queue_length', 0, labels],
    ]);
  });

  it('keeps going when the database is away', async () => {
    mocks.speedTest.getLatestResults.mockRejectedValue(new Error('gone'));
    mocks.speedTest.getQueueLengths.mockRejectedValue(new Error('gone'));

    await expect(sut.sync()).resolves.toBeUndefined();
    await expect(sut.syncQueue()).resolves.toBeUndefined();
  });
});
