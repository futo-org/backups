import type {
  SpeedTestDto,
  SpeedTestMeasurementDto,
  SpeedTestResultDto,
  SpeedTestStatusResponseDto,
} from '$lib/fetch-client';

export const speedTestMeasurement = (
  speeds: Record<number, number>,
  {
    maxBitsPerSecond = 10_000_000_000,
    cappedAt,
  }: { maxBitsPerSecond?: number; cappedAt?: number } = {},
): SpeedTestMeasurementDto => ({
  rttMs: 23.4,
  jitterMs: 1.4,
  loadedRttMs: 85.2,
  maxBitsPerSecond,
  stages: Object.entries(speeds).map(([connections, bitsPerSecond]) => ({
    connections: Number(connections),
    openedConnections: Number(connections),
    bitsPerSecond,
    capped: Number(connections) === cappedAt,
    samples: [bitsPerSecond],
  })),
});

export const speedTestResult = (
  overrides: Partial<SpeedTestResultDto> = {},
): SpeedTestResultDto => ({
  id: 'result-1',
  createdAt: '2026-12-22T10:00:00.000Z',
  trigger: 'manual',
  siteCode: 'htz-fsn1',
  connectionId: null,
  connections: 16,
  hostApp: 'immich',
  hostVersion: '2.4.0',
  sdkVersion: '1.47.0',
  os: 'linux',
  upload: speedTestMeasurement({ 4: 412_000_000, 16: 938_000_000 }),
  download: speedTestMeasurement({ 4: 941_000_000, 16: 939_000_000 }),
  ...overrides,
});

export const speedTest = (
  overrides: Partial<SpeedTestDto> = {},
): SpeedTestDto => ({
  id: 'test-1',
  state: 'starting',
  direction: null,
  position: null,
  estimatedWaitSeconds: null,
  live: null,
  upload: null,
  download: null,
  result: null,
  reason: null,
  message: null,
  retryAfterSeconds: null,
  ...overrides,
});

export const speedTestStatus = (
  overrides: Partial<SpeedTestStatusResponseDto> = {},
): SpeedTestStatusResponseDto => ({
  available: true,
  blockedBy: null,
  connections: 16,
  test: null,
  ...overrides,
});
