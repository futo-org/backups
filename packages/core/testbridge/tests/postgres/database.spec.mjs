import { DatabaseRepository as Original } from '@oracle/repositories/database.repository.ts';
import { Kysely, sql } from 'kysely';
import { DatabaseLock } from 'src/enum.js';
import { env } from 'src/env.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { getKyselyConfig } from 'src/utils/database.js';
import { openDatabase } from '../../js/postgres.mjs';

const LOCK = DatabaseLock.BillingJobs;
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const describeError = ({ name, message, code }) => [name, message, code];
const outcome = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ error: describeError(error) }),
  );

const recordingLogger = () => {
  const lines = [];
  const write =
    (level) =>
    (...parameters) =>
      lines.push([level, ...parameters]);
  return { lines, debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') };
};

const readSchema = async (db) => {
  const statements = {
    columns: sql`select table_name, ordinal_position, column_name, data_type, udt_name, column_default, is_nullable
      from information_schema.columns where table_schema = 'public' order by 1, 2`,
    constraints: sql`select conrelid::regclass::text as "table", conname, pg_get_constraintdef(oid) as definition
      from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2`,
    indexes: sql`select indexname, indexdef from pg_indexes where schemaname = 'public' order by 1`,
    triggers: sql`select tgname, pg_get_triggerdef(oid) as definition from pg_trigger where not tgisinternal order by 1`,
    functions: sql`select proname, pg_get_functiondef(oid) as definition from pg_proc
      where pronamespace = 'public'::regnamespace and prokind = 'f' order by 1`,
    enums: sql`select typname, enumlabel from pg_enum join pg_type on pg_type.oid = enumtypid order by 1, enumsortorder`,
    migrations: sql`select name from kysely_migrations order by name`,
  };
  const schema = {};
  for (const [name, statement] of Object.entries(statements)) {
    schema[name] = (await statement.execute(db)).rows;
  }
  return schema;
};

describe('DatabaseRepository without a server', () => {
  const saved = env.POSTGRES_PORT;

  afterAll(() => {
    env.POSTGRES_PORT = saved;
  });

  it('reports the connection that was refused', async () => {
    env.POSTGRES_PORT = 1;
    const outcomes = [];
    for (const Repository of [Original, DatabaseRepository]) {
      const logger = recordingLogger();
      const db = Repository === Original ? new Kysely({ ...getKyselyConfig(), log: () => {} }) : env.POSTGRES_DATABASE;
      const repository = new Repository(db, logger);
      const work = [
        repository.withLock(LOCK, () => Promise.resolve(1)),
        repository.withLock(LOCK, 'key', () => Promise.resolve(1)),
        repository.tryWithLock(LOCK, () => Promise.resolve()),
        repository.runMigrations(),
      ];
      outcomes.push({ results: await Promise.all(work.map((running) => outcome(running))), lines: logger.lines });
    }
    expect(outcomes[1]).toStrictEqual(outcomes[0]);
    expect(outcomes[0].results[0].error).toBeDefined();
  });
});

describe('DatabaseRepository', () => {
  const lanes = [];

  beforeAll(async () => {
    for (const [Repository, isNative] of [
      [Original, false],
      [DatabaseRepository, false],
      [DatabaseRepository, true],
    ]) {
      const database = await openDatabase({ migrated: false });
      const logger = recordingLogger();
      const db = isNative ? database.name : database.db;
      lanes.push({ ...database, logger, repository: new Repository(db, logger) });
    }
  });

  afterAll(async () => {
    await Promise.all(lanes.map(({ drop }) => drop()));
  });

  const repositories = () => lanes.map(({ repository }) => repository);
  const expectSame = async (work) => {
    const [original, ...ported] = lanes;
    const expected = await work(original);
    for (const lane of ported) {
      expect(await work(lane)).toStrictEqual(expected);
    }
    return expected;
  };

  it('is another class than the original', () => {
    expect(DatabaseRepository).not.toBe(Original);
  });

  it.each([[[LOCK]], [[LOCK, 'user-1']], [[LOCK, '']], [[LOCK, 'é😀']]])(
    'returns what the callback returns, or its error, with %j',
    async (lock) => {
      const failure = new RangeError('stop');
      for (const value of [undefined, null, 0, 'text', { a: [1, new Date(5)] }]) {
        await expectSame(({ repository }) => outcome(repository.withLock(...lock, () => Promise.resolve(value))));
      }
      for (const repository of repositories()) {
        await expect(repository.withLock(...lock, () => Promise.reject(failure))).rejects.toBe(failure);
        await expect(repository.withLock(...lock, () => Promise.resolve('free'))).resolves.toBe('free');
      }
    },
  );

  it('excludes every other holder of the lock, in TypeScript and in Rust', async () => {
    const [original, ported] = repositories();
    for (const key of [[], ['user-1']]) {
      const events = [];
      const work = (name) => async () => {
        events.push(`${name} in`);
        await pause(20);
        events.push(`${name} out`);
      };
      await Promise.all(
        [original, ported, original, ported, ported].map((repository, index) =>
          repository.withLock(LOCK, ...key, work(index)),
        ),
      );
      expect(events).toHaveLength(10);
      for (let index = 0; index < events.length; index += 2) {
        expect(events[index + 1]).toBe(events[index].replace('in', 'out'));
      }
    }
  });

  it.each([
    [[LOCK], [LOCK, 'a']],
    [
      [LOCK, 'a'],
      [LOCK, 'b'],
    ],
    [[LOCK], [DatabaseLock.Migrations]],
  ])('does not make %j and %j wait for each other', async (first, second) => {
    const [original, ported] = repositories();
    for (const [holder, other] of [
      [original, ported],
      [ported, original],
    ]) {
      const nested = holder.withLock(...first, () => other.withLock(...second, () => Promise.resolve('both')));
      await expect(nested).resolves.toBe('both');
    }
  });

  it('skips the callback of tryWithLock while somebody else holds the lock', async () => {
    const [original, ported] = repositories();
    for (const [holder, other] of [
      [original, ported],
      [ported, original],
      [ported, ported],
    ]) {
      const calls = [];
      await holder.withLock(LOCK, async () => {
        expect(await other.tryWithLock(LOCK, async () => calls.push('held'))).toBeUndefined();
        expect(await other.tryWithLock(DatabaseLock.Migrations, async () => calls.push('other'))).toBeUndefined();
      });
      await other.tryWithLock(LOCK, async () => calls.push('free'));
      expect(calls).toEqual(['other', 'free']);
    }
  });

  it('releases the lock after the callback of tryWithLock failed', async () => {
    const failure = new Error('stop');
    for (const repository of repositories()) {
      await expect(repository.tryWithLock(LOCK, () => Promise.reject(failure))).rejects.toBe(failure);
      const calls = [];
      for (const other of repositories()) {
        await other.tryWithLock(LOCK, async () => calls.push('free'));
      }
      expect(calls).toEqual(lanes.map(() => 'free'));
    }
  });

  // The process of the original ends here, with an exception nobody can catch.
  it('survives losing the connection that holds the lock', async () => {
    const { db } = lanes[0];
    for (const { repository } of lanes.slice(1)) {
      for (const method of ['withLock', 'tryWithLock']) {
        const cut = async () => {
          await sql`select pg_terminate_backend(pid) from pg_locks
            where locktype = 'advisory' and objid = ${LOCK}`.execute(db);
        };
        const { error } = await outcome(repository[method](LOCK, cut));
        expect(error).toBeDefined();
        await expect(repository.withLock(LOCK, () => Promise.resolve('again'))).resolves.toBe('again');
      }
    }
  });

  const inMode = async (mode, work) => {
    const saved = env.NODE_ENV;
    process.env.NODE_ENV = env.NODE_ENV = mode;
    try {
      return await work();
    } finally {
      process.env.NODE_ENV = env.NODE_ENV = saved;
    }
  };

  const migrate = async ({ repository, logger }) => {
    logger.lines.length = 0;
    return { result: await outcome(repository.runMigrations()), lines: [...logger.lines] };
  };

  it('reports a migration that fails, and leaves the database empty', async () => {
    for (const { db } of lanes) {
      await sql`create table users (id int)`.execute(db);
    }
    const { result, lines } = await inMode('production', () => expectSame(migrate));
    expect(result.error[2]).toBe('42P07');
    expect(lines.map(([level]) => level)).toEqual(['debug', 'error', 'error']);
    const { result: ignored } = await inMode('development', () => expectSame(migrate));
    expect(ignored).toEqual({ value: undefined });
    await expectSame(async ({ db }) => (await sql`select * from kysely_migrations`.execute(db)).rows);
    for (const { db } of lanes) {
      await sql`drop table users`.execute(db);
    }
  });

  it('creates the schema of the original with the same log', async () => {
    const { lines } = await expectSame(migrate);
    expect(lines.length).toBeGreaterThan(10);
    const schema = await expectSame(({ db }) => readSchema(db));
    expect(schema.migrations).toHaveLength(lines.length - 2);
    expect((await expectSame(migrate)).lines).toHaveLength(2);
  }, 60_000);

  it('refuses an unknown migration, except in development', async () => {
    const mode = env.NODE_ENV;
    for (const { db } of lanes) {
      await sql`insert into kysely_migrations (name, timestamp) values ('19990101-Gone', 'x')`.execute(db);
    }
    const refused = await inMode('production', () => expectSame(migrate));
    expect(refused.result.error[1]).toContain('19990101-Gone');
    const { result, lines } = await inMode('development', () => expectSame(migrate));
    expect(result).toEqual({ value: undefined });
    expect(lines.map(([level]) => level)).toEqual(['debug', 'error', 'warn', 'info']);
  });

  it('lets TypeScript and Rust migrate one database at the same time', async () => {
    const { db, drop } = await openDatabase({ migrated: false });
    const runs = [Original, DatabaseRepository].map((Repository) => {
      const logger = recordingLogger();
      return { logger, repository: new Repository(db, logger) };
    });
    const results = await Promise.all(runs.map((run) => migrate(run)));
    expect(results.map(({ result }) => result)).toEqual([{ value: undefined }, { value: undefined }]);
    expect(await readSchema(db)).toBeDefined();
    await Promise.all(runs.map(({ repository }) => outcome(repository.shutdown())));
    await drop();
  }, 60_000);

  it('closes both pools on shutdown', async () => {
    await expectSame(({ repository }) => outcome(repository.shutdown()));
    const { result } = await inMode('production', () => expectSame(migrate));
    expect(result.error).toBeDefined();
    const { error } = await expectSame(({ repository }) =>
      outcome(repository.withLock(LOCK, () => Promise.resolve(1))),
    );
    expect(error).toBeDefined();
    await expectSame(({ repository }) => outcome(repository.shutdown()));
  });
});
