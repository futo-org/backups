import { SpeedTestTrigger } from 'src/enum.js';
import { SpeedTestStage } from 'src/types/speedTest.js';

const STAGE_CONNECTIONS = [4, 8, 16, 32];
const MAX_STAGE_CONNECTIONS = 128;
const AUTOMATIC_MAX_BITS_PER_SECOND = 1_000_000_000;
const TURNAROUND_MS = 2000;

export const READY_LEASE_MS = 10_000;
export const SILENCE_LIMIT_MS = 10_000;
export const RUN_GRACE_MS = 8000;

type SpeedTestShape = { trigger: SpeedTestTrigger; connections: number };

export const speedTestStages = ({ trigger, connections }: SpeedTestShape): SpeedTestStage[] => {
  const own = Math.min(connections, MAX_STAGE_CONNECTIONS);
  const counts =
    trigger === SpeedTestTrigger.Automatic
      ? [own]
      : [...new Set([...STAGE_CONNECTIONS, own])].toSorted((a, b) => a - b);

  return counts.map((count, index) => ({
    connections: count,
    durationMs: index === 0 ? 6000 : 5000,
    warmupMs: index === 0 ? 2000 : 1000,
  }));
};

export const speedTestDurationMs = (shape: SpeedTestShape) =>
  speedTestStages(shape).reduce((total, { durationMs }) => total + durationMs, 0);

export const speedTestSlotMs = (shape: SpeedTestShape) => speedTestDurationMs(shape) + TURNAROUND_MS;

export const speedTestMaxBitsPerSecond = (trigger: SpeedTestTrigger, limit: number) =>
  trigger === SpeedTestTrigger.Automatic ? Math.min(limit, AUTOMATIC_MAX_BITS_PER_SECOND) : limit;
