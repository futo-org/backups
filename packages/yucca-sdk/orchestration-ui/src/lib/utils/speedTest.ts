import type {
  SpeedTestBlocker,
  SpeedTestDto,
  SpeedTestResultDto,
  SpeedTestStageDto,
  SpeedTestStagesDto,
} from '$lib/fetch-client';
import { getLocale } from '@immich/ui';
import { gPlural, gt } from 'svelte-i18n-lingui';

const BITS_PER_MEGABIT = 1_000_000;
const MEGABITS_PER_GIGABIT = 1000;

const toUnit = (bitsPerSecond: number) => {
  const megabits = bitsPerSecond / BITS_PER_MEGABIT;
  return Math.round(megabits) >= MEGABITS_PER_GIGABIT
    ? { value: megabits / MEGABITS_PER_GIGABIT, isGigabit: true }
    : { value: megabits, isGigabit: false };
};

const formatShortNumber = (value: number, isPadded = true) => {
  const digits = Math.round(value * 10) < 100 ? 1 : 0;
  return new Intl.NumberFormat(getLocale(), {
    minimumFractionDigits: isPadded ? digits : 0,
    maximumFractionDigits: digits,
  }).format(value);
};

const formatConnectionSpeed = (bitsPerSecond: number, isLimit: boolean) => {
  const { value, isGigabit } = toUnit(bitsPerSecond);
  const number = formatShortNumber(value, !isLimit);
  const speed = isLimit ? `${number}+` : number;

  return isGigabit
    ? gt({
        message: '{speed} Gbps',
        comment: 'Speed in gigabits per second, for example 1.2 Gbps',
        values: { speed },
      })
    : gt({
        message: '{speed} Mbps',
        comment: 'Speed in megabits per second, for example 120 Mbps',
        values: { speed },
      });
};

export const formatMeasuredSpeed = (bitsPerSecond: number) =>
  formatConnectionSpeed(bitsPerSecond, false);

export const formatStageSpeed = (
  { capped, bitsPerSecond }: SpeedTestStageDto,
  maxBitsPerSecond: number,
) =>
  capped
    ? formatConnectionSpeed(maxBitsPerSecond, true)
    : formatConnectionSpeed(bitsPerSecond, false);

export const getFastestStage = (
  stages: SpeedTestStageDto[],
): SpeedTestStageDto | undefined =>
  stages.toSorted((a, b) => b.bitsPerSecond - a.bitsPerSecond)[0];

export const formatFastestSpeed = ({
  stages,
  maxBitsPerSecond,
}: SpeedTestStagesDto) => {
  const fastest = getFastestStage(stages);
  return fastest && formatStageSpeed(fastest, maxBitsPerSecond);
};

export const formatLatency = ({ upload, download }: SpeedTestResultDto) => {
  const { rttMs, jitterMs } =
    upload.rttMs === null && download ? download : upload;
  if (rttMs === null) {
    return;
  }

  const latency = formatShortNumber(rttMs);
  return jitterMs === null
    ? gt({
        message: 'Latency {latency} ms',
        comment: 'Round trip time in milliseconds, for example 23 ms',
        values: { latency },
      })
    : gt({
        message: 'Latency {latency} ms, jitter {jitter} ms',
        comment:
          'Round trip time and how much it varies, both in milliseconds, for example 23 ms',
        values: { latency, jitter: formatShortNumber(jitterMs) },
      });
};

export const formatLoadedLatency = ({
  upload,
  download,
}: SpeedTestResultDto) => {
  const uploading =
    upload.loadedRttMs === null ? null : formatShortNumber(upload.loadedRttMs);
  const downloading =
    download && download.loadedRttMs !== null
      ? formatShortNumber(download.loadedRttMs)
      : null;

  if (uploading !== null && downloading !== null) {
    return gt({
      message:
        'Latency {uploading} ms while uploading, {downloading} ms while downloading',
      comment:
        'Round trip times in milliseconds while the connection is busy, for example 85 ms',
      values: { uploading, downloading },
    });
  }

  if (uploading !== null) {
    return gt({
      message: 'Latency {uploading} ms while uploading',
      comment:
        'Round trip time in milliseconds while the connection is busy, for example 85 ms',
      values: { uploading },
    });
  }

  if (downloading !== null) {
    return gt({
      message: 'Latency {downloading} ms while downloading',
      comment:
        'Round trip time in milliseconds while the connection is busy, for example 85 ms',
      values: { downloading },
    });
  }
};

export const isSpeedTestUnfinished = (test: SpeedTestDto | null | undefined) =>
  test?.state === 'starting' ||
  test?.state === 'waiting' ||
  test?.state === 'running';

export const isSpeedTestShareable = ({
  trigger,
  download,
}: SpeedTestResultDto) => trigger === 'manual' && download !== null;

export const getLatestResult = (
  test: SpeedTestDto | null | undefined,
  results: SpeedTestResultDto[] = [],
): SpeedTestResultDto | undefined =>
  [...(test?.result ? [test.result] : []), ...results].toSorted(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  )[0];

export const describeSpeedTestStep = ({ state, direction }: SpeedTestDto) => {
  if (state === 'waiting') {
    return direction === 'download'
      ? gt`Waiting to test your download`
      : gt`Waiting to test your upload`;
  }

  if (state === 'running') {
    return direction === 'download'
      ? gt`Testing your download`
      : gt`Testing your upload`;
  }

  return gt`Connecting to FUTO Backups…`;
};

export const describeQueuePosition = ({ position }: SpeedTestDto) => {
  if (position === null) {
    return;
  }

  return position <= 1
    ? gt`You are next in line.`
    : gt({
        message: 'You are number {position} in line.',
        values: { position },
      });
};

const toMinutes = (seconds: number) => Math.max(1, Math.round(seconds / 60));

export const describeQueueWait = ({ estimatedWaitSeconds }: SpeedTestDto) => {
  if (estimatedWaitSeconds === null) {
    return;
  }

  return estimatedWaitSeconds < 60
    ? gt`Your turn is less than a minute away.`
    : gPlural(toMinutes(estimatedWaitSeconds), {
        one: 'Your turn is about # minute away.',
        other: 'Your turn is about # minutes away.',
      });
};

export const describeSpeedTestBlocker = (blocker: SpeedTestBlocker) =>
  blocker === 'backup'
    ? gt`A backup is running or about to start. You can test your connection once it has finished.`
    : gt`A restore is running or about to start. You can test your connection once it has finished.`;

const describeCooldown = (retryAfterSeconds: number | null) => {
  if (retryAfterSeconds === null) {
    return gt`You tested your connection a moment ago. Try again later.`;
  }

  return retryAfterSeconds < 60
    ? gt`You tested your connection a moment ago. Try again in less than a minute.`
    : gPlural(toMinutes(retryAfterSeconds), {
        one: 'You tested your connection a moment ago. Try again in about # minute.',
        other:
          'You tested your connection a moment ago. Try again in about # minutes.',
      });
};

export const describeSpeedTestProblem = ({
  reason,
  retryAfterSeconds,
}: Pick<SpeedTestDto, 'reason' | 'retryAfterSeconds'>) => {
  switch (reason) {
    case null: {
      return;
    }
    case 'already_queued': {
      return gt`Another speed test is already waiting or running for your account. Try again once it has finished.`;
    }
    case 'cooldown': {
      return describeCooldown(retryAfterSeconds);
    }
    case 'queue_full': {
      return gt`Too many people are testing their connection right now. Try again later.`;
    }
    case 'not_needed':
    case 'unavailable': {
      return gt`FUTO Backups can't run speed tests right now. Try again later.`;
    }
    case 'not_allowed': {
      return gt`FUTO Backups refused the test. If this keeps happening, log in to your account again.`;
    }
    case 'expired': {
      return gt`The test lost its place in line. Try again.`;
    }
    case 'network': {
      return gt`The connection to FUTO Backups was interrupted, so the test could not finish. Check your network and try again.`;
    }
    case 'update_needed': {
      return gt`The version of restic-proxy on this server is too old to run speed tests. Update it, then try again.`;
    }
    case 'backup_started': {
      return gt`The test was stopped because a backup started.`;
    }
    case 'restore_started': {
      return gt`The test was stopped because a restore started.`;
    }
    case 'shut_down': {
      return gt`The test was stopped because the server shut down. Try again.`;
    }
    case 'crashed':
    case 'unknown': {
      return gt`The test stopped unexpectedly. Try again.`;
    }
  }
};

const describeFinishedSpeedTest = ({ upload, download }: SpeedTestDto) => {
  const uploadSpeed = upload && formatFastestSpeed(upload);
  const downloadSpeed = download && formatFastestSpeed(download);

  return uploadSpeed && downloadSpeed
    ? gt({
        message:
          'The speed test finished. Upload {uploadSpeed}, download {downloadSpeed}.',
        values: { uploadSpeed, downloadSpeed },
      })
    : gt`The speed test finished.`;
};

export const announceSpeedTest = (test: SpeedTestDto) => {
  if (isSpeedTestUnfinished(test)) {
    return [describeSpeedTestStep(test), describeQueuePosition(test)]
      .filter(Boolean)
      .join('. ');
  }

  return test.state === 'finished'
    ? describeFinishedSpeedTest(test)
    : (describeSpeedTestProblem(test) ?? gt`The speed test was cancelled.`);
};

export const getSpeedTestImageName = (
  { createdAt }: SpeedTestResultDto,
  theme: string,
) => `futo-backups-speed-test-${createdAt.slice(0, 10)}-${theme}.png`;
