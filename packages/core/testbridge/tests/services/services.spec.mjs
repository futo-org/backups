import { ConnectionService as OriginalConnections } from '@oracle/services/api/connection.service.ts';
import { SessionService as OriginalSessions } from '@oracle/services/api/session.service.ts';
import * as exceptions from '@oracle/utils/exceptions.ts';
import { ConnectionService } from 'src/services/api/connection.service.js';
import { SessionService } from 'src/services/api/session.service.js';
import { randomSource } from '../../js/random.mjs';

const ROUNDS = 1000;
const THROWN = Symbol('thrown');

const describeError = (error) => {
  if (!(error instanceof Error)) {
    return { [THROWN]: error };
  }
  const http = error.getResponse ? [error.getStatus(), error.getResponse()] : [];
  return { [THROWN]: [error.constructor, error.name, error.message, error.code, ...http] };
};

const settle = async (work) => {
  try {
    return await work();
  } catch (error) {
    return describeError(error);
  }
};

const copy = (value) => {
  if (Array.isArray(value)) {
    return value.map((item) => copy(item));
  }
  if (value?.constructor === Object) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]));
  }
  return value;
};

const recording = (answers, log) =>
  new Proxy(
    {},
    {
      get: (_, name) =>
        typeof name === 'string' && name !== 'then' && name !== 'subscribe'
          ? async (...parameters) => {
              const answer = answers[name];
              const result = typeof answer === 'function' ? await settle(async () => answer(...parameters)) : answer;
              log.push([name, parameters.map((value) => (typeof value === 'function' ? 'function' : value)), result]);
              if (result?.[THROWN]) {
                throw answers.failure;
              }
              return copy(result);
            }
          : undefined,
    },
  );

const observe = async (Service, repositories, run) => {
  const log = [];
  const service = new Service(...repositories.map((answers) => recording(answers, log)));
  return { outcome: await settle(() => run(service)), log };
};

const compare = (name, Original, Ported, scenario) => {
  it(`${name} matches the original for ${ROUNDS} random scenarios`, async () => {
    expect(Ported).not.toBe(Original);
    const outcomes = new Set();
    for (let seed = 0; seed < ROUNDS; seed++) {
      const { repositories, run } = scenario(randomSource(seed));
      const expected = await observe(Original, repositories, run);
      const actual = await observe(Ported, repositories, run);
      try {
        expect(actual).toStrictEqual(expected);
      } catch (error) {
        error.message = `seed ${seed}: ${error.message}`;
        throw error;
      }
      outcomes.add(expected.outcome?.[THROWN]?.[2] ?? 'returned');
    }
    expect(outcomes.size).toBeGreaterThan(1);
  });
};

const TEXTS = ['', 'a', 'Привет \u{1F600}', 'line\nbreak "quoted" \\', '\u2028', '__proto__', 'undefined', '$undef'];
const DATES = [new Date(0), new Date(-1), new Date(8.64e15), new Date(Date.UTC(2026, 1, 29))];
const COUNTS = [null, undefined, 0, -0, '0', '', ' 12 ', '9007199254740993', '1e3', 'abc', 3, 0.5, Number.NaN];
const IDS = ['1', '2', '3', 'é'];
const TYPES = ['immich', 'restic', 'standalone', 'desktop', 'unknown', ''];

const failureOf = ({ pick }) =>
  pick([
    Object.assign(new Error('violates'), { code: '23503' }),
    Object.assign(new Error('other'), { code: '23505' }),
    Object.assign(new TypeError('numeric'), { code: 23_503 }),
    new exceptions.ConnectionOwnsRepositoriesException(),
  ]);

const authOf = ({ pick, partial }) => ({
  id: pick(IDS),
  name: 'Ada',
  email: 'ada@futo.org',
  features: { 'connection-restic': pick([true, false]) },
  ...partial({ sessionId: pick([...IDS, null, '']), connectionId: pick([...IDS, null]) }, 0.3),
});

const connectionOf = ({ pick, partial }, extra = {}) => ({
  id: pick(IDS),
  ...partial(
    {
      userId: pick(IDS),
      type: pick(TYPES),
      name: pick(TEXTS),
      createdAt: pick(DATES),
      lastSeenAt: pick([null, ...DATES]),
      ...extra,
      extra: pick([1, null, undefined, { deep: [1, undefined, null] }, new Date(5), 'x']),
    },
    0.15,
  ),
});

const throws = (error) => () => {
  throw error;
};

describe('services', () => {
  compare('SessionService', OriginalSessions, SessionService, (random) => {
    const { pick, list, partial, next } = random;
    const row = () => ({
      id: pick(IDS),
      ...partial(
        {
          kind: pick(['web', 'device', 'other', '', null, undefined]),
          createdAt: pick([null, ...DATES]),
          lastSeenAt: pick([null, ...DATES]),
          lastSeenIp: pick([null, ...TEXTS]),
          userAgent: pick([null, ...TEXTS]),
          connectionId: pick([null, '', 'c']),
          connectionName: pick([null, ...TEXTS]),
          connectionType: pick([null, ...TYPES]),
          extra: pick(TEXTS),
        },
        0.15,
      ),
    });
    const failure = failureOf(random);
    const auth = authOf(random);
    const id = pick(IDS);
    const sessions = {
      failure,
      getActivityByUser: next() < 0.1 ? throws(failure) : list(4, row),
      deleteOwned: next() < 0.1 ? throws(failure) : pick([true, false]),
      deleteOtherWebSessions: next() < 0.1 ? throws(failure) : pick([0, 7, 1e21]),
    };
    const run = pick([
      (sut) => sut.list(auth),
      (sut) => sut.revoke(auth, id),
      (sut) => sut.revokeOtherWebSessions(auth),
    ]);
    return { repositories: [sessions], run };
  });

  compare('ConnectionService', OriginalConnections, ConnectionService, (random) => {
    const { pick, list, next } = random;
    const failure = failureOf(random);
    const auth = authOf(random);
    const id = pick(IDS);
    const owned = { ...connectionOf(random), id, userId: auth.id, type: pick(TYPES) };
    const counts = () => ({
      repositoryCount: pick(COUNTS),
      sessionCount: pick(COUNTS),
      sizeBytes: pick(COUNTS),
      objectCount: pick(COUNTS),
      billableBytes: pick(COUNTS),
    });
    const repository = () => ({
      id: pick(IDS),
      userId: next() < 0.9 ? auth.id : pick(IDS),
      connectionId: pick([...IDS, id, 'default']),
      worm: next() < 0.2,
      name: pick(TEXTS),
      extra: pick(TEXTS),
    });
    const repositories = list(3, repository);
    const connections = {
      failure,
      getById: next() < 0.75 ? owned : pick([undefined, connectionOf(random), throws(failure)]),
      getByUserWithRepositoryCounts: list(4, () => connectionOf(random, counts())),
      getByUser: list(4, () => connectionOf(random, { type: owned.type })),
      getOrCreateDefault: connectionOf(random),
      create: next() < 0.9 ? connectionOf(random, { clientName: pick(TEXTS) }) : throws(failure),
      update: next() < 0.9 ? connectionOf(random, { clientName: pick(TEXTS) }) : throws(failure),
      delete: next() < 0.7 ? undefined : throws(failure),
      deleteWithRepositories: (_, audit) => audit(copy(repositories)),
    };
    const stores = { failure, getByIds: repositories, reparent: undefined };
    const ids = repositories.map((item) => item.id);
    const type = pick(TYPES);
    const run = pick([
      (sut) => sut.list(auth),
      (sut) => sut.create(auth, { type, name: 'new' }),
      (sut) => sut.update(auth, id, {}),
      (sut) => sut.update(auth, id, { name: 'renamed' }),
      (sut) => sut.delete(auth, id, true),
      (sut) => sut.delete(auth, id, false),
      (sut) => sut.deleteWithRepositories({ id: 't', userId: auth.id, validAt: null }, id),
      (sut) => sut.adopt(auth, id, { repositoryIds: ids }),
      (sut) => sut.adopt(auth, id, { repositoryIds: [...ids, 'missing'] }),
    ]);
    return { repositories: [connections, stores], run };
  });
});
