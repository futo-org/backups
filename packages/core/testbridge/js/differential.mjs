import { jest } from '@jest/globals';
import { recordingDatabase } from './recording.mjs';

const WRITE_RESULTS = new Set(['DeleteResult', 'InsertResult', 'UpdateResult']);

const withoutWriteResults = (value) =>
  Array.isArray(value) && value.some((item) => WRITE_RESULTS.has(item?.constructor?.name)) ? undefined : value;

const asSentToPostgres = (parameter) =>
  ['number', 'bigint'].includes(typeof parameter) ? String(parameter) : parameter;

const observe = async (Repository, method, parameters, rows) => {
  const { db, log } = recordingDatabase(() => structuredClone(rows));
  const outcome = {};
  try {
    outcome.value = withoutWriteResults(await new Repository(db)[method](...parameters));
  } catch (error) {
    outcome.error = [error.constructor.name, error.message];
  }
  const statements = log.map((entry) => {
    if (typeof entry === 'string') {
      return entry;
    }
    const [sql, sent] = entry;
    return [sql, sent.map((parameter) => asSentToPostgres(parameter))];
  });
  return { statements, ...outcome };
};

export const compareRepositories = ({ Original, Ported, rows, rowsOf = {}, cases }) => {
  describe(`${Ported.name} sends the statements of the original`, () => {
    beforeAll(() => jest.useFakeTimers({ now: Date.UTC(2026, 0, 2, 3, 4, 5, 6), toFake: ['Date'] }));
    afterAll(() => jest.useRealTimers());

    it('is another class than the original, with a case per method', () => {
      expect(Ported).not.toBe(Original);
      const methods = Object.getOwnPropertyNames(Ported.prototype).filter((name) => name !== 'constructor');
      expect(Object.keys(cases).sort()).toEqual(methods.sort());
    });

    for (const [method, calls] of Object.entries(cases)) {
      for (const [index, parameters] of calls.entries()) {
        for (const answer of [rowsOf[method] ?? rows, []]) {
          it(`${method} #${index} answered with ${answer.length} rows`, async () => {
            const expected = await observe(Original, method, parameters, answer);
            expect(expected.statements).not.toEqual([]);
            expect(await observe(Ported, method, parameters, answer)).toStrictEqual(expected);
          });
        }
      }
    }
  });
};
