import { jest } from '@jest/globals';
import { recordingDatabase } from './recording.mjs';

const WRITE_RESULTS = new Set(['DeleteResult', 'InsertResult', 'UpdateResult']);

const withoutWriteResults = (value) =>
  Array.isArray(value) && value.some((item) => WRITE_RESULTS.has(item?.constructor?.name)) ? undefined : value;

const UUID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

const escapeElement = (element) => element.replaceAll('\\', String.raw`\\`).replaceAll('"', String.raw`\"`);

// postgres.js sends an array as this text, which is what the Rust port binds.
const arrayLiteral = (elements) => `{${elements.map((element) => `"${escapeElement(element)}"`).join(',')}}`;

const namedUuids = () => {
  const names = new Map();
  const rename = (value) => {
    if (typeof value === 'string' && UUID.test(value)) {
      names.set(value, names.get(value) ?? `uuid ${names.size + 1}`);
      return names.get(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => rename(item));
    }
    return value?.constructor === Object
      ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rename(item)]))
      : value;
  };
  return rename;
};

const bound = (parameter) => (Array.isArray(parameter) ? arrayLiteral(parameter) : parameter);

const observe = async (Repository, method, parameters, rows) => {
  const { db, log } = recordingDatabase((sql) => structuredClone(typeof rows === 'function' ? rows(sql) : rows));
  const outcome = {};
  try {
    outcome.value = withoutWriteResults(await new Repository(db)[method](...parameters));
  } catch (error) {
    outcome.error = [error.constructor.name, error.message];
  }
  const statements = log.map((entry) =>
    typeof entry === 'string' ? entry : [entry[0], entry[1].map((parameter) => bound(parameter))],
  );
  return namedUuids()({ statements, ...outcome });
};

export const compareRepositories = ({ Original, Ported, rows, rowsOf = {}, cases, answers = {}, silent = {} }) => {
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
        for (const answer of [rowsOf[method] ?? rows, [], ...(answers[method] ?? [])]) {
          const title = typeof answer === 'function' ? answer.name : `${answer.length} rows`;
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
