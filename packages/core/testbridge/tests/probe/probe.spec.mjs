import { jest } from '@jest/globals';
import { BadGatewayException, HttpException, Logger, NotFoundException } from '@nestjs/common';
import { firstValueFrom, lastValueFrom, toArray } from 'rxjs';
import { recordingDatabase } from '../../js/recording.mjs';
import { ProbeCollaborator, ProbeRepository, ProbeService, slug, slugLater } from './probe.mjs';

const item = (id, extra = {}) => ({ id, size: 1, note: null, ...extra });

const setup = (overrides = {}) => {
  const collaborator = {
    join: jest.fn((...words) => words.join('|')),
    load: jest.fn(async (id) => item(id)),
    lease: jest.fn((work) => work({ id: 'mock', renew: () => 1 })),
    watch: jest.fn(),
    closed: jest.fn(),
    ...overrides,
  };
  return { collaborator, sut: new ProbeService(collaborator) };
};

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('calls', () => {
  it('omits trailing optional arguments', () => {
    const { collaborator, sut } = setup();
    expect(sut.greet('Ada')).toBe('Hello|Ada');
    expect(collaborator.join.mock.calls[0]).toStrictEqual(['Hello', 'Ada']);
    expect(sut.greet('Ada', '!')).toBe('Hello|Ada|!');
    expect(collaborator.join.mock.calls[1]).toStrictEqual(['Hello', 'Ada', '!']);
  });

  it('works on a real collaborator', async () => {
    const sut = new ProbeService(new ProbeCollaborator());
    expect(sut.greet('Ada')).toBe('Hello Ada');
    await expect(sut.load('a')).resolves.toBe('a:1');
    await expect(sut.leased('!')).resolves.toBe('native!');
    await expect(sut.firstWatched(1)).resolves.toEqual(['first']);
  });

  it('honours spies on the instance and on the prototype', async () => {
    const { sut } = setup();
    jest.spyOn(sut, 'describe').mockReturnValueOnce('instance');
    await expect(sut.load('a')).resolves.toBe('instance');
    await expect(sut.load('a')).resolves.toBe('a:1');
    const spy = jest.spyOn(ProbeService.prototype, 'describe').mockReturnValue('prototype');
    const other = setup().sut;
    await expect(other.load('b')).resolves.toBe('prototype');
    expect(spy.mock.calls).toEqual([[item('b')]]);
    expect(spy.mock.contexts[0]).toBe(other);
  });

  it('honours spies on a real collaborator', async () => {
    const collaborator = new ProbeCollaborator();
    jest.spyOn(collaborator, 'load').mockResolvedValue(item('spied', { size: 9 }));
    await expect(new ProbeService(collaborator).load('a')).resolves.toBe('spied:9');
  });

  it('honours subclasses', async () => {
    class Louder extends ProbeService {
      describe(value) {
        return super.describe(value).toUpperCase();
      }
    }
    const sut = new Louder(setup().collaborator);
    await expect(sut.load('a')).resolves.toBe('A:1');
    expect(sut).toBeInstanceOf(ProbeService);
  });

  it('supports statics and accessors', () => {
    const { sut } = setup();
    expect(ProbeService.fullVersion()).toBe('v1.0');
    jest.spyOn(ProbeService, 'version').mockReturnValue('9');
    expect(ProbeService.fullVersion()).toBe('v9');
    expect(sut.mode).toBe('idle');
    sut.mode = 'busy';
    expect(sut.modeTwice()).toBe('busy busy');
    jest.spyOn(sut, 'mode', 'get').mockReturnValue('spied');
    expect(sut.modeTwice()).toBe('spied spied');
  });

  it('reports a dependency method that does not exist', async () => {
    const { sut } = setup({ load: undefined });
    await expect(sut.load('a')).rejects.toBeInstanceOf(TypeError);
  });

  it('redirects module functions', async () => {
    expect(slug('Two Words')).toBe('two-words');
    await expect(slugLater('Two Words', 1)).resolves.toBe('two-words');
  });
});

describe('values', () => {
  it('round-trips every kind of value', () => {
    const { sut } = setup();
    const shared = { nested: [1, null, undefined, 'x'] };
    const values = [
      ...[null, undefined, true, 0, -0, Number.NaN, Number.POSITIVE_INFINITY, 1.5, 10n, '', '\u{1F600}'],
      ...[new Date(5), new Map([['a', { b: 1 }]]), new Set([1]), new URL('https://a.test/')],
      ...[Buffer.from([1, 2]), [shared, shared], shared, { $undef: 1 }, { nested: { $date: 1, $$x: 2 } }],
    ];
    for (const value of values) {
      expect(sut.echo(value)).toStrictEqual(value);
    }
    expect(sut.echo(new Date(Number.NaN)).getTime()).toBe(Number.NaN);
    expect(sut.echo(shared)).toBe(shared);
  });

  it('converts typed values', () => {
    const { sut } = setup();
    expect(sut.invert(new Map([['a', 1]]))).toStrictEqual(new Map([[1, 'a']]));
    expect(sut.union(new Set([1, 2]), new Set([2, 3]))).toStrictEqual(new Set([1, 2, 3]));
    expect([...sut.reverse(Buffer.from([1, 2, 3]))]).toEqual([3, 2, 1]);
    expect(sut.half(Number.NEGATIVE_INFINITY)).toBe(Number.NEGATIVE_INFINITY);
    expect(sut.half(-0)).toBe(-0);
    expect(sut.tomorrow(new Date(0))).toStrictEqual(new Date(86_400_000));
    expect(sut.host(new URL('https://a.test:81/x'))).toBe('a.test:81');
  });

  it('tells absent, null and set fields apart', () => {
    const { sut } = setup();
    expect([{}, { name: undefined }, { name: null }, { name: 'x' }].map((dto) => sut.patch(dto))).toEqual([
      ...['keep', 'keep', 'clear', 'set x'],
    ]);
  });

  it('tells null and undefined results apart', () => {
    const { sut } = setup();
    expect([sut.find('x'), sut.findOrNull('x')]).toStrictEqual([undefined, null]);
    expect(sut.find('known')).toStrictEqual(item('known', { size: 2 }));
  });

  it('spreads partial rows with their extra properties', async () => {
    const { sut } = setup({ load: async () => ({ id: 'a', extra: { deep: true } }) });
    await expect(sut.copy('a')).resolves.toStrictEqual({ id: 'a', extra: { deep: true }, seen: true });
  });

  it('formats a missing string as undefined', async () => {
    const { sut } = setup({ load: async () => ({ size: 4 }) });
    await expect(sut.load('a')).resolves.toBe('undefined:4');
  });

  it('keeps the identity of returned rows', async () => {
    const row = item('a');
    const { sut } = setup({ load: async () => row });
    await expect(sut.same('a')).resolves.toBe(row);
  });
});

describe('unusual objects', () => {
  it('keeps every missing field of a partial row missing', () => {
    const { sut } = setup();
    expect(sut.forward({ object: 'parcel' }, '', 't', 'c')).toStrictEqual({ object: 'parcel', row: 'tc' });
    expect(sut.forward({ rest: [1], extra: 1 }, 'a', 't', 'c')).toStrictEqual({
      rest: [1],
      extra: 1,
      state: 'sent',
      row: 'atc',
    });
    const full = {
      object: 'parcel',
      state: 'packed',
      weight: 0,
      fragile: false,
      tags: new Set(['x']),
      link: new URL('https://a.test/x'),
      row: null,
      rest: [],
    };
    expect(sut.forward(full, '', '', '')).toStrictEqual({ ...full, row: '' });
  });

  it('extends objects with awkward keys', () => {
    const { sut } = setup();
    const awkward = JSON.parse('{"__proto__":{"a":1},"$date":5,"$o":1,"$$x":null,"2":"b","1":"a","constructor":0}');
    const extended = sut.extend(awkward);
    expect(Object.entries(extended)).toStrictEqual([...Object.entries(awkward), ['added', 1]]);
    expect(Object.getPrototypeOf(extended)).toBe(Object.prototype);
    expect(sut.extend({ $o: 1 })).toStrictEqual({ $o: 1, added: 1 });
  });

  it('reads holes of sparse arrays as undefined', () => {
    const sparse = [1];
    sparse[2] = 3;
    expect(setup().sut.echo(sparse)).toEqual([1, undefined, 3]);
  });

  it('passes a null prototype, a frozen object and deep nesting', () => {
    const { sut } = setup();
    const bare = Object.assign(Object.create(null), { a: 1 });
    expect(sut.extend(bare)).toEqual({ a: 1, added: 1 });
    expect(sut.extend(Object.freeze({ a: new Date(1) }))).toStrictEqual({ a: new Date(1), added: 1 });
    let deep = 0;
    for (let depth = 0; depth < 500; depth++) {
      deep = [deep];
    }
    expect(sut.echo(deep)).toStrictEqual(deep);
  });

  it('survives cycles', () => {
    const cyclic = { a: 1 };
    cyclic.self = cyclic;
    const extended = setup().sut.extend(cyclic);
    expect(extended.self).toBe(cyclic);
  });
});

describe('errors', () => {
  it('throws the real Nest classes', () => {
    const { sut } = setup();
    let thrown;
    try {
      sut.fail('a');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(NotFoundException);
    expect(thrown).toBeInstanceOf(HttpException);
    expect(thrown.getResponse()).toEqual({ statusCode: 404, message: 'No item a', error: 'Not Found' });
    expect(thrown.name).toBe('NotFoundException');
  });

  it('passes foreign errors through unchanged', async () => {
    class Special extends Error {}
    const failures = [new Special('boom'), 'text', { code: 1 }, new DOMException('gone', 'AbortError')];
    for (const failure of failures) {
      const { sut } = setup({ load: () => Promise.reject(failure) });
      await sut.load('a').then(
        () => Promise.reject(new Error('load succeeded')),
        (error) => expect(error).toBe(failure),
      );
    }
  });

  it('keeps the cause and reads the code', async () => {
    const failure = Object.assign(new Error('low'), { code: 'ECONNRESET' });
    const { sut } = setup({ load: () => Promise.reject(failure) });
    await expect(sut.codeOf('a')).resolves.toBe('ECONNRESET');
    const wrapped = await sut.wrap('a').catch((error) => error);
    expect(wrapped).toBeInstanceOf(BadGatewayException);
    expect(wrapped.cause).toBe(failure);
  });
});

describe('error reports', () => {
  class Special extends NotFoundException {}
  const cyclic = Object.assign(new Error('cyclic'), { detail: { reason: 'self' } });
  cyclic.cause = cyclic;
  cyclic.detail.owner = cyclic;
  const failures = {
    subclass: new Special('gone'),
    aggregate: new AggregateError([new Error('one'), new TypeError('two')], 'both'),
    'numeric code': Object.assign(new Error('low'), { code: 7 }),
    'text code': Object.assign(new RangeError('low'), { code: '40P01', response: 1, detail: { reason: [1, null] } }),
    cyclic,
    undefined,
    'plain object': { code: '40P01' },
  };
  for (const [name, failure] of Object.entries(failures)) {
    it(`matches on ${name}`, async () => {
      const { sut } = setup({ load: () => Promise.reject(failure) });
      const report = await sut.report('a');
      expect(report).toStrictEqual({
        name: failure?.name ?? 'NonError',
        code: typeof failure?.code === 'string' ? failure.code : null,
        isHttp: failure instanceof HttpException,
        isNotFound: failure instanceof NotFoundException,
        isError: failure instanceof Error,
        errors: (failure?.errors ?? []).map(({ message }) => message),
        detail: failure?.detail?.reason,
      });
      await sut.load('a').then(
        () => Promise.reject(new Error('load succeeded')),
        (error) => expect(error).toBe(failure),
      );
    });
  }
});

describe('time', () => {
  it('sleeps on fake timers', async () => {
    jest.useFakeTimers({ now: 1000 });
    const { sut } = setup();
    const waiting = sut.waitFor(50);
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(49);
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(1);
    await expect(waiting).resolves.toBe(50);
  });

  it('ticks and clears intervals', async () => {
    jest.useFakeTimers({ now: 0 });
    const beating = setup().sut.heartbeats(10, 3);
    await jest.advanceTimersByTimeAsync(100);
    await expect(beating).resolves.toEqual([10, 20, 30]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('settles calls in the order they were made', async () => {
    const { sut } = setup();
    const order = [];
    await Promise.all([sut.load('a').then(() => order.push('first')), sut.load('b').then(() => order.push('second'))]);
    expect(order).toEqual(['first', 'second']);
  });
});

describe('interleaving', () => {
  it('matches answers that arrive in another order', async () => {
    const ids = Array.from({ length: 200 }, (_, index) => `${index}`);
    const waiting = [];
    const { collaborator, sut } = setup({
      load: jest.fn((id) => new Promise((resolve) => waiting.push(() => resolve(item(id))))),
    });
    const both = Promise.all([sut.loadAll(ids), sut.loadAll(ids.toReversed())]);
    expect(collaborator.load.mock.calls.map(([id]) => id)).toEqual([...ids, ...ids.toReversed()]);
    for (const answer of waiting.toReversed()) {
      answer();
      await null;
    }
    await expect(both).resolves.toEqual([ids, ids.toReversed()]);
  });

  it('works while every timer and queue is faked', async () => {
    jest.useFakeTimers({ now: 0 });
    const { sut } = setup();
    await expect(sut.loadAll(['a', 'b'])).resolves.toEqual(['a', 'b']);
    const waits = Promise.all([sut.waitFor(30), sut.waitFor(10), sut.waitFor(20)]);
    expect(jest.getTimerCount()).toBe(3);
    await jest.runOnlyPendingTimersAsync();
    await expect(waits).resolves.toEqual([30, 10, 20]);
  });

  it('leaves a race when the signal aborts', async () => {
    const controller = new AbortController();
    const { sut } = setup({ load: () => new Promise(() => {}) });
    const waiting = sut.loadUntil('a', controller.signal);
    const reason = { not: 'an error' };
    controller.abort(reason);
    await expect(waiting).rejects.toBe(reason);
    await expect(setup().sut.loadUntil('a', new AbortController().signal)).resolves.toEqual(item('a'));
  });
});

describe('abort signals', () => {
  it('rejects with the reason of the caller', async () => {
    const { sut } = setup();
    const controller = new AbortController();
    const reason = new Error('stop');
    const waiting = sut.untilAborted(controller.signal);
    controller.abort(reason);
    await expect(waiting).rejects.toBe(reason);
    await expect(sut.untilAborted(controller.signal)).rejects.toBe(reason);
  });

  it('uses an AbortError by default', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(setup().sut.untilAborted(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('callbacks', () => {
  it('passes async callbacks to a mock', async () => {
    const { collaborator, sut } = setup();
    await expect(sut.leased('!')).resolves.toBe('mock!');
    await expect(collaborator.lease.mock.calls[0][0]({ id: 'again', renew: () => 1 })).resolves.toBe('again!');
  });

  it('calls back into the test', async () => {
    const { sut } = setup();
    await expect(sut.visit(['a', 'b'], async (id) => `${id}${id}`)).resolves.toEqual(['aa', 'bb']);
    const failure = new Error('visitor');
    await expect(sut.visit(['a'], () => Promise.reject(failure))).rejects.toBe(failure);
    expect(sut.measure(['a', 'bcd'], (word) => word.length)).toEqual([1, 3]);
  });

  it('returns a stateful function', () => {
    const next = setup().sut.counter(5);
    expect([next(), next(), next()]).toEqual([5, 6, 7]);
  });
});

describe('streams', () => {
  it('yields lazily', async () => {
    const { collaborator, sut } = setup();
    const seen = [];
    for await (const page of sut.pages(['a', 'b', 'c'])) {
      seen.push(page.id);
      expect(collaborator.load).toHaveBeenCalledTimes(seen.length);
      if (seen.length === 2) {
        break;
      }
    }
    expect(seen).toEqual(['a', 'b']);
    expect(collaborator.closed).toHaveBeenCalledTimes(1);
  });

  it('ends and fails like a generator', async () => {
    const failure = new Error('page');
    const { sut } = setup({ load: async (id) => (id === 'bad' ? Promise.reject(failure) : item(id)) });
    const pages = sut.pages(['a', 'bad', 'c']);
    await expect(pages.next()).resolves.toEqual({ value: item('a'), done: false });
    await expect(pages.next()).rejects.toBe(failure);
    await expect(pages.next()).resolves.toEqual({ value: undefined, done: true });
  });

  it('closes the iterators of a mock', async () => {
    let isClosed = false;
    const watch = async function* () {
      try {
        yield 'a';
        yield 'b';
        yield 'c';
      } finally {
        isClosed = true;
      }
    };
    await expect(setup({ watch }).sut.firstWatched(2)).resolves.toEqual(['a', 'b']);
    await new Promise((resolve) => setImmediate(resolve));
    expect(isClosed).toBe(true);
  });

  it('queues concurrent reads and the return behind them', async () => {
    const { collaborator, sut } = setup();
    const pages = sut.pages(['a', 'b', 'c']);
    const reads = await Promise.all([pages.next(), pages.next(), pages.return('stop'), pages.next()]);
    expect(reads).toEqual([
      { value: item('a'), done: false },
      { value: item('b'), done: false },
      { value: 'stop', done: true },
      { value: undefined, done: true },
    ]);
    expect(collaborator.closed).toHaveBeenCalledTimes(1);
  });

  it('iterates the same iterable again', async () => {
    const repeatable = {
      async *[Symbol.asyncIterator]() {
        yield 'a';
        yield 'b';
      },
    };
    const { sut } = setup({ watch: () => repeatable });
    await expect(sut.firstWatched(1)).resolves.toEqual(['a']);
    await expect(sut.firstWatched(5)).resolves.toEqual(['a', 'b']);
  });

  it('runs an observable for each subscriber', async () => {
    const { collaborator, sut } = setup();
    const updates = sut.updates(['a', 'b']).pipe(toArray());
    expect(await Promise.all([lastValueFrom(updates), lastValueFrom(updates)])).toEqual([
      [item('a'), item('b')],
      [item('a'), item('b')],
    ]);
    expect(collaborator.load).toHaveBeenCalledTimes(4);
  });

  it('returns observables', async () => {
    const { sut } = setup();
    await expect(lastValueFrom(sut.updates(['a', 'b']).pipe(toArray()))).resolves.toEqual([item('a'), item('b')]);
    const failure = new Error('update');
    const failing = setup({ load: () => Promise.reject(failure) }).sut;
    await expect(firstValueFrom(failing.updates(['a']))).rejects.toBe(failure);
  });
});

describe('environment', () => {
  it('reads the env object', () => {
    expect(setup().sut.settings()).toEqual({ origin: 'https://probe.test/base', limit: 3, empty: undefined });
  });

  it('logs through Nest', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    setup().sut.announce('a');
    expect(warn.mock.calls).toEqual([['Announcing a']]);
  });

  it('fetches through the global', async () => {
    const mock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('pong', { status: 201 }));
    await expect(setup().sut.request('https://probe.test/')).resolves.toBe('201 pong');
    const [url, init] = mock.mock.calls[0];
    expect([url, init.method, init.headers['x-probe'], init.body]).toEqual([
      'https://probe.test/',
      'POST',
      '1',
      'ping',
    ]);
    const failure = new TypeError('fetch failed');
    mock.mockRejectedValue(failure);
    await expect(setup().sut.request('https://probe.test/')).rejects.toBe(failure);
  });

  it('runs processes', async () => {
    const { sut } = setup();
    await expect(sut.run('sh', ['-c', 'printf out; exit 3'])).resolves.toEqual({ output: 'out', code: 3 });
    await expect(sut.run('/does/not/exist', [])).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('broken pipes', () => {
  it('reports a write to a process that is gone', async () => {
    await expect(setup().sut.feed('true', Buffer.alloc(1_000_000))).rejects.toMatchObject({ code: 'EPIPE' });
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
});

describe('databases', () => {
  const update = 'update "items" set "name" = $1 where "id" = $2';

  it('queries the Kysely instance of the caller', async () => {
    const { db, log } = recordingDatabase((_, [name, id]) => [{ id, name }]);
    await expect(new ProbeRepository(db).rename('a', 'x')).resolves.toEqual({ id: 'a', name: 'x' });
    expect(log).toEqual([[`${update} returning *`, ['x', 'a']]]);
  });

  it('commits, and hands its transaction to a callback', async () => {
    const { db, log } = recordingDatabase((_, [name, id]) => [{ id, name }]);
    const approve = async (trx, id) => {
      expect(trx.isTransaction).toBe(true);
      await new ProbeRepository(trx).rename(id, 'nested');
    };
    await new ProbeRepository(db).renameAll({ a: 'x' }, approve);
    const nested = [`${update} returning *`, ['nested', 'a']];
    expect(log).toEqual(['begin', [update, ['x', 'a']], nested, 'commit']);
  });

  it('rolls back when the callback fails', async () => {
    const { db, log } = recordingDatabase();
    const failure = new Error('refused');
    await expect(new ProbeRepository(db).renameAll({ a: 'x' }, () => Promise.reject(failure))).rejects.toBe(failure);
    expect(log).toEqual(['begin', [update, ['x', 'a']], 'rollback']);
  });

  it('passes database errors through', async () => {
    const failure = Object.assign(new Error('duplicate'), { code: '23505' });
    const { db } = recordingDatabase(() => {
      throw failure;
    });
    await expect(new ProbeRepository(db).rename('a', 'x')).rejects.toBe(failure);
  });

  it('hands out repositories of the transaction, with the methods a test replaced', async () => {
    const { db, log } = recordingDatabase((_, [name, id]) => [{ id, name }]);
    const operation = async ({ items }) => {
      expect(items).toBeInstanceOf(ProbeRepository);
      await items.rename('a', 'inside');
      items.rename = jest.fn(async (id, name) => ({ id, name: `${name}!` }));
      return 'x';
    };
    await expect(new ProbeRepository(db).together(operation)).resolves.toEqual({ id: 'after', name: 'x!' });
    expect(log).toEqual(['begin', [`${update} returning *`, ['inside', 'a']], 'commit']);
  });
});
