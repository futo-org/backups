import { jest } from '@jest/globals';
import { setImmediate } from 'node:timers/promises';
import { portrait, settle } from '../../js/outcome.mjs';
import { randomSource } from '../../js/random.mjs';

const ROUNDS = Number(process.env.SERVICE_ROUNDS ?? 500);
const QUIET_TURNS = 12;
const TIMEOUT = 300_000;

export const failing = (error) => ({ failing: error });

/** An answer that JavaScript gets without a promise, as from a logger. */
export const immediate = (value) => ({ immediate: value });

export const getter = (value) => ({ getter: value });

export const inTurn = (answers) => {
  const remaining = [...answers];
  return () => remaining.shift();
};

const copy = (value) => {
  if (Array.isArray(value)) {
    return value.map((item) => copy(item));
  }
  if (value instanceof Map) {
    return new Map(value);
  }
  if (value instanceof Set) {
    return new Set(value);
  }
  return value?.constructor === Object
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]))
    : value;
};

const isMarked = (answer, mark) => answer?.constructor === Object && Object.hasOwn(answer, mark);

const answerOf = (answer, parameters, mocks) => {
  const given = typeof answer === 'function' ? answer.apply(mocks, parameters) : answer;
  if (isMarked(given, 'failing')) {
    throw given.failing;
  }
  return copy(given);
};

const turns = async (count) => {
  for (let turn = 0; turn < count; turn++) {
    await setImmediate();
  }
};

// The start and the end of a call are both recorded, so that calls made one after the other cannot pass for
// concurrent ones.
const recorded = (dependency, name, answer, { log, delays, mocks, tick }) => {
  const path = `${dependency}.${name}`;
  const start = (parameters) => {
    log.push(`${path} ←`, portrait(parameters));
    tick();
  };
  if (isMarked(answer, 'immediate')) {
    return (...parameters) => {
      start(parameters);
      return answerOf(answer.immediate, parameters, mocks);
    };
  }
  return async (...parameters) => {
    start(parameters);
    await turns(delays?.[name] ?? 0);
    log.push(`${path} →`);
    return answerOf(answer, parameters, mocks);
  };
};

const mocked = (dependency, answers, recorder) => {
  const mock = {};
  for (const [name, answer] of Object.entries(answers)) {
    if (isMarked(answer, 'getter')) {
      Object.defineProperty(mock, name, {
        get: () => {
          recorder.log.push(`${dependency}.${name}`);
          return answer.getter;
        },
      });
    } else {
      mock[name] = recorded(dependency, name, answer, recorder);
    }
  }
  return mock;
};

export const logger = () =>
  Object.fromEntries(['debug', 'info', 'warn', 'error'].map((level) => [level, immediate(undefined)]));

// Work that a method leaves running still calls the mocks after its promise resolved.
const untilQuiet = async (log) => {
  for (let quiet = 0, length = log.length; quiet < QUIET_TURNS; quiet++) {
    await setImmediate();
    if (log.length !== length) {
      [quiet, length] = [0, log.length];
    }
  }
};

const observe = async (
  Service,
  method,
  { dependencies, others, delays, prepare, parameters },
  { normalize, startsAt, pace },
) => {
  const log = [];
  prepare?.();
  let now = startsAt;
  const tick = () => {
    if (startsAt !== undefined) {
      jest.setSystemTime(now);
      now += pace;
    }
  };
  tick();
  const mocks = {};
  for (const [name, answers] of Object.entries({ ...dependencies, ...others })) {
    mocks[name] = mocked(name, answers, { log, delays, mocks, tick });
  }
  const services = Object.keys(dependencies).map((name) => mocks[name]);
  const given = typeof parameters === 'function' ? parameters(mocks) : parameters;
  const outcome = await settle(() => new Service(...services)[method](...given));
  await untilQuiet(log);
  return normalize({ outcome, log }, method);
};

/**
 * Calls both classes with the same random mocks and arguments. An answer that is a function sees every mock as `this`,
 * also the `others`, which the constructor does not take. `parameters` can be a function of the mocks. `reached` lists
 * the messages and methods that the scenarios have to produce at least once, so that a comparison of nothing but early
 * failures does not pass. `constants` lists the methods that always give the same result, and `serialized` those whose answer
 * gets the order of its keys from a DTO. With `startsAt`, the clock
 * starts there and every call takes a millisecond in half of the scenarios, so that reading it on the other side of a
 * call shows. It stands still in the others, which meet the exact limits.
 */
export const compareServices = (
  name,
  Original,
  Ported,
  scenario,
  { reached = [], constants = [], serialized = [], normalize = (seen) => seen, startsAt } = {},
) => {
  const methods = Object.getOwnPropertyNames(Ported.prototype).filter((method) => method !== 'constructor');

  describe(name, () => {
    it('is another class than the original', () => {
      expect(Ported).not.toBe(Original);
    });

    it.each(methods)(
      `%s matches the original for ${ROUNDS} random scenarios`,
      async (method) => {
        const [seen, outcomes] = [new Set(), new Set()];
        for (let seed = 0; seed < ROUNDS; seed++) {
          const options = { normalize, startsAt, pace: seed % 2 };
          const [expected, actual] = [
            await observe(Original, method, scenario(randomSource(seed), method), options),
            await observe(Ported, method, scenario(randomSource(seed), method), options),
          ];
          try {
            expect(actual.log).toEqual(expected.log);
            expect(actual.outcome).toStrictEqual(expected.outcome);
            if (!serialized.includes(method)) {
              expect(JSON.stringify(actual.outcome)).toBe(JSON.stringify(expected.outcome));
            }
          } catch (error) {
            error.message = `seed ${seed}: ${error.message}`;
            throw error;
          }
          seen.add(expected.outcome.thrown?.message ?? 'returned');
          outcomes.add(JSON.stringify(expected.outcome));
        }
        for (const message of ['returned', ...(reached[method] ?? [])]) {
          expect([...seen]).toContainEqual(typeof message === 'string' ? message : expect.stringMatching(message));
        }
        expect(outcomes.size > 1).toBe(!constants.includes(method));
      },
      TIMEOUT,
    );
  });
};

export const TEXTS = [
  '',
  'a',
  'Привет \u{1F600}',
  'line\nbreak "quoted" \\',
  '\u2028',
  '__proto__',
  'undefined',
  '$undef',
  'null',
];
export const DATES = [new Date(0), new Date(-1), new Date(8.64e15), new Date(Date.UTC(2026, 1, 29)), new Date(1)];
export const COUNTS = ['0', '1', '42', '9007199254740993', '1e3', ' 12 ', '', '-0'];
export const NUMBERS = [0, 1, 2, 7, 500, 1e21, 0.1, -1, 2_147_483_647];
export const IDS = ['1', '2', '3', 'é', ''];
export const EMAILS = [
  'ada@futo.org',
  'ADA@futo.org',
  'bob@example.com',
  'İ@example.com',
  'émile@example.com',
  'ß@x.y',
];

export const authOf = ({ pick, partial }) => ({
  sub: pick(['sub-1', 'sub "2"', '']),
  ...partial({ email: pick(['admin@futo.org', '']), name: 'Ada' }, 0.4),
});

export const userOf = ({ pick, next }) => ({
  id: pick(IDS),
  name: pick(TEXTS),
  email: pick(EMAILS),
  sessionId: pick(['session', 'session', '', null]),
  apiTokenId: pick([null, 'token']),
  scopes: pick([null, ['account:read']]),
  connectionId: pick([null, '', ...IDS]),
  features: {
    billing: next() < 0.5,
    families: next() < 0.8,
    'connection-restic': next() < 0.5,
    7: next() < 0.5,
  },
});

/** The bridge leaves trailing arguments out when they are undefined. */
export const withoutTrailingUndefined = ({ outcome, log }) => ({
  outcome,
  log: log.map((entry) =>
    Array.isArray(entry) ? entry.slice(0, entry.findLastIndex((value) => value !== undefined) + 1) : entry,
  ),
});

const FAILURES = [
  () => Object.assign(new Error('duplicate'), { code: '23505' }),
  () => Object.assign(new Error('violates'), { code: '23503' }),
  () => new TypeError('broken'),
  () => new RangeError('range'),
];

/** Dependencies that fail now and then, and calls that take a random number of turns of the event loop. */
export const unreliable = ({ next, pick }, dependencies, chance = 0.06) => {
  const delays = {};
  const failures = Object.fromEntries(
    Object.entries(dependencies).map(([dependency, answers]) => [
      dependency,
      Object.fromEntries(
        Object.entries(answers).map(([name, answer]) => {
          delays[name] = Math.floor(next() * 4);
          const isSynchronous = isMarked(answer, 'immediate') || isMarked(answer, 'getter');
          return [name, !isSynchronous && next() < chance ? failing(pick(FAILURES)()) : answer];
        }),
      ),
    ]),
  );
  return { dependencies: failures, delays };
};
