import { jest } from '@jest/globals';
import { env } from '@oracle/env.ts';
import { DiscordRepository as OriginalDiscord } from '@oracle/repositories/discord.repository.ts';
import { DiscordInviteRepository as OriginalInvites } from '@oracle/repositories/discordInvite.repository.ts';
import { DiscordLinkRepository as OriginalLinks } from '@oracle/repositories/discordLink.repository.ts';
import { sql } from 'kysely';
import { DiscordRepository } from 'src/repositories/discord.repository.js';
import { DiscordInviteRepository } from 'src/repositories/discordInvite.repository.js';
import { DiscordLinkRepository } from 'src/repositories/discordLink.repository.js';
import { stopDate } from '../../js/clock.mjs';
import { dumpTables, makeRepeatable, openDatabase } from '../../js/postgres.mjs';
import { randomSource } from '../../js/random.mjs';

const uuid = (kind, index = 0) => `${kind}0000000-0000-4000-8000-00000000000${index}`;
const USERS = [0, 1, 2].map((index) => uuid('a', index));
const NOBODY = uuid('9');
const PAST = new Date(Date.UTC(2001, 0, 1));
const FUTURE = new Date(Date.UTC(2100, 0, 1));
const TABLES = [
  'discordInviteBatches',
  'discordLinkRequests',
  'discordLinks',
  'discordTicketFeatureGrants',
  'discordTickets',
  'userAllowlist',
  'userFeatureFlagOverride',
];

const original = (db) => ({
  discord: new OriginalDiscord(db),
  invites: new OriginalInvites(db),
  links: new OriginalLinks(db),
});
const ported = (db) => ({
  discord: new DiscordRepository(db),
  invites: new DiscordInviteRepository(db),
  links: new DiscordLinkRepository(db),
});

const outcomeOf = async (work) => {
  try {
    return { value: await work() };
  } catch ({ name, message, code }) {
    return { error: { name, message, code } };
  }
};

const seedUsers = async (db) => {
  await sql`truncate users, "testingGroups", ${sql.join(TABLES.map((table) => sql.table(table)))} cascade`.execute(db);
  await db
    .insertInto('users')
    .values(
      USERS.map((id, index) => ({
        id,
        sub: `s${index}`,
        name: `N${index}`,
        email: `u${index}@x.y`,
        disabled: index === 2,
      })),
    )
    .execute();
  await db
    .insertInto('testingGroups')
    .values({ id: uuid('b'), name: 'g', discordTesterRole: true })
    .execute();
  await db
    .insertInto('testingGroupMembers')
    .values(USERS.slice(1).map((userId) => ({ userId, testingGroupId: uuid('b'), addedBy: 's' })))
    .execute();
  await db
    .insertInto('connections')
    .values([1, 2].map((index) => ({ userId: USERS[0], type: 'immich', name: `n${index}`, clientName: 'c' })))
    .execute();
};

const FLAGS = ['connection-restic', 'support-log-streaming'];
const THREADS = ['t_1', 't%2', "t'3"];

/** One random call. `known` holds the ids both databases have given out so far. */
const randomCall = ({ pick, partial }, known) => {
  const user = () => pick([...USERS, ...USERS, NOBODY]);
  const person = () => pick(['d1', 'd2', 'd3', 'd4', 'é "\\', '']);
  const name = () => pick(['n', 'Ünï \u{1F600}', '']);
  const code = () => pick(['c1', 'c2', 'c3', 'c4', 'c5']);
  const expiresAt = () => pick([PAST, FUTURE, FUTURE, FUTURE]);
  const idOf = (kind) => pick([...known[kind], ...known[kind], NOBODY]);
  const batch = () => idOf('batches');
  const ticket = () => idOf('tickets');
  const flag = () => pick(FLAGS);
  const thread = () => pick(THREADS);
  const invalid = pick(['x', '']);
  const calls = [
    [
      'discord',
      'createRequest',
      { code: code(), discordUserId: person(), discordUsername: name(), expiresAt: expiresAt() },
    ],
    ['discord', 'getRequestByCode', code()],
    ['discord', 'deleteExpiredRequests'],
    ['discord', 'consumeInviteRequest', code()],
    ['discord', 'consumeInviteRequest', code()],
    ['discord', 'getLinkByDiscordUserId', person()],
    ['discord', 'getLinkByUserId', pick([user(), invalid])],
    ['discord', 'link', idOf('requests'), user(), person(), name()],
    ['discord', 'link', idOf('requests'), user(), person(), name()],
    ['discord', 'linkDirect', user(), person(), name()],
    ['discord', 'updateUsername', person(), name()],
    [
      'discord',
      'createBatch',
      { guildId: 'g', channelId: 'c', maxClaims: pick([0, 1, 2, 3]), createdByDiscordUserId: person() },
    ],
    ['discord', 'setBatchMessage', pick([batch(), batch(), invalid]), pick(['m', ''])],
    ...Array.from({ length: 5 }, () => [
      'discord',
      'claimInvite',
      person(),
      name(),
      pick([batch(), batch(), batch(), null]),
      pick(['i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7', 'i8']),
      { code: code(), expiresAt: expiresAt() },
    ]),
    ['discord', 'listInviteBatches'],
    ['discord', 'getInviteBatch', pick([batch(), batch(), invalid])],
    [
      'discord',
      'createTicket',
      {
        threadId: thread(),
        staffThreadId: pick([null, thread()]),
        freshdeskTicketId: pick(['f1', 'f2']),
        discordUserId: person(),
        userId: pick([null, user()]),
        lastMirroredMessageId: pick([null, 'm']),
        lastStaffMirroredMessageId: null,
      },
    ],
    ['discord', 'getTicketByThread', thread()],
    ['discord', 'getTicketByFreshdeskId', pick(['f1', 'f2'])],
    ['discord', 'listOpenTickets'],
    [
      'discord',
      'updateTicket',
      pick([ticket(), ticket(), invalid]),
      partial(
        {
          emailSubscribed: pick([true, false]),
          lastMirroredMessageId: pick(['1', '']),
          lastStaffMirroredMessageId: '2',
          lastFreshdeskConversationId: '3',
          closedAt: pick([null, FUTURE]),
        },
        0.5,
      ),
    ],
    ...Array.from({ length: 2 }, () => ['discord', 'grantTicketFeature', thread(), user(), flag()]),
    ...Array.from({ length: 2 }, () => ['discord', 'revokeTicketFeature', thread(), flag()]),
    ['discord', 'listTicketFeatureGrants', flag()],
    ['discord', 'listUngrantedTesters'],
    ['discord', 'listUnwelcomedTesters'],
    ['discord', 'markTesterRoleGranted', person(), pick([true, false])],
    ['discord', 'markTesterWelcomed', person()],
    ['discord', 'getUserSummary', pick([user(), invalid])],
    ['invites', 'listClaims'],
    ['invites', 'getClaim', person()],
    ['invites', 'deleteClaim', pick([idOf('claims'), idOf('claims'), invalid]), person()],
    ['invites', 'listBatches'],
    ['invites', 'getBatch', pick([batch(), batch(), invalid])],
    ['invites', 'cancelBatch', pick([batch(), batch(), invalid]), pick([true, false])],
    ['links', 'getByUserId', pick([user(), invalid])],
    ['links', 'link', user(), person(), name()],
    ['links', 'unlink', user()],
  ];
  return pick(calls);
};

const overrideFlag = async (db, { pick }) => {
  const [userId, flag, setBy, value] = [
    pick(USERS),
    pick(FLAGS),
    pick(['staff', 'discord-ticket:t_1']),
    pick([true, false]),
  ];
  await db
    .insertInto('userFeatureFlagOverride')
    .values({ userId, flag, value, setBy, reason: 'r' })
    .onConflict((conflict) => conflict.columns(['userId', 'flag']).doUpdateSet({ setBy, value }))
    .execute();
};

const dump = async (db) => {
  // `clock_timestamp()` is another moment in each database.
  await sql`update "userAllowlist" set "inviteUsedAt" = ${PAST} where "inviteUsedAt" > ${PAST}`.execute(db);
  return dumpTables(db, TABLES);
};

describe('Discord repositories on PostgreSQL', () => {
  const left = {};
  const right = {};

  beforeAll(async () => {
    stopDate(Date.UTC(2026, 11, 3, 4, 5, 6, 700));
    for (const side of [left, right]) {
      Object.assign(side, await openDatabase());
      await makeRepeatable(side.db);
    }
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    await left.drop();
    await right.drop();
  });

  it.each([
    ['bridged', true],
    ['native', true],
    ['native', false],
  ])(
    'answers and stores the same as the original, %s, recycling %j',
    async (kind, isRecycling) => {
      const isEnabled = env.DISCORD_INVITE_RECYCLING_ENABLED;
      Object.assign(env, { DISCORD_INVITE_RECYCLING_ENABLED: isRecycling });
      const [expected, actual] = [original(left.db), ported(kind === 'native' ? right.name : right.db)];
      const seen = new Map();
      for (let seed = 0; seed < 25; seed++) {
        const random = randomSource(seed);
        const known = { batches: [], tickets: [], requests: [], claims: [] };
        for (const { db } of [left, right]) {
          await sql`alter sequence parity restart`.execute(db);
          await seedUsers(db);
        }
        const history = [];
        for (let step = 0; step < 60; step++) {
          if (random.next() < 0.03) {
            const choice = random.next() * 1e6;
            await overrideFlag(left.db, randomSource(choice));
            await overrideFlag(right.db, randomSource(choice));
          }
          const [repository, method, ...parameters] = randomCall(random, known);
          history.push([method, ...parameters]);
          const given = await outcomeOf(() => expected[repository][method](...parameters));
          const got = await outcomeOf(() => actual[repository][method](...parameters));
          const rows = await dump(left.db);
          try {
            expect(got).toStrictEqual(given);
            expect(await dump(right.db)).toStrictEqual(rows);
          } catch (error) {
            error.message = `seed ${seed}, ${JSON.stringify(history.slice(-6))}: ${error.message}`;
            throw error;
          }
          const result = given.error ? given.error.code : (given.value?.status ?? typeof given.value);
          seen.set(method, (seen.get(method) ?? new Set()).add(result));
          Object.assign(known, {
            batches: rows.discordInviteBatches.map(({ id }) => id),
            tickets: rows.discordTickets.map(({ id }) => id),
            requests: rows.discordLinkRequests.map(({ id }) => id),
            claims: rows.userAllowlist.map(({ id }) => id),
          });
        }
      }
      Object.assign(env, { DISCORD_INVITE_RECYCLING_ENABLED: isEnabled });
      const statuses = ['cancelled', 'exhausted', 'linked', 'ok', 'unknownBatch', 'used'];
      expect([...seen.get('claimInvite')].filter((status) => statuses.includes(status)).sort()).toEqual(statuses);
      expect(seen.get('consumeInviteRequest')).toContain('object');
      expect(seen.get('link')).toContain('23503');
    },
    300_000,
  );
});

describe('Discord repositories under concurrency', () => {
  const BATCH = uuid('c');
  const OTHER_BATCH = uuid('c', 1);
  const [CLAIM, REQUEST] = [uuid('d'), uuid('e')];
  const [FLAG] = FLAGS;
  const invite = (code) => ({ code, expiresAt: FUTURE });
  const calls = {
    claimInvite: ({ discord }) => discord.claimInvite('d1', 'n', OTHER_BATCH, 'i9', invite('c9')),
    consumeInviteRequest: ({ discord }) => discord.consumeInviteRequest('c1'),
    'link of a request': ({ discord }) => discord.link(REQUEST, USERS[1], 'd1', 'n'),
    linkDirect: ({ discord }) => discord.linkDirect(USERS[1], 'd1', 'n'),
    getInviteBatch: ({ discord }) => discord.getInviteBatch(BATCH),
    listInviteBatches: ({ discord }) => discord.listInviteBatches(),
    grantTicketFeature: ({ discord }) => discord.grantTicketFeature('t2', USERS[0], FLAG),
    revokeTicketFeature: ({ discord }) => discord.revokeTicketFeature('t1', FLAG),
    updateTicket: ({ discord }) => discord.updateTicket(uuid('f'), { closedAt: FUTURE }),
    deleteClaim: ({ invites }) => invites.deleteClaim(CLAIM, 'd1'),
    cancelBatch: ({ invites }) => invites.cancelBatch(BATCH, true),
    link: ({ links }) => links.link(USERS[1], 'd1', 'n'),
    unlink: ({ links }) => links.unlink(USERS[0]),
  };
  const key = (text) => sql`select pg_advisory_xact_lock(hashtext(${text}))`;
  const row = (table, column, value) =>
    sql`select 1 from ${sql.table(table)} where ${sql.ref(column)} = ${value} for update`;
  const locks = {
    'the Discord user': key('d1'),
    'the user': key(USERS[0]),
    'the other user': key(USERS[1]),
    'the batch': key(BATCH),
    'the other batch': key(OTHER_BATCH),
    'the flag': key(`discord-ticket:${FLAG}:${USERS[0]}`),
    'the claim': row('userAllowlist', 'id', CLAIM),
    'the request': row('discordLinkRequests', 'code', 'c1'),
    'the link': row('discordLinks', 'userId', USERS[0]),
    'the batch row': row('discordInviteBatches', 'id', BATCH),
    'the ticket': row('discordTickets', 'threadId', 't1'),
    'the override': row('userFeatureFlagOverride', 'userId', USERS[0]),
    'the grant': row('discordTicketFeatureGrants', 'userId', USERS[0]),
  };

  let database;
  let implementations;

  beforeAll(async () => {
    database = await openDatabase();
    const { db, name } = database;
    implementations = { original: original(db), bridged: ported(db), native: ported(name) };
  }, 60_000);
  afterAll(() => database.drop());

  const reset = async () => {
    const { db } = database;
    await seedUsers(db);
    const batch = { guildId: 'g', channelId: 'c', messageId: 'm', maxClaims: 5, createdByDiscordUserId: 'd' };
    await db
      .insertInto('discordInviteBatches')
      .values([BATCH, OTHER_BATCH].map((id) => ({ id, ...batch })))
      .execute();
    const person = { discordUserId: 'd1', discordUsername: 'n' };
    await db
      .insertInto('userAllowlist')
      .values({ ...person, id: CLAIM, inviteCode: 'i1', invited: true, batchId: BATCH })
      .execute();
    await db
      .insertInto('discordLinkRequests')
      .values([
        { ...person, id: uuid('e', 1), ...invite('c1'), allowlistId: CLAIM },
        { ...person, id: REQUEST, ...invite('c2'), allowlistId: null },
      ])
      .execute();
    await db
      .insertInto('discordLinks')
      .values({ userId: USERS[0], discordUserId: 'd2', discordUsername: 'n' })
      .execute();
    await db
      .insertInto('discordTickets')
      .values({ id: uuid('f'), threadId: 't1', freshdeskTicketId: 'f1', discordUserId: 'd1' })
      .execute();
    await db
      .insertInto('userFeatureFlagOverride')
      .values({ userId: USERS[0], flag: FLAG, value: true, setBy: 'discord-ticket:t1', reason: 'r' })
      .execute();
    await db
      .insertInto('discordTicketFeatureGrants')
      .values({ threadId: 't1', userId: USERS[0], flag: FLAG })
      .execute();
  };

  const waitingStatement = async () => {
    const { rows } = await sql`select query, array(
        select objid::text from pg_locks where locktype = 'advisory' and granted and pg_locks.pid = activity.pid order by 1
      ) as held
      from pg_stat_activity activity
      where datname = current_database() and wait_event_type = 'Lock'`.execute(database.db);
    return rows[0];
  };

  const runWhileLocked = async (repositories, work, lock) => {
    let isSettled = false;
    let blocked;
    let running;
    await database.db.transaction().execute(async (transaction) => {
      await lock.execute(transaction);
      running = outcomeOf(() => work(repositories)).finally(() => (isSettled = true));
      while (!isSettled && !blocked) {
        // The server may show the wait before it shows the statement that waits.
        blocked = (await waitingStatement()) && (await waitingStatement());
      }
    });
    const { value, error } = await running;
    const statement = blocked && [blocked.query.toLowerCase().replaceAll(/\s+/g, ' '), blocked.held];
    return { blocked: statement, result: error ?? value?.status ?? typeof value };
  };

  it.each(Object.entries(calls))(
    '%s waits where the original waits',
    async (_, work) => {
      const waits = { original: {}, bridged: {}, native: {} };
      for (const [held, lock] of Object.entries(locks)) {
        for (const [name, repositories] of Object.entries(implementations)) {
          await reset();
          waits[name][held] = await runWhileLocked(repositories, work, lock);
        }
      }
      expect(Object.values(waits.original).filter(({ blocked }) => blocked).length).toBeGreaterThan(0);
      expect(waits.bridged).toEqual(waits.original);
      expect(waits.native).toEqual(waits.original);
    },
    60_000,
  );

  const mixed = (count) => Array.from({ length: count }, (_, index) => Object.values(implementations)[index % 3]);

  it('never gives out more invites than a batch has', async () => {
    await reset();
    const claims = await Promise.all(
      mixed(30).map(({ discord }, index) =>
        discord.claimInvite(`p${index}`, 'n', OTHER_BATCH, `x${index}`, invite(`y${index}`)),
      ),
    );
    expect(
      claims
        .filter(({ status }) => status === 'ok')
        .map(({ remaining }) => remaining)
        .sort(),
    ).toEqual([0, 1, 2, 3, 4]);
    expect(claims.filter(({ status }) => status === 'exhausted')).toHaveLength(25);
  });

  it('gives out no invite of a batch cancelled at the same time', async () => {
    for (let round = 0; round < 10; round++) {
      await reset();
      const work = mixed(24).map(({ discord, invites }, index) =>
        index === 3 + round
          ? invites.cancelBatch(OTHER_BATCH, true)
          : discord.claimInvite(`p${index}`, 'n', OTHER_BATCH, `x${index}`, invite(`y${index}`)),
      );
      await Promise.all(work);
      const left = await implementations.native.invites.listClaims();
      expect(left.filter(({ batchId }) => batchId === OTHER_BATCH)).toEqual([]);
    }
  });

  it('keeps one link per user and Discord user, whoever links first', async () => {
    for (let round = 0; round < 10; round++) {
      await reset();
      const links = mixed(30).map(({ discord, links }, index) => {
        const parameters = [USERS[index % 3], `d${(index * 7 + round) % 4}`, `n${index}`];
        return index % 2 ? discord.linkDirect(...parameters) : links.link(...parameters);
      });
      const outcomes = await Promise.all(links.map((link) => outcomeOf(() => link)));
      expect(outcomes.filter(({ error }) => error)).toEqual([]);
    }
  });

  it.each(['40P01', '40001', '23505'])('repeats the work that fails with %s as often as the original', async (code) => {
    const { db } = database;
    await sql`create sequence attempts`.execute(db);
    await sql`create function fail_early() returns trigger language plpgsql as $$ begin
      if nextval('attempts') <= (select last_value from failures) then
        raise exception 'failure' using errcode = ${sql.lit(code)};
      end if;
      return new;
    end $$`.execute(db);
    await sql`create sequence failures`.execute(db);
    await sql`create trigger fail before insert on "discordLinks" execute function fail_early()`.execute(db);
    const work = {
      link: ({ discord }) => discord.link(REQUEST, USERS[1], 'd1', 'n'),
      linkDirect: ({ discord }) => discord.linkDirect(USERS[1], 'd1', 'n'),
      'link of an admin': ({ links }) => links.link(USERS[1], 'd1', 'n'),
    };
    const outcomes = { original: [], bridged: [], native: [] };
    for (const [name, repositories] of Object.entries(implementations)) {
      for (const [method, run] of Object.entries(work)) {
        for (let failures = 1; failures < 6; failures++) {
          await sql`alter table "discordLinks" disable trigger fail`.execute(db);
          await reset();
          await sql`select setval('attempts', 1, false), setval('failures', ${sql.lit(failures)})`.execute(db);
          await sql`alter table "discordLinks" enable trigger fail`.execute(db);
          const { value, error } = await outcomeOf(() => run(repositories));
          const { rows } = await sql`select last_value from attempts`.execute(db);
          outcomes[name].push([method, failures, rows[0].last_value, error ?? value.discordUserId]);
        }
      }
    }
    await sql`drop function fail_early cascade`.execute(db);
    await sql`drop sequence attempts, failures`.execute(db);
    expect(outcomes.original.some(([, , attempts]) => attempts > 1)).toBe(code === '40P01');
    expect(outcomes.bridged).toEqual(outcomes.original);
    expect(outcomes.native).toEqual(outcomes.original);
  });

  it('redeems an invite once', async () => {
    for (let round = 0; round < 10; round++) {
      await reset();
      const redeemed = await Promise.all(mixed(12).map(({ discord }) => discord.consumeInviteRequest('c1')));
      expect(redeemed.filter((request) => request !== undefined)).toHaveLength(1);
    }
  });
});
