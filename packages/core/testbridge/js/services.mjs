import { jest } from '@jest/globals';
import { setImmediate } from 'node:timers/promises';
import { stopDate } from './clock.mjs';
import { portrait, settle } from './outcome.mjs';
import { randomSource } from './random.mjs';

export const NOW = Date.UTC(2026, 2, 10, 9, 30);
export const DAY = 86_400_000;
export const TEXTS = [
  '',
  'a',
  'Привет \u{1F600}',
  'line\nbreak "quoted" \\',
  '\u2028',
  '__proto__',
  'undefined',
  '$undef',
];

const SYNCHRONOUS = Symbol('synchronous');

/** Marks an answer that is not a promise. It only fails when it throws itself: most of these cannot fail in Rust. */
export const sync = (answer) => Object.assign(answer, { [SYNCHRONOUS]: true });

// The bridge leaves trailing arguments out when they are undefined.
const withoutTrailingUndefined = (parameters) =>
  parameters.slice(0, parameters.findLastIndex((value) => value !== undefined) + 1);

const recorder = (random, failures) => {
  const log = [];
  const rate = random.pick([0, 0, 0, 0.04, 0.25]);
  const answerOf = (answer, parameters) => {
    if (random.next() < rate) {
      throw random.pick(failures);
    }
    return answer(...parameters);
  };
  const record = (label, name, parameters) =>
    log.push([Date.now(), `${label}.${name}`, portrait(withoutTrailingUndefined(parameters))]);

  const mock = (label, answers) =>
    new Proxy(answers, {
      get: (_, name) => {
        const answer = answers[name];
        if (typeof answer !== 'function') {
          return answer;
        }
        if (answer[SYNCHRONOUS]) {
          return (...parameters) => {
            record(label, name, parameters);
            return answer(...parameters);
          };
        }
        return async (...parameters) => {
          record(label, name, parameters);
          // Every call takes a second, so that reading the clock on the other side of a call shows.
          jest.setSystemTime(Date.now() + 1000);
          return answerOf(answer, parameters);
        };
      },
    });

  const logged =
    (level) =>
    (...parameters) =>
      void record('logger', level, parameters);
  const logger = { debug: logged('debug'), info: logged('info'), warn: logged('warn'), error: logged('error') };
  const note = (...parameters) => record('scenario', 'note', parameters);
  return { log, logger, mock, note };
};

const observe = async (Service, { env, failures, scenario }, seed) => {
  jest.setSystemTime(NOW);
  const random = randomSource(seed);
  const { log, logger, mock, note } = recorder(random, failures);
  const { settings = {}, dependencies, run } = scenario(random, { mock, note });
  Object.assign(env, settings);
  const service = new Service(...Object.entries(dependencies).map(([name, answers]) => mock(name, answers)), logger);
  const outcome = await settle(() => run(service));
  // Work that nobody waits for may still go on.
  for (let turn = 0; turn < 3; turn++) {
    await setImmediate();
  }
  return { outcome, log };
};

const messagesOf = ({ outcome, log }) => {
  const logged = log.flatMap(([, name, parameters]) => (name.startsWith('logger.') ? parameters : []));
  return [...logged.map((value) => value?.message ?? value), outcome.thrown?.message ?? 'returned'];
};

/**
 * Runs random scenarios through both classes and compares what they call, log and return. `sees` lists parts of the
 * messages that the scenarios must reach, so that a scenario which stops early does not pass for a comparison.
 * `inOrder` also compares the order of the keys, which clients see unless a DTO serializes the result.
 */
export const compareServices = ({
  Original,
  Ported,
  env,
  rounds,
  failures,
  scenario,
  sees = [],
  inOrder = true,
}) => {
  describe(`${Original.name} calls, logs and answers like the original`, () => {
    const initial = { ...env };
    beforeAll(() => stopDate(NOW));
    afterAll(() => {
      Object.assign(env, initial);
      jest.useRealTimers();
    });

    it(`in ${rounds} random scenarios`, async () => {
      expect(Ported).not.toBe(Original);
      const seen = new Set();
      for (let seed = 0; seed < rounds; seed++) {
        const expected = await observe(Original, { env, failures, scenario }, seed);
        const actual = await observe(Ported, { env, failures, scenario }, seed);
        try {
          expect(actual).toStrictEqual(expected);
          if (inOrder) {
            expect(JSON.stringify(actual.outcome)).toBe(JSON.stringify(expected.outcome));
          }
        } catch (error) {
          error.message = `seed ${seed}: ${error.message}`;
          throw error;
        }
        for (const message of messagesOf(expected)) {
          seen.add(message);
        }
      }
      const messages = [...seen].join('\n');
      expect(sees.filter((part) => !messages.includes(part))).toEqual([]);
    }, 120_000);
  });
};
