import { jest } from '@jest/globals';
import { setImmediate } from 'node:timers/promises';
import { portrait, settle } from '../../js/outcome.mjs';
import { randomSource } from '../../js/random.mjs';

const ROUNDS = Number(process.env.SERVICE_ROUNDS ?? 500);
const QUIET_TURNS = 12;
const FAULT_SEEDS = 60;
// How many milliseconds a call takes. Where the clock stands still, scenarios meet the exact limits.
const PACES = [0, 1, 1000];
const TIMEOUT = 300_000;
// The original has decorators in place of `cronJobs`. cron.spec.mjs compares the two.
const NOT_COMPARED = new Set(['constructor', 'cronJobs']);

// Symbols, because rows have fields of the same names.
const FAILING = Symbol('failing');
const IMMEDIATE = Symbol('immediate');
const GETTER = Symbol('getter');

export const failing = (error) => ({ [FAILING]: error });

/** An answer that JavaScript gets without a promise, as from a logger. */
export const immediate = (value) => ({ [IMMEDIATE]: value });

export const getter = (value) => ({ [GETTER]: value });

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
  if (isMarked(given, FAILING)) {
    throw given[FAILING];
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
const recorded = (dependency, name, answer, { log, delays, mocks, tick, faults }) => {
  const path = `${dependency}.${name}`;
  const start = (parameters) => {
    log.push(`${path} ←`, portrait(parameters));
    tick();
  };
  if (isMarked(answer, IMMEDIATE)) {
    return (...parameters) => {
      start(parameters);
      return answerOf(answer[IMMEDIATE], parameters, mocks);
    };
  }
  return async (...parameters) => {
    start(parameters);
    await turns(delays?.[name] ?? 0);
    log.push(`${path} →`);
    faults.pass(path);
    return answerOf(answer, parameters, mocks);
  };
};

const mocked = (dependency, answers, recorder) => {
  const mock = {};
  for (const [name, answer] of Object.entries(answers)) {
    if (isMarked(answer, GETTER)) {
      Object.defineProperty(mock, name, {
        get: () => {
          recorder.log.push(`${dependency}.${name}`);
          return answer[GETTER];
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

/** Counts the calls of a scenario and makes the one named `failingCall` fail, as `users.get 2` does the second. */
const faultsAt = (failingCall) => {
  const counts = new Map();
  const passed = new Set();
  const pass = (path) => {
    counts.set(path, (counts.get(path) ?? 0) + 1);
    const call = `${path} ${counts.get(path)}`;
    passed.add(call);
    if (call === failingCall) {
      throw new Error(`${call} failed`);
    }
  };
  return { pass, passed };
};

const clockFrom = (startsAt, pace) => {
  let now = startsAt;
  return () => {
    if (startsAt !== undefined) {
      jest.setSystemTime(now);
      now += pace;
    }
  };
};

const observe = async (Service, method, scenario, { normalize, startsAt, pace, faults = faultsAt() }) => {
  const log = [];
  const note = (...entries) => log.push(...entries.map((entry) => portrait(entry)));
  const { dependencies, others, delays, prepare, parameters, times = 1 } = scenario(note);
  prepare?.();
  const tick = clockFrom(startsAt, pace);
  tick();
  const mocks = {};
  for (const [name, answers] of Object.entries({ ...dependencies, ...others })) {
    mocks[name] = mocked(name, answers, { log, delays, mocks, tick, faults });
  }
  const services = Object.keys(dependencies).map((name) => mocks[name]);
  const given = typeof parameters === 'function' ? parameters(mocks) : parameters;
  const outcome = await settle(async () => {
    const service = new Service(...services);
    for (let call = 1; call < times; call++) {
      await service[method](...given);
    }
    return service[method](...given);
  });
  await untilQuiet(log);
  return normalize({ outcome, log }, method);
};

/**
 * Calls both classes with the same random mocks and arguments.
 *
 * A scenario gives the `dependencies` of the constructor, `others` that it does not take, and the `parameters`, or a
 * function of the mocks that returns them. An answer that is a function sees every mock as `this`. `times` calls the
 * method again on the same instance, and `note` writes into the log what an answer sees.
 *
 * `reached` lists the messages that the scenarios have to produce at least once, so that a comparison of nothing but
 * early failures does not pass. The result of a method has to vary, or only its calls if it is in `alwaysReturns`, or
 * nothing if it is in `constants`. `serialized` lists the methods whose answer gets the order of its keys from a DTO.
 * `unawaited` lists the calls of dependencies that nothing waits for: they handle their own errors, and one that failed
 * would end the process of the original. With `startsAt` the clock starts there and calls take time, so that reading
 * it on the other side of a call shows.
 */
export const compareServices = (
  name,
  Original,
  Ported,
  scenario,
  {
    reached = {},
    normalize = (seen) => seen,
    alwaysFails = [],
    alwaysReturns = [],
    constants = [],
    serialized = [],
    unawaited = [],
    startsAt,
  } = {},
) => {
  const methods = Object.getOwnPropertyNames(Ported.prototype).filter((method) => !NOT_COMPARED.has(method));

  describe(name, () => {
    it('is another class than the original', () => {
      expect(Ported).not.toBe(Original);
    });

    it.each(methods)(
      `%s matches the original for ${ROUNDS} random scenarios`,
      async (method) => {
        const [seen, outcomes, calls] = [new Set(), new Set(), new Set()];
        for (let seed = 0; seed < ROUNDS; seed++) {
          const seeded = (note) => scenario(randomSource(seed), method, note);
          const options = { normalize, startsAt, pace: PACES[seed % PACES.length] };
          const [expected, actual] = [
            await observe(Original, method, seeded, options),
            await observe(Ported, method, seeded, options),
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
          seen.add('returned' in expected.outcome ? 'returned' : expected.outcome.thrown.message);
          outcomes.add(JSON.stringify(expected.outcome));
          calls.add(JSON.stringify(expected.log));
        }
        if (alwaysFails.includes(method)) {
          expect([...seen]).toEqual(reached[method]);
          return;
        }
        for (const message of ['returned', ...(reached[method] ?? [])]) {
          expect([...seen]).toContainEqual(typeof message === 'string' ? message : expect.stringMatching(message));
        }
        const varies = outcomes.size > 1 || (alwaysReturns.includes(method) && calls.size > 1);
        expect(varies).toBe(!constants.includes(method));
      },
      TIMEOUT,
    );

    it.each(methods)(
      '%s matches the original wherever a single call fails',
      async (method) => {
        for (let seed = 0; seed < FAULT_SEEDS; seed++) {
          const seeded = (note) => scenario(randomSource(seed), method, note);
          const observed = (Service, faults) =>
            observe(Service, method, seeded, { normalize, startsAt, pace: PACES[seed % PACES.length], faults });
          const { pass, passed } = faultsAt();
          const { outcome } = await observed(Original, { pass });
          // Which of two parallel calls fails first depends on the number of microtasks before them.
          const calls = outcome.thrown ? [] : [...passed].filter((call) => !unawaited.includes(call.split(' ')[0]));
          for (const call of calls) {
            const expected = await observed(Original, faultsAt(call));
            const actual = await observed(Ported, faultsAt(call));
            expect([seed, call, actual]).toEqual([seed, call, expected]);
          }
        }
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
          const isSynchronous = isMarked(answer, IMMEDIATE) || isMarked(answer, GETTER);
          return [name, !isSynchronous && next() < chance ? failing(pick(FAILURES)()) : answer];
        }),
      ),
    ]),
  );
  return { dependencies: failures, delays };
};

// Svelte writes a hash of the content before it, and the original puts random tokens into that content. The hash
// before the doctype is one of the styles.
export const withoutHash = (seen) => {
  if (Array.isArray(seen)) {
    return seen.map((item) => withoutHash(item));
  }
  if (seen?.constructor === Object) {
    return Object.fromEntries(Object.entries(seen).map(([key, item]) => [key, withoutHash(item)]));
  }
  return typeof seen === 'string' ? seen.replace(/(<!DOCTYPE .*?<!--)[0-9a-z]{1,7}(?=-->)/s, '$1hash') : seen;
};
