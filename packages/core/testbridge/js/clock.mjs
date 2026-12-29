import { jest } from '@jest/globals';

const TIMERS = [
  'nextTick',
  'performance',
  'queueMicrotask',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout',
];

export const fakeDate = (now) => jest.useFakeTimers({ now, doNotFake: TIMERS });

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
