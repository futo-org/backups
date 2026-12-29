import { jest } from '@jest/globals';

const TIMERS = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout',
];

/** Stops `Date` at `now` while timers keep running. */
export const stopDate = (now) => jest.useFakeTimers({ now, doNotFake: TIMERS });

const LONGEST_TIMEOUT = 2 ** 32 - 1;

/** Makes every valid timeout of ten seconds or more expire after a moment, until the returned function is called. */
export const hurryTimeouts = () => {
  const { setTimeout } = globalThis;
  const { timeout } = AbortSignal;
  const hurried = (delay) => (delay >= 10_000 && delay <= LONGEST_TIMEOUT ? 200 : delay);
  globalThis.setTimeout = (callback, delay, ...rest) => setTimeout(callback, hurried(delay), ...rest);
  AbortSignal.timeout = (delay) => timeout.call(AbortSignal, hurried(delay));
  return () => {
    globalThis.setTimeout = setTimeout;
    AbortSignal.timeout = timeout;
  };
};

/** Makes every timer fire at once and gives the delays that were asked for. */
export const skipDelays = () => {
  const { setTimeout } = globalThis;
  const delays = [];
  globalThis.setTimeout = (callback, delay, ...parameters) => {
    delays.push(delay);
    return setTimeout(callback, 0, ...parameters);
  };
  return { delays, restore: () => (globalThis.setTimeout = setTimeout) };
};
