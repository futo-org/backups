export type SpeedTestStage = {
  connections: number;
  durationMs: number;
  warmupMs: number;
};

export type SpeedTestStageResult = {
  connections: number;
  openedConnections: number;
  bitsPerSecond: number;
  capped: boolean;
  samples: number[];
};

export type SpeedTestMeasurement = {
  rttMs: number | null;
  jitterMs: number | null;
  loadedRttMs: number | null;
  maxBitsPerSecond: number;
  stages: SpeedTestStageResult[];
};
