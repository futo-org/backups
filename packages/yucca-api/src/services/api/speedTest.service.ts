import { JwtRepository } from '@common/server/jwt';
import { WideContextRepository } from '@common/server/otel';
import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  Scope,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  SpeedTestCreateRequestDto,
  SpeedTestDto,
  SpeedTestFinishRequestDto,
  SpeedTestListDto,
} from 'src/dto/api/speedTest.dto.js';
import { SpeedTestDirection, SpeedTestRefusalReason, SpeedTestState, SpeedTestTrigger } from 'src/enum.js';
import { apiEnv } from 'src/env.api.js';
import { SpeedTest, SpeedTestRepository, SpeedTestResult } from 'src/repositories/speedTest.repository.js';
import { TopologyRepository } from 'src/repositories/topology.repository.js';
import { SpeedTestMeasurement } from 'src/types/speedTest.js';
import { SpeedTestClient } from 'src/utils/request.js';
import {
  READY_LEASE_MS,
  RUN_GRACE_MS,
  speedTestDurationMs,
  speedTestMaxBitsPerSecond,
  speedTestSlotMs,
  speedTestStages,
} from 'src/utils/speedTest.js';

export const SPEED_TEST_AUDIENCE = 'speed-test';

const POLL_AFTER_SECONDS = 2;
const COOLDOWN_SECONDS = 60;
const DAILY_LIMIT = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const QUEUE_LIMIT = 50;
const BOTH_DIRECTIONS = Object.values(SpeedTestDirection);
const UNFINISHED_STATES = new Set([SpeedTestState.Queued, SpeedTestState.Ready, SpeedTestState.Running]);

@Injectable({ scope: Scope.REQUEST })
export class SpeedTestService {
  constructor(
    private readonly speedTests: SpeedTestRepository,
    private readonly topology: TopologyRepository,
    private readonly jwt: JwtRepository,
    private readonly wideContext: WideContextRepository,
  ) {}

  join(
    auth: AuthDto,
    { trigger, connections }: SpeedTestCreateRequestDto,
    client: SpeedTestClient,
  ): Promise<SpeedTestDto> {
    this.requireAvailable();
    const siteCode = this.topology.getSite().code;

    return this.speedTests.withQueueLock(siteCode, BOTH_DIRECTIONS, async (tests, now) => {
      await this.requireAllowed(tests, auth, trigger, siteCode, now);
      const test = await tests.create({
        userId: auth.id,
        connectionId: auth.connectionId,
        siteCode,
        trigger,
        connections,
        ...client,
        direction: SpeedTestDirection.Upload,
        state: SpeedTestState.Queued,
        createdAt: now,
        queuedAt: now,
        lastSeenAt: now,
      });

      return this.advance(tests, test, now);
    });
  }

  async poll(auth: AuthDto, id: string): Promise<SpeedTestDto> {
    const test = await this.getOwn(auth, id);
    if (!UNFINISHED_STATES.has(test.state)) {
      return this.describe(test, { result: await this.speedTests.getResult(id) });
    }

    this.requireAvailable();
    const polled = await this.speedTests.withQueueLock(test.siteCode, [test.direction], async (tests, now) => {
      const current = await tests.getById(id);
      return current?.direction === test.direction && UNFINISHED_STATES.has(current.state)
        ? this.advance(tests, current, now)
        : null;
    });

    // A direction ended between reading the test and taking its lock.
    return polled ?? this.poll(auth, id);
  }

  async cancel(auth: AuthDto, id: string): Promise<void> {
    const test = await this.getOwn(auth, id);

    await this.speedTests.withQueueLock(test.siteCode, BOTH_DIRECTIONS, async (tests) => {
      const current = await tests.getById(id);
      // A running test keeps its slot until the speed-test service has seen the traffic stop.
      if (current?.state === SpeedTestState.Queued || current?.state === SpeedTestState.Ready) {
        await tests.update(id, { state: SpeedTestState.Cancelled });
      }
    });
  }

  async listResults(auth: AuthDto): Promise<SpeedTestListDto> {
    return { results: await this.speedTests.getResults(auth.id) };
  }

  async start(id: string, direction: SpeedTestDirection): Promise<{ leaseMs: number }> {
    const test = await this.speedTests.getById(id);
    if (!test) {
      throw new NotFoundException(`No speed test with id ${id}`);
    }

    return this.speedTests.withQueueLock(test.siteCode, [direction], async (tests, now) => {
      const current = await tests.getById(id);
      const leaseLeftMs = (current?.expiresAt?.getTime() ?? 0) - now.getTime();
      // The answer to an earlier start may have been lost, so a repeat gets what is left of the same lease.
      if (current?.state === SpeedTestState.Running && current.direction === direction && leaseLeftMs > 0) {
        return { leaseMs: leaseLeftMs };
      }
      if (current?.state !== SpeedTestState.Ready || current.direction !== direction) {
        throw new ConflictException(`Speed test ${id} is not ready to start its ${direction}`);
      }

      const leaseMs = speedTestDurationMs(current) + RUN_GRACE_MS;
      await tests.update(id, {
        state: SpeedTestState.Running,
        startedAt: now,
        expiresAt: new Date(now.getTime() + leaseMs),
      });
      return { leaseMs };
    });
  }

  async finish(id: string, { direction, result }: SpeedTestFinishRequestDto): Promise<void> {
    const test = await this.speedTests.getById(id);
    if (!test) {
      throw new NotFoundException(`No speed test with id ${id}`);
    }

    const directions = direction === SpeedTestDirection.Upload ? BOTH_DIRECTIONS : [SpeedTestDirection.Download];
    await this.speedTests.withQueueLock(test.siteCode, directions, async (tests, now) => {
      const current = await tests.getById(id);
      if (current?.state !== SpeedTestState.Running || current.direction !== direction) {
        return;
      }

      await (result ? this.save(tests, current, result, now) : tests.update(id, { state: SpeedTestState.Expired }));
    });
  }

  private async save(tests: SpeedTestRepository, test: SpeedTest, result: SpeedTestMeasurement, now: Date) {
    if (test.direction === SpeedTestDirection.Download) {
      await tests.saveDownload(test.id, result);
      await tests.update(test.id, { state: SpeedTestState.Finished, measuredAt: now });
      return;
    }

    await tests.saveUpload(test, result, now);
    await tests.update(test.id, {
      direction: SpeedTestDirection.Download,
      state: SpeedTestState.Queued,
      queuedAt: now,
      lastSeenAt: now,
      measuredAt: now,
      startedAt: null,
      expiresAt: null,
    });
  }

  private async getOwn(auth: AuthDto, id: string): Promise<SpeedTest> {
    const test = await this.speedTests.getById(id);
    if (!test || test.userId !== auth.id) {
      throw new NotFoundException(`No speed test with id ${id}`);
    }

    this.wideContext.addContext('speedTestId', id);
    return test;
  }

  private async advance(tests: SpeedTestRepository, test: SpeedTest, now: Date): Promise<SpeedTestDto> {
    if (test.state === SpeedTestState.Ready) {
      return this.describe(test, { run: this.issueRun(test) });
    }
    if (test.state !== SpeedTestState.Queued) {
      return this.describe(test);
    }

    const [queue, slotHolders] = await Promise.all([
      tests.getQueue(test.siteCode, test.direction),
      tests.getSlotHolders(test.siteCode, test.direction),
    ]);
    const ahead = queue.slice(
      0,
      queue.findIndex(({ id }) => id === test.id),
    );

    if (ahead.length < apiEnv.SPEED_TEST_MAX_CONCURRENT - slotHolders.length) {
      const ready = await tests.update(test.id, {
        state: SpeedTestState.Ready,
        lastSeenAt: now,
        expiresAt: new Date(now.getTime() + READY_LEASE_MS),
      });
      return this.describe(ready, { run: this.issueRun(ready) });
    }

    const waiting = await tests.update(test.id, { lastSeenAt: now });
    return this.describe(waiting, {
      position: ahead.length + 1,
      estimatedWaitSeconds: estimateWaitSeconds(ahead, slotHolders, now),
    });
  }

  private describe(
    { id, direction, state }: SpeedTest,
    details: Partial<Pick<SpeedTestDto, 'position' | 'estimatedWaitSeconds' | 'run'>> & {
      result?: SpeedTestResult;
    } = {},
  ): SpeedTestDto {
    return {
      id,
      direction,
      state,
      position: null,
      estimatedWaitSeconds: null,
      pollAfterSeconds: POLL_AFTER_SECONDS,
      run: null,
      ...details,
      result: details.result ?? null,
    };
  }

  private issueRun(test: SpeedTest): NonNullable<SpeedTestDto['run']> {
    const stages = speedTestStages(test);
    const maxBitsPerSecond = speedTestMaxBitsPerSecond(test.trigger, apiEnv.SPEED_TEST_MAX_BITS_PER_SECOND);
    const token = this.jwt.sign(
      { sid: test.id, dir: test.direction, maxBitsPerSecond, stages },
      {
        subject: test.userId,
        audience: SPEED_TEST_AUDIENCE,
        expiresIn: Math.ceil((READY_LEASE_MS + speedTestDurationMs(test) + RUN_GRACE_MS) / 1000),
      },
    );

    return {
      token,
      url: new URL(apiEnv.SPEED_TEST_URL).origin,
      expiresAt: test.expiresAt!,
      maxBitsPerSecond,
      stages,
    };
  }

  private requireAvailable() {
    if (!apiEnv.SPEED_TEST_URL || apiEnv.SPEED_TEST_MAX_CONCURRENT === 0) {
      throw new ServiceUnavailableException('Speed tests are not available right now');
    }
  }

  private async requireAllowed(
    tests: SpeedTestRepository,
    { id: userId, connectionId }: AuthDto,
    trigger: SpeedTestTrigger,
    siteCode: string,
    now: Date,
  ) {
    if (await tests.getUnfinished(userId, now)) {
      throw refusal(SpeedTestRefusalReason.AlreadyQueued, 'A speed test is already waiting or running', 5);
    }

    if (trigger === SpeedTestTrigger.Automatic && (await tests.hasFullResult(userId, connectionId))) {
      throw refusal(SpeedTestRefusalReason.NotNeeded, 'This installation already has a speed test result', null);
    }

    const measuredAt = trigger === SpeedTestTrigger.Manual ? await tests.getLastManualMeasurement(userId) : null;
    const cooldownLeft = measuredAt ? COOLDOWN_SECONDS - (now.getTime() - measuredAt.getTime()) / 1000 : 0;
    if (cooldownLeft > 0) {
      throw refusal(SpeedTestRefusalReason.Cooldown, 'Wait a moment before testing again', Math.ceil(cooldownLeft));
    }

    if ((await tests.countStarted(userId, new Date(now.getTime() - DAY_MS))) >= DAILY_LIMIT) {
      throw refusal(SpeedTestRefusalReason.Cooldown, `Only ${DAILY_LIMIT} speed tests are allowed per day`, null);
    }

    const queue = await tests.getQueue(siteCode, SpeedTestDirection.Upload);
    if (queue.length >= QUEUE_LIMIT) {
      throw refusal(SpeedTestRefusalReason.QueueFull, 'Too many people are waiting for a speed test', null);
    }
  }
}

const refusal = (reason: SpeedTestRefusalReason, message: string, retryAfterSeconds: number | null) =>
  new HttpException(
    { statusCode: HttpStatus.TOO_MANY_REQUESTS, message, reason, retryAfterSeconds },
    HttpStatus.TOO_MANY_REQUESTS,
  );

const estimateWaitSeconds = (ahead: SpeedTest[], slotHolders: SpeedTest[], now: Date) => {
  const remainingMs = slotHolders.map((test) => {
    const elapsedMs = test.startedAt ? now.getTime() - test.startedAt.getTime() : 0;
    return Math.max(0, speedTestSlotMs(test) - elapsedMs);
  });
  const waitMs = [...remainingMs, ...ahead.map((test) => speedTestSlotMs(test))].reduce((sum, ms) => sum + ms, 0);

  return Math.ceil(waitMs / 1000 / apiEnv.SPEED_TEST_MAX_CONCURRENT);
};
