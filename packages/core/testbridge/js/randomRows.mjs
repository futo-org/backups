import { jest } from '@jest/globals';
import { inspect } from 'node:util';
import { stopDate } from './clock.mjs';
import { randomSource } from './random.mjs';
import { recordingDatabase } from './recording.mjs';

const NAME = '"([^"]+)"';

const selectionOf = (sql) => {
  const returning = sql.split(' returning ')[1];
  if (returning) {
    return returning;
  }
  const start = /^select (?:distinct )?/.exec(sql)?.[0];
  if (!start) {
    return undefined;
  }
  let depth = 0;
  for (let index = start.length; index < sql.length; index++) {
    depth += { '(': 1, ')': -1 }[sql[index]] ?? 0;
    if (depth === 0 && sql.startsWith(' from ', index)) {
      return sql.slice(start.length, index);
    }
  }
  return undefined;
};

const splitColumns = (selection) => {
  const columns = [''];
  let depth = 0;
  for (const character of selection) {
    depth += { '(': 1, ')': -1 }[character] ?? 0;
    if (character === ',' && depth === 0) {
      columns.push('');
    } else {
      columns[columns.length - 1] += character;
    }
  }
  return columns.map((column) => column.trim());
};

const columnNames = (sql, tables) => {
  const selection = selectionOf(sql);
  if (selection === undefined) {
    return [];
  }
  const main = new RegExp(`(?:from|into|update) ${NAME}`).exec(sql)[1];
  return splitColumns(selection).flatMap((column) => {
    if (column.endsWith('*')) {
      return tables[new RegExp(`^${NAME}\\.`).exec(column)?.[1] ?? main];
    }
    return [...column.matchAll(new RegExp(NAME, 'g'))].at(-1)[1];
  });
};

const observe = async (Repository, seed, scenario, { tables, value, limit = 3 }) => {
  const random = randomSource(seed);
  const { method, parameters } = scenario(random);
  const { db, log } = recordingDatabase((sql) => {
    const names = columnNames(sql, tables);
    if (names.length === 0) {
      return [];
    }
    return random.list(limit, () => Object.fromEntries(names.map((name) => [name, value(name, random)])));
  });
  const outcome = { method };
  try {
    outcome.value = await new Repository(db)[method](...parameters);
  } catch (error) {
    outcome.error = [error.constructor.name, error.message];
  }
  return { log, ...outcome };
};

/** Answers every statement of random calls with random rows of the columns it selects. */
export const compareRandomRows = ({ Original, Ported, scenarios, rounds = 300, ...answers }) => {
  describe(`${Ported.name} does the same with random rows`, () => {
    beforeAll(() => stopDate(Date.UTC(2026, 0, 2, 3, 4, 5, 6)));
    afterAll(() => jest.useRealTimers());

    it('is another class than the original, with a scenario per method', () => {
      expect(Ported).not.toBe(Original);
      const methods = Object.getOwnPropertyNames(Ported.prototype).filter((name) => name !== 'constructor');
      expect(Object.keys(scenarios).sort()).toEqual(methods.sort());
    });

    it.each(Object.entries(scenarios))('%s', async (method, parametersOf) => {
      const scenario = (random) => ({ method, parameters: parametersOf(random) });
      const transcripts = new Set();
      for (let seed = 0; seed < rounds; seed++) {
        const expected = await observe(Original, seed, scenario, answers);
        const actual = await observe(Ported, seed, scenario, answers);
        try {
          expect(actual).toStrictEqual(expected);
          expect(inspect(actual.value, { depth: Infinity })).toBe(inspect(expected.value, { depth: Infinity }));
        } catch (error) {
          error.message = `seed ${seed}: ${error.message}`;
          throw error;
        }
        transcripts.add(expected.log.map((entry) => (typeof entry === 'string' ? entry : entry[0])).join('\n'));
      }
      expect(transcripts.has('')).toBe(false);
    });
  });
};
