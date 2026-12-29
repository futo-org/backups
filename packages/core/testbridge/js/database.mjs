import { getKyselyConfig } from '@oracle/utils/database.ts';
import { Kysely, sql } from 'kysely';
import process from 'node:process';
import { WRITE_RESULTS } from './differential.mjs';
import { migrate } from './postgres.mjs';

const UUID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/g;
const SEEDED_UUID = /^5eed/;
const MINUTE = 60_000;
const RECENT = 24 * 60 * MINUTE;

export const seededUuid = (table, index) =>
  `5eed${String(table).padStart(4, '0')}-0000-4000-8000-${String(index).padStart(12, '0')}`;

const connect = (database) => new Kysely({ dialect: getKyselyConfig({ database, max: 4 }).dialect });

const describeDate = (date, startedAt) => {
  const distance = date.getTime() - startedAt;
  return Math.abs(distance) < RECENT
    ? `Date(start ${Math.round(distance / MINUTE)} minutes)`
    : `Date(${Number.isNaN(date.getTime()) ? 'invalid' : date.toISOString()})`;
};

const describeValue = (value, startedAt) => {
  const nested = (item) => describeValue(item, startedAt);
  if (value instanceof Date) {
    return describeDate(value, startedAt);
  }
  if (value instanceof Map || value instanceof Set) {
    return `${value.constructor.name}${nested([...value])}`;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => nested(item)).join(', ')}]`;
  }
  if (WRITE_RESULTS.has(value?.constructor?.name)) {
    return 'write result';
  }
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value)
      .map(([key, item]) => `${key}: ${nested(item)}`)
      .join(', ')}}`;
  }
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
};

const withoutRandomUuids = (text) => text.replaceAll(UUID, (uuid) => (SEEDED_UUID.test(uuid) ? uuid : 'random'));

const byContent = (left, right) => (withoutRandomUuids(left) < withoutRandomUuids(right) ? -1 : 1);

const withNamedUuids = (lines) => {
  const names = new Map();
  return lines.map((line) =>
    line.replaceAll(UUID, (uuid) => {
      if (SEEDED_UUID.test(uuid)) {
        return uuid;
      }
      names.set(uuid, names.get(uuid) ?? `random ${names.size + 1}`);
      return names.get(uuid);
    }),
  );
};

const observeScenario = async ({ Repository, database, scenario, tables, startedAt }) => {
  const db = connect(database);
  const lines = [];
  const recordTables = async () => {
    for (const table of tables) {
      const rows = await db.selectFrom(table).selectAll().execute();
      lines.push(`  ${table}:`, ...rows.map((row) => `    ${describeValue(row, startedAt)}`).sort(byContent));
    }
  };
  const step = async (method, ...parameters) => {
    let value;
    try {
      value = await new Repository(db)[method](...parameters);
      const outcome = describeValue(value, startedAt);
      lines.push(`${method} => ${outcome === '[write result]' ? 'undefined' : outcome}`);
    } catch (error) {
      lines.push(`${method} threw ${error.constructor.name} ${error.code}: ${error.message}`);
    }
    await recordTables();
    return value;
  };
  try {
    await recordTables();
    await scenario(step, db);
  } finally {
    await db.destroy();
  }
  return withNamedUuids(lines);
};

export const compareInDatabase = ({ name, seed, repositories }) => {
  describe(`${name} against postgres`, () => {
    const template = `testbridge_${process.pid}_${process.env.JEST_WORKER_ID}`;
    const startedAt = Date.now();
    let server;

    const create = (database, source) =>
      sql`create database ${sql.id(database)} template ${sql.id(source)}`.execute(server);
    const drop = (database) => sql`drop database if exists ${sql.id(database)} with (force)`.execute(server);

    beforeAll(async () => {
      server = connect('postgres');
      await create(template, 'template0');
      const db = connect(template);
      await migrate(db);
      await seed(db, startedAt);
      await sql`vacuum analyze`.execute(db);
      await db.destroy();
    }, 60_000);

    afterAll(async () => {
      await drop(template);
      await server.destroy();
    });

    for (const { Original, Ported, scenarios } of repositories) {
      const observeOn = async (side, Repository, { scenario, tables = [] }) => {
        const database = `${template}_${side}`;
        await create(database, template);
        try {
          return await observeScenario({ Repository, database, scenario, tables, startedAt });
        } finally {
          await drop(database);
        }
      };

      for (const [title, scenario] of Object.entries(scenarios)) {
        it(`${Ported.name} ${title}`, async () => {
          expect(Ported).not.toBe(Original);
          const expected = await observeOn('original', Original, scenario);
          expect(expected).not.toEqual([]);
          expect(await observeOn('ported', Ported, scenario)).toEqual(expected);
        }, 60_000);
      }
    }
  });
};
