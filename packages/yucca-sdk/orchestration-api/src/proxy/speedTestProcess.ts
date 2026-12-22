import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { buffer } from 'node:stream/consumers';
import { z } from 'zod';
import {
  SpeedTestDirectionSchema,
  SpeedTestReasonSchema,
  SpeedTestResultDto,
  SpeedTestResultSchema,
  SpeedTestStageSchema,
} from '../dto/speedTest.dto.js';
import { SpeedTestImageTheme, SpeedTestReason, SpeedTestTrigger } from '../enum.js';
import { RESTIC_PROXY_BIN, resticProxyHeaders } from './resticProxy.js';

const STARTED_TIMEOUT_MS = 10_000;
const EXIT_TIMEOUT_MS = 3000;
const IMAGE_TIMEOUT_MS = 10_000;

const ProgressSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('waiting'),
    direction: SpeedTestDirectionSchema,
    position: z.int().nullable(),
    estimatedWaitSeconds: z.int().nullable(),
  }),
  z.object({
    type: z.literal('running'),
    direction: SpeedTestDirectionSchema,
    connections: z.int(),
    bitsPerSecond: z.int(),
    elapsedMs: z.int(),
    totalMs: z.int(),
  }),
  SpeedTestStageSchema.extend({
    type: z.literal('stage'),
    direction: SpeedTestDirectionSchema,
    maxBitsPerSecond: z.int(),
  }),
]);

const MessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('started') }),
  ProgressSchema,
  z.object({ type: z.literal('result'), result: SpeedTestResultSchema }),
  z.object({
    type: z.literal('error'),
    reason: SpeedTestReasonSchema.catch(SpeedTestReason.Unknown),
    message: z.string().default('The speed test failed'),
    retryAfterSeconds: z.number().nullish(),
  }),
]);

export type SpeedTestProgress = z.infer<typeof ProgressSchema>;

export type SpeedTestOptions = {
  apiUrl: string;
  sessionToken: string;
  connections: number;
  trigger: SpeedTestTrigger;
  signal: AbortSignal;
  onProgress: (progress: SpeedTestProgress) => void;
};

export class SpeedTestError extends Error {
  constructor(
    readonly reason: SpeedTestReason,
    message: string,
    readonly retryAfterSeconds: number | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

const parseMessage = (line: string) => {
  try {
    return MessageSchema.safeParse(JSON.parse(line)).data;
  } catch {
    return;
  }
};

const waitForClose = async (child: ChildProcess) => {
  try {
    const [code, signal] = (await once(child, 'close')) as [number | null, NodeJS.Signals | null];
    return code ?? signal;
  } catch (error) {
    throw new SpeedTestError(SpeedTestReason.Crashed, `Could not run ${RESTIC_PROXY_BIN}`, null, { cause: error });
  }
};

export async function runSpeedTest({
  apiUrl,
  sessionToken,
  connections,
  trigger,
  signal,
  onProgress,
}: SpeedTestOptions): Promise<SpeedTestResultDto> {
  signal.throwIfAborted();

  const child = spawn(
    RESTIC_PROXY_BIN,
    [
      'speed-test',
      '--connections',
      String(connections),
      '--cancel-on-stdin-close',
      ...(trigger === SpeedTestTrigger.Automatic ? ['--automatic'] : []),
    ],
    {
      env: {
        ...process.env,
        RESTIC_PROXY_API_URL: apiUrl,
        RESTIC_PROXY_DEFAULT_SESSION_TOKEN: sessionToken,
        RESTIC_PROXY_PORT: '0',
        RESTIC_PROXY_HEADERS: resticProxyHeaders(),
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );

  let result: SpeedTestResultDto | undefined;
  let failure: SpeedTestError | undefined;
  let exitTimer: NodeJS.Timeout | undefined;

  const killUnlessExiting = () => {
    exitTimer ??= setTimeout(() => child.kill('SIGKILL'), EXIT_TIMEOUT_MS);
  };
  const stop = () => {
    child.kill();
    killUnlessExiting();
  };

  const startedTimer = setTimeout(() => {
    failure = new SpeedTestError(
      SpeedTestReason.UpdateNeeded,
      `This version of ${RESTIC_PROXY_BIN} cannot run speed tests`,
    );
    stop();
  }, STARTED_TIMEOUT_MS);
  signal.addEventListener('abort', stop, { once: true });

  child.stdin.on('error', () => {});
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = parseMessage(line);
    if (!message || signal.aborted || result || failure) {
      return;
    }

    clearTimeout(startedTimer);
    switch (message.type) {
      case 'started': {
        break;
      }
      case 'result': {
        result = message.result;
        killUnlessExiting();
        break;
      }
      case 'error': {
        failure = new SpeedTestError(message.reason, message.message, message.retryAfterSeconds ?? null);
        killUnlessExiting();
        break;
      }
      default: {
        onProgress(message);
      }
    }
  });

  try {
    const exit = await waitForClose(child);
    if (result) {
      return result;
    }

    signal.throwIfAborted();
    throw failure ?? new SpeedTestError(SpeedTestReason.Crashed, `${RESTIC_PROXY_BIN} stopped early (${exit})`);
  } finally {
    clearTimeout(startedTimer);
    clearTimeout(exitTimer);
    signal.removeEventListener('abort', stop);
  }
}

export async function renderSpeedTestImage(result: SpeedTestResultDto, theme: SpeedTestImageTheme): Promise<Buffer> {
  const child = spawn(RESTIC_PROXY_BIN, ['speed-test-image', '--theme', theme], {
    env: { ...process.env, RESTIC_PROXY_PORT: '0' },
    stdio: ['pipe', 'pipe', 'inherit'],
    signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
    killSignal: 'SIGKILL',
  });

  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(result));

  const [image, exit] = await Promise.all([buffer(child.stdout), waitForClose(child)]);
  if (exit !== 0) {
    throw new Error(`${RESTIC_PROXY_BIN} could not draw the speed test image (${exit})`);
  }

  return image;
}
