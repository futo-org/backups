import type { SpeedTestReason } from '$lib/fetch-client';
import {
  announceSpeedTest,
  describeQueuePosition,
  describeQueueWait,
  describeSpeedTestProblem,
  formatFastestSpeed,
  formatLatency,
  formatLoadedLatency,
  formatMeasuredSpeed,
  getLatestResult,
  getSpeedTestImageName,
  isSpeedTestShareable,
} from '$lib/utils/speedTest';
import { setLocale } from '@immich/ui';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  speedTest,
  speedTestMeasurement,
  speedTestResult,
} from '../../test-mocks/speed-test';

beforeEach(() => {
  setLocale('en-GB');
});

describe('formatMeasuredSpeed', () => {
  it.each([
    [0, '0.0 Mbps'],
    [3_240_000, '3.2 Mbps'],
    [5_000_000, '5.0 Mbps'],
    [9_940_000, '9.9 Mbps'],
    [9_960_000, '10 Mbps'],
    [12_400_000, '12 Mbps'],
    [938_400_000, '938 Mbps'],
    [999_400_000, '999 Mbps'],
    [999_600_000, '1.0 Gbps'],
    [1_240_000_000, '1.2 Gbps'],
    [9_960_000_000, '10 Gbps'],
  ])('shows %d bits per second as %s', (bitsPerSecond, expected) => {
    expect(formatMeasuredSpeed(bitsPerSecond)).toBe(expected);
  });

  it('uses the decimal separator of the language', () => {
    setLocale('de-DE');

    expect(formatMeasuredSpeed(3_240_000)).toBe('3,2 Mbps');
  });
});

const measured = (rttMs: number | null, jitterMs: number | null) => ({
  ...speedTestMeasurement({ 16: 1 }),
  rttMs,
  jitterMs,
});

describe('formatLatency', () => {
  it.each([
    [measured(23.4, 1.44), measured(50, 9), 'Latency 23 ms, jitter 1.4 ms'],
    [measured(9.96, 0), null, 'Latency 10 ms, jitter 0.0 ms'],
    [measured(612, null), null, 'Latency 612 ms'],
    [measured(null, null), measured(50, 9), 'Latency 50 ms, jitter 9.0 ms'],
    [measured(null, null), measured(null, null), undefined],
    [measured(null, null), null, undefined],
  ])('takes the upload unless it has none (%#)', (upload, download, text) => {
    expect(formatLatency(speedTestResult({ upload, download }))).toBe(text);
  });
});

const loaded = (loadedRttMs: number | null) => ({
  ...speedTestMeasurement({ 16: 1 }),
  loadedRttMs,
});

describe('formatLoadedLatency', () => {
  it.each([
    [
      loaded(85.2),
      loaded(9.96),
      'Latency 85 ms while uploading, 10 ms while downloading',
    ],
    [loaded(1240.4), null, 'Latency 1,240 ms while uploading'],
    [loaded(85.2), loaded(null), 'Latency 85 ms while uploading'],
    [loaded(null), loaded(4.04), 'Latency 4.0 ms while downloading'],
    [loaded(null), loaded(null), undefined],
    [loaded(null), null, undefined],
  ])('names each direction that has one (%#)', (upload, download, text) => {
    expect(formatLoadedLatency(speedTestResult({ upload, download }))).toBe(
      text,
    );
  });
});

describe('formatFastestSpeed', () => {
  it('is the fastest of all connection counts', () => {
    expect(
      formatFastestSpeed(
        speedTestMeasurement({ 4: 412e6, 16: 938e6, 32: 926e6 }),
      ),
    ).toBe('938 Mbps');
  });

  it.each([
    [10_000_000_000, 9_700_000_000, '10+ Gbps'],
    [1_000_000_000, 961_000_000, '1+ Gbps'],
    [2_500_000_000, 2_400_000_000, '2.5+ Gbps'],
    [100_000_000, 97_000_000, '100+ Mbps'],
  ])(
    'shows the limit of %d instead of a measured %d',
    (maxBitsPerSecond, bitsPerSecond, expected) => {
      expect(
        formatFastestSpeed(
          speedTestMeasurement(
            { 16: bitsPerSecond },
            { maxBitsPerSecond, cappedAt: 16 },
          ),
        ),
      ).toBe(expected);
    },
  );

  it('is missing when nothing was measured', () => {
    expect(formatFastestSpeed(speedTestMeasurement({}))).toBeUndefined();
  });
});

describe('the queue', () => {
  it.each([
    [1, 'You are next in line.'],
    [3, 'You are number 3 in line.'],
    [null, undefined],
  ])('describes position %s', (position, expected) => {
    expect(describeQueuePosition(speedTest({ position }))).toBe(expected);
  });

  it.each([
    [0, 'Your turn is less than a minute away.'],
    [59, 'Your turn is less than a minute away.'],
    [70, 'Your turn is about 1 minute away.'],
    [140, 'Your turn is about 2 minutes away.'],
    [null, undefined],
  ])('describes a wait of %s seconds', (estimatedWaitSeconds, expected) => {
    expect(describeQueueWait(speedTest({ estimatedWaitSeconds }))).toBe(
      expected,
    );
  });
});

describe('describeSpeedTestProblem', () => {
  it.each<[SpeedTestReason, RegExp]>([
    ['already_queued', /already waiting or running for your account/],
    ['cooldown', /a moment ago/],
    ['queue_full', /Too many people/],
    ['not_needed', /can't run speed tests right now/],
    ['unavailable', /can't run speed tests right now/],
    ['not_allowed', /refused the test/],
    ['expired', /lost its place in line/],
    ['network', /Check your network/],
    ['update_needed', /too old to run speed tests/],
    ['crashed', /stopped unexpectedly/],
    ['backup_started', /because a backup started/],
    ['restore_started', /because a restore started/],
    ['shut_down', /because the server shut down/],
    ['unknown', /stopped unexpectedly/],
  ])('explains %s', (reason, expected) => {
    expect(
      describeSpeedTestProblem({ reason, retryAfterSeconds: null }),
    ).toMatch(expected);
  });

  it.each([
    [30, 'Try again in less than a minute.'],
    [60, 'Try again in about 1 minute.'],
    [170, 'Try again in about 3 minutes.'],
  ])(
    'says how long to wait after %d seconds',
    (retryAfterSeconds, expected) => {
      expect(
        describeSpeedTestProblem({ reason: 'cooldown', retryAfterSeconds }),
      ).toContain(expected);
    },
  );

  it('has nothing to explain when the user cancelled', () => {
    expect(
      describeSpeedTestProblem({ reason: null, retryAfterSeconds: null }),
    ).toBeUndefined();
  });
});

const announceSpeed = (bitsPerSecond: number) =>
  announceSpeedTest(
    speedTest({
      state: 'running',
      direction: 'upload',
      live: {
        connections: 4,
        bitsPerSecond,
        elapsedMs: 500,
        totalMs: 21_000,
      },
    }),
  );

describe('announceSpeedTest', () => {
  it('says the same while only the live speed changes', () => {
    expect(announceSpeed(400_000_000)).toBe('Testing your upload');
    expect(announceSpeed(500_000_000)).toBe(announceSpeed(400_000_000));
  });

  it('gives the speeds at the end', () => {
    expect(
      announceSpeedTest(
        speedTest({
          state: 'finished',
          upload: speedTestMeasurement({ 16: 938e6 }),
          download: speedTestMeasurement({ 16: 1.24e9 }),
        }),
      ),
    ).toBe('The speed test finished. Upload 938 Mbps, download 1.2 Gbps.');
  });

  it('gives the reason when it was stopped', () => {
    expect(
      announceSpeedTest(
        speedTest({ state: 'cancelled', reason: 'backup_started' }),
      ),
    ).toBe('The test was stopped because a backup started.');
    expect(announceSpeedTest(speedTest({ state: 'cancelled' }))).toBe(
      'The speed test was cancelled.',
    );
  });
});

describe('results', () => {
  it('finds the newest, including one the list does not have yet', () => {
    const older = speedTestResult({ id: 'older' });
    const newer = speedTestResult({
      id: 'newer',
      createdAt: '2026-12-23T10:00:00.000Z',
    });

    expect(getLatestResult(null, [older, newer])?.id).toBe('newer');
    expect(getLatestResult(speedTest({ result: newer }), [older])?.id).toBe(
      'newer',
    );
    expect(getLatestResult(speedTest({ result: older }), [newer])?.id).toBe(
      'newer',
    );
    expect(getLatestResult(undefined, undefined)).toBeUndefined();
  });

  it('can only share a manual test of both directions', () => {
    expect(isSpeedTestShareable(speedTestResult())).toBe(true);
    expect(isSpeedTestShareable(speedTestResult({ download: null }))).toBe(
      false,
    );
    expect(
      isSpeedTestShareable(speedTestResult({ trigger: 'automatic' })),
    ).toBe(false);
  });

  it('names the image after its date and style', () => {
    expect(getSpeedTestImageName(speedTestResult(), 'light')).toBe(
      'futo-backups-speed-test-2026-12-22-light.png',
    );
  });
});
