import { SpeedTestTrigger } from 'src/enum.js';
import { speedTestDurationMs, speedTestMaxBitsPerSecond, speedTestStages } from 'src/utils/speedTest.js';

const { Automatic, Manual } = SpeedTestTrigger;

describe('speed test stages', () => {
  it.each([
    [16, [4, 8, 16, 32]],
    [1, [1, 4, 8, 16, 32]],
    [24, [4, 8, 16, 24, 32]],
    [128, [4, 8, 16, 32, 128]],
    [500, [4, 8, 16, 32, 128]],
  ])('covers the usual counts and a setting of %i, lowest first', (connections, expected) => {
    expect(speedTestStages({ trigger: Manual, connections }).map((stage) => stage.connections)).toEqual(expected);
  });

  it('gives the first stage longer to ramp up', () => {
    expect(speedTestStages({ trigger: Manual, connections: 16 }).slice(0, 2)).toEqual([
      { connections: 4, durationMs: 6000, warmupMs: 2000 },
      { connections: 8, durationMs: 5000, warmupMs: 1000 },
    ]);
  });

  it('takes 21 seconds for four stages, 26 for five and 6 for an automatic test', () => {
    expect(speedTestDurationMs({ trigger: Manual, connections: 16 })).toBe(21_000);
    expect(speedTestDurationMs({ trigger: Manual, connections: 24 })).toBe(26_000);
    expect(speedTestDurationMs({ trigger: Automatic, connections: 24 })).toBe(6000);
  });

  it('holds automatic tests to 1 Gbit/s without raising a lower limit', () => {
    expect(speedTestMaxBitsPerSecond(Manual, 10_000_000_000)).toBe(10_000_000_000);
    expect(speedTestMaxBitsPerSecond(Automatic, 10_000_000_000)).toBe(1_000_000_000);
    expect(speedTestMaxBitsPerSecond(Automatic, 50_000_000)).toBe(50_000_000);
  });
});
