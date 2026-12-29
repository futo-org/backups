import { jest } from '@jest/globals';
import { randomSource } from '../../js/random.mjs';
import { startCron as original } from './cron.mjs';
import { startCron } from './probe.mjs';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const EXPRESSIONS = [
  ['*/30 * * * * *', 10 * SECOND],
  ['0 */5 * * * *', 2 * MINUTE],
  ['0 */10 * * * *', 4 * MINUTE],
  ['0 0-23/1 * * *', 25 * MINUTE],
  ['0 0 1 * * *', 9 * HOUR],
  ['0 30 2 * * *', 9 * HOUR],
];
const STARTS = [
  Date.UTC(2026, 11, 31, 23, 59, 58, 999),
  Date.UTC(2026, 2, 29, 0, 59, 59, 1),
  Date.UTC(2026, 9, 24, 23, 0, 0, 0),
  Date.UTC(2026, 1, 28, 12, 34, 30, 0),
];
const { setImmediate: realImmediate } = globalThis;

const settled = async () => {
  for (let turn = 0; turn < 4; turn++) {
    await new Promise((resolve) => realImmediate(resolve));
  }
};

const run = async (start, seed) => {
  const { next, pick } = randomSource(seed);
  const [cronTime, stride] = pick(EXPRESSIONS);
  const timeZone = pick([undefined, 'UTC', 'Europe/Paris', 'America/New_York']);
  jest.setSystemTime(pick(STARTS) + Math.floor(next() * 3) * SECOND);
  const log = [];
  const controller = new AbortController();
  let ticks = 0;
  const onTick = async () => {
    const tick = ++ticks;
    log.push([Date.now(), 'tick', tick]);
    if (tick % 3 === 0) {
      throw new Error(`tick ${tick}`);
    }
    if (tick % 4 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 3 * stride));
      log.push([Date.now(), 'end', tick]);
    }
  };
  start(cronTime, timeZone, onTick, (message) => log.push([Date.now(), message]), controller.signal);
  await settled();
  for (let step = 0; step < 14; step++) {
    if (next() < 0.15) {
      jest.setSystemTime(Date.now() + pick([-HOUR, -700, 40, 400, HOUR, DAY]));
    }
    await jest.advanceTimersByTimeAsync(Math.floor(next() * stride));
    await settled();
  }
  controller.abort();
  const stoppedAt = log.length;
  await jest.advanceTimersByTimeAsync(0);
  await settled();
  expect(log.length).toBe(stoppedAt);
  jest.clearAllTimers();
  return log;
};

describe('cron jobs', () => {
  beforeAll(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'performance'] }));
  afterAll(() => jest.useRealTimers());

  it('tick when those of the cron package do', async () => {
    let ticks = 0;
    for (let seed = 0; seed < 400; seed++) {
      const expected = await run(original, seed);
      const actual = await run(startCron, seed);
      expect([seed, actual]).toEqual([seed, expected]);
      ticks += expected.length;
    }
    expect(ticks).toBeGreaterThan(400);
  }, 120_000);

  const startLate = async (start, late, lateRead) => {
    const deadline = Date.UTC(2026, 0, 1, 0, 0, 30);
    jest.setSystemTime(lateRead === 0 ? deadline + late : deadline - 5);
    const { now } = Date;
    let reads = 0;
    Date.now = () => {
      const at = now();
      if (++reads === lateRead) {
        jest.setSystemTime(deadline + late);
      }
      return at;
    };
    const log = [];
    const controller = new AbortController();
    const note = (message) => log.push([now(), message]);
    try {
      start('*/30 * * * * *', 'UTC', () => void note('tick'), note, controller.signal);
      await settled();
    } finally {
      Date.now = now;
    }
    await jest.advanceTimersByTimeAsync(31 * SECOND);
    await settled();
    controller.abort();
    return log;
  };

  // The two do not read the clock equally often while they start, so the clock jumps before them and after
  // each in turn.
  const startLateAnywhere = async (start, late) => {
    const logs = new Set();
    for (let read = 0; read <= 12; read++) {
      logs.add(JSON.stringify(await startLate(start, late, read)));
    }
    return [...logs].sort();
  };

  it.each([-1, 0, 1, 249, 250, 251, 5000, 40_000])('catch up like those when %s ms late', async (late) => {
    const expected = await startLateAnywhere(original, late);
    expect(await startLateAnywhere(startCron, late)).toEqual(expected);
    expect(expected.some((log) => log.includes('[Cron] Missed'))).toBe(late > 0);
  });

  it.each([
    ['nonsense', undefined],
    ['* * * * * *', 'Mars/Olympus'],
  ])('refuses %s in the zone %s', (cronTime, timeZone) => {
    const start = (startJob) => () =>
      startJob(
        cronTime,
        timeZone,
        () => {},
        () => {},
        new AbortController().signal,
      );
    expect(start(original)).toThrow();
    expect(start(startCron)).toThrow();
  });
});
