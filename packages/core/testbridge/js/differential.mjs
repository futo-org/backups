import { jest } from '@jest/globals';
import { inspect } from 'node:util';
import { recordingDatabase } from './recording.mjs';

export const WRITE_RESULTS = new Set(['DeleteResult', 'InsertResult', 'UpdateResult']);

export const START = Date.UTC(2026, 0, 2, 3, 4, 5, 6);

const UUID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

const isWriteResult = (value) => WRITE_RESULTS.has(value?.constructor?.name);

const withoutWriteResults = (value) => {
  if (isWriteResult(value)) {
    return { numUpdatedRows: value.numUpdatedRows };
  }
  return Array.isArray(value) && value.some((item) => isWriteResult(item)) ? undefined : value;
};

const written = (value) =>
  inspect(value, { depth: Infinity, maxArrayLength: Infinity, maxStringLength: Infinity, breakLength: Infinity });

const withNamedUuids = (outcome, given) => {
  const names = new Map();
  const rename = (value) => {
    if (typeof value === 'string' && UUID.test(value) && !given.includes(value)) {
      names.set(value, names.get(value) ?? `random uuid ${names.size + 1}`);
      return names.get(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => rename(item));
    }
    return value?.constructor === Object
      ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rename(item)]))
      : value;
  };
  return rename(outcome);
};

// Clients see the order of the keys, which `toStrictEqual` ignores. Every statement takes a second, so that reading the clock on the other side of a statement shows.
export const observe = async (Repository, method, parameters, answer) => {
  jest.setSystemTime(START);
  const given = [written(parameters)];
  const { db, log } = recordingDatabase((sql) => {
    jest.setSystemTime(Date.now() + 1000);
    const rows = structuredClone(typeof answer === 'function' ? answer(sql) : answer);
    given.push(written(rows));
    return rows;
  });
  const outcome = {};
  try {
    outcome.value = withoutWriteResults(await new Repository(db)[method](...parameters));
  } catch (error) {
    outcome.error = [
      error.constructor.name,
      error.name,
      error.message,
      error.code,
      error.getStatus?.(),
      error.getResponse?.(),
    ];
  }
  const statements = log.map((entry) => (typeof entry === 'string' ? entry : entry.slice(0, 2)));
  const seen = withNamedUuids({ statements, ...outcome }, given.join('\n'));
  return { ...seen, inOrder: written(seen.value) };
};

export const fakeClock = () => {
  beforeAll(() => jest.useFakeTimers({ now: START, toFake: ['Date'] }));
  afterAll(() => jest.useRealTimers());
};

export const compareRepositories = ({ Original, Ported, rows, rowsOf = {}, cases, answers = {}, silent = {} }) => {
  describe(`${Ported.name} sends the statements of the original`, () => {
    fakeClock();

    it('is another class than the original, with a case per method', () => {
      expect(Ported).not.toBe(Original);
      const methods = Object.getOwnPropertyNames(Ported.prototype).filter((name) => name !== 'constructor');
      expect(Object.keys(cases).sort()).toEqual(methods.sort());
    });

    for (const [method, calls] of Object.entries(cases)) {
      for (const [index, parameters] of calls.entries()) {
        for (const answer of [rowsOf[method] ?? rows, [], ...(answers[method] ?? [])]) {
          const title = typeof answer === 'function' ? answer.name || 'by statement' : `${answer.length} rows`;
          it(`${method} #${index} answered with ${title}`, async () => {
            const expected = await observe(Original, method, parameters, answer);
            expect(expected.statements).not.toEqual([]);
            expect(await observe(Ported, method, parameters, answer)).toStrictEqual(expected);
          });
        }
      }
    }

    for (const [method, calls] of Object.entries(silent)) {
      it(`${method} sends nothing`, async () => {
        for (const parameters of calls) {
          const expected = await observe(Original, method, parameters, rows);
          expect(expected.statements).toEqual([]);
          expect(await observe(Ported, method, parameters, rows)).toStrictEqual(expected);
        }
      });
    }
  });
};
