import { Agent } from 'undici';
import { BackendType } from '../enum.js';
import { describeS3Backend, S3Backend, type S3BackendConfiguration } from './s3.backend.js';
import {
  assertS3Endpoint,
  assertS3Prefix,
  explainS3Error,
  nextStartAfter,
  normalizeS3Endpoint,
  normalizeS3Prefix,
  parseListObjects,
  S3Client,
  S3RequestError,
} from './s3.client.js';

const escapeXml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const fakeS3 = (bucket: string, pageSize = 1000) => {
  const objects = new Map<string, string>();
  const requests: Request[] = [];

  const list = (url: URL) => {
    const prefix = url.searchParams.get('prefix') ?? '';
    const delimiter = url.searchParams.get('delimiter');
    const after = url.searchParams.get('start-after') ?? '';
    const maxKeys = Math.min(Number(url.searchParams.get('max-keys') ?? pageSize), pageSize);
    const entries = new Map<string, 'key' | 'prefix'>();
    for (const key of [...objects.keys()].toSorted()) {
      if (!key.startsWith(prefix) || key <= after) {
        continue;
      }
      const rest = key.slice(prefix.length);
      const cut = delimiter ? rest.indexOf(delimiter) : -1;
      entries.set(cut === -1 ? key : prefix + rest.slice(0, cut + 1), cut === -1 ? 'key' : 'prefix');
    }
    const page = [...entries].slice(0, maxKeys);
    const truncated = entries.size > page.length;
    return [
      '<ListBucketResult>',
      ...page.map(([name, kind]) =>
        kind === 'key'
          ? `<Contents><Key>${escapeXml(name)}</Key></Contents>`
          : `<CommonPrefixes><Prefix>${escapeXml(name)}</Prefix></CommonPrefixes>`,
      ),
      `<IsTruncated>${truncated}</IsTruncated>`,
      '</ListBucketResult>',
    ].join('');
  };

  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    const url = new URL(request.url);
    const [, requestedBucket, ...parts] = url.pathname.split('/').map((part) => decodeURIComponent(part));
    if (requestedBucket !== bucket) {
      return new Response('<Error><Code>NoSuchBucket</Code></Error>', { status: 404 });
    }
    if (request.headers.get('authorization')?.includes('Credential=wrong/')) {
      return new Response('<Error><Code>InvalidAccessKeyId</Code><Message>Bad key</Message></Error>', { status: 403 });
    }
    const key = parts.join('/');
    switch (request.method) {
      case 'GET': {
        if (url.searchParams.get('list-type') === '2') {
          return new Response(list(url));
        }
        const body = objects.get(key);
        return body === undefined ? new Response('', { status: 404 }) : new Response(body);
      }
      case 'PUT': {
        objects.set(key, await request.text());
        return new Response('');
      }
      case 'DELETE': {
        objects.delete(key);
        return new Response(null, { status: 204 });
      }
    }
    return new Response('', { status: 405 });
  };

  return { objects, requests, fetcher: fetcher as typeof fetch };
};

const configuration = (overrides: Partial<S3BackendConfiguration> = {}): S3BackendConfiguration => ({
  type: BackendType.S3,
  endpoint: 'https://s3.example.com/',
  region: 'eu-central-1',
  bucket: 'backups',
  prefix: 'futo',
  accessKeyId: 'key-id',
  secretAccessKey: 'secret',
  connectionType: 'immich',
  ...overrides,
});

describe(S3Backend.name, () => {
  it('stores each repository under the prefix with its name and connection type', async () => {
    const s3 = fakeS3('backups');
    const backend = new S3Backend(configuration(), s3.fetcher);

    const { repository } = await backend.createRepository({ name: 'Immich', worm: false });

    expect(JSON.parse(s3.objects.get(`futo/${repository.id}/futo-backups.json`)!)).toEqual({
      name: 'Immich',
      connectionType: 'immich',
    });
    expect(repository).toEqual(expect.objectContaining({ name: 'Immich', connectionType: 'immich' }));
  });

  it('lists every repository in the prefix across pages', async () => {
    const s3 = fakeS3('backups', 2);
    s3.objects.set('futo/a/config', 'x');
    s3.objects.set('futo/a/futo-backups.json', JSON.stringify({ name: 'A', connectionType: 'macos' }));
    s3.objects.set('futo/b/config', 'x');
    s3.objects.set('futo/c/config', 'x');
    s3.objects.set('elsewhere/d/config', 'x');

    const { repositories } = await new S3Backend(configuration(), s3.fetcher).getRepositories();

    expect(repositories.map(({ id, name, connectionType }) => ({ id, name, connectionType }))).toEqual([
      { id: 'a', name: 'A', connectionType: 'macos' },
      { id: 'b', name: 'Unknown', connectionType: 's3' },
      { id: 'c', name: 'Unknown', connectionType: 's3' },
    ]);
  });

  it('lists repositories at the bucket root without a prefix', async () => {
    const s3 = fakeS3('backups');
    s3.objects.set('a/config', 'x');

    const { repositories } = await new S3Backend(configuration({ prefix: '' }), s3.fetcher).getRepositories();

    expect(repositories.map(({ id }) => id)).toEqual(['a']);
  });

  it('leaves out folders the storage keeps after their objects are deleted', async () => {
    const s3 = fakeS3('backups');
    s3.objects.set('futo/kept/config', 'x');
    const backend = new S3Backend(configuration(), s3.fetcher);
    const listPrefixes = backend['client'].listPrefixes.bind(backend['client']);
    backend['client'].listPrefixes = async (prefix: string) => [...(await listPrefixes(prefix)), 'futo/emptied/'];

    const { repositories } = await backend.getRepositories();

    expect(repositories.map(({ id }) => id)).toEqual(['kept']);
  });

  it('keeps unknown metadata keys when renaming', async () => {
    const s3 = fakeS3('backups');
    s3.objects.set('futo/a/futo-backups.json', JSON.stringify({ name: 'Old', connectionType: 'macos', extra: 1 }));

    await new S3Backend(configuration(), s3.fetcher).updateRepository('a', { name: 'New' });

    expect(JSON.parse(s3.objects.get('futo/a/futo-backups.json')!)).toEqual({
      name: 'New',
      connectionType: 'macos',
      extra: 1,
    });
  });

  it('deletes every object of a repository and nothing else', async () => {
    const s3 = fakeS3('backups', 2);
    for (const name of ['config', 'keys/1', 'data/00/1', 'data/01/2', 'futo-backups.json']) {
      s3.objects.set(`futo/a/${name}`, 'x');
    }
    s3.objects.set('futo/ab/config', 'x');

    await new S3Backend(configuration(), s3.fetcher).deleteRepository('a');

    expect([...s3.objects.keys()]).toEqual(['futo/ab/config']);
  });

  it('rejects repository ids that escape the prefix', async () => {
    const backend = new S3Backend(configuration(), fakeS3('backups').fetcher);

    await expect(backend.getResticEndpoint('..')).rejects.toThrow('Invalid repository id ..');
    await expect(backend.getResticEndpoint('a/b')).rejects.toThrow('Invalid repository id a/b');
  });

  it('tells a missing bucket apart from a missing repository', async () => {
    const backend = new S3Backend(configuration({ bucket: 'gone' }), fakeS3('backups').fetcher);

    await expect(backend.getRepository('a')).rejects.toMatchObject({ status: 502, code: 'NoSuchBucket' });
  });

  it('reports a missing repository', async () => {
    const backend = new S3Backend(configuration(), fakeS3('backups').fetcher);

    await expect(backend.getRepository('missing')).rejects.toThrow(S3RequestError);
  });

  it('points restic at the repository with the credentials in its environment', async () => {
    const backend = new S3Backend(configuration(), fakeS3('backups').fetcher);

    await expect(backend.getResticEndpoint('a')).resolves.toEqual({
      repository: 's3:https://s3.example.com/backups/futo/a',
      environment: {
        AWS_ACCESS_KEY_ID: 'key-id',
        AWS_SECRET_ACCESS_KEY: 'secret',
        AWS_DEFAULT_REGION: 'eu-central-1',
      },
    });
  });

  it('tells restic to skip certificate verification only when the storage asks for it', async () => {
    const backend = new S3Backend(configuration({ insecureTls: true }), fakeS3('backups').fetcher);

    await expect(backend.getResticEndpoint('a')).resolves.toMatchObject({ insecureTls: true });
    await expect(
      new S3Backend(configuration(), fakeS3('backups').fetcher).getResticEndpoint('a'),
    ).resolves.not.toHaveProperty('insecureTls');
  });

  it('defaults the region', async () => {
    const backend = new S3Backend(configuration({ region: '' }), fakeS3('backups').fetcher);

    const endpoint = await backend.getResticEndpoint('a');

    expect(endpoint).toEqual(
      expect.objectContaining({ environment: expect.objectContaining({ AWS_DEFAULT_REGION: 'us-east-1' }) }),
    );
  });

  it('signs requests for the configured region', async () => {
    const s3 = fakeS3('backups');

    await new S3Backend(configuration(), s3.fetcher).checkOnline();

    expect(s3.requests[0].headers.get('authorization')).toMatch(
      /^AWS4-HMAC-SHA256 Credential=key-id\/\d{8}\/eu-central-1\/s3\/aws4_request/,
    );
    expect(s3.requests[0].url).toBe('https://s3.example.com/backups/?list-type=2&prefix=futo%2F&max-keys=1');
  });

  it('fails the check for a missing bucket or rejected keys', async () => {
    const s3 = fakeS3('backups');

    await expect(new S3Backend(configuration({ bucket: 'other' }), s3.fetcher).checkOnline()).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      new S3Backend(configuration({ accessKeyId: 'wrong' }), s3.fetcher).checkOnline(),
    ).rejects.toMatchObject({ status: 403, code: 'InvalidAccessKeyId', message: 'Bad key' });
  });

  it('lets a backup start when the storage answers', async () => {
    await expect(new S3Backend(configuration(), fakeS3('backups').fetcher).verifySession()).resolves.toBeUndefined();
  });

  it('stops a backup before restic runs when the storage cannot be reached', async () => {
    const unreachable = (() => Promise.reject(new TypeError('fetch failed'))) as typeof fetch;

    await expect(new S3Backend(configuration(), unreachable).verifySession()).rejects.toThrow(
      'https://s3.example.com/backups/futo: Could not reach that endpoint. Check the address.',
    );
  });

  it('stops waiting for storage that never answers', async () => {
    const hanging = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(init.signal.reason);
        }
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as typeof fetch;

    await expect(new S3Backend(configuration(), hanging, undefined, 50).verifySession()).rejects.toThrow(
      'Could not reach that endpoint',
    );
  });

  it('gives up quietly when the backup is cancelled', async () => {
    const controller = new AbortController();
    const hanging = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(init.signal.reason);
        }
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as typeof fetch;
    const verified = new S3Backend(configuration(), hanging).verifySession(controller.signal);

    controller.abort(new Error('cancelled'));

    await expect(verified).rejects.toThrow('cancelled');
  });

  it('reports a rename the storage did not store', async () => {
    const backend = new S3Backend(configuration({ bucket: 'gone' }), fakeS3('backups').fetcher);

    await expect(backend.updateRepository('a', { name: 'New' })).rejects.toMatchObject({
      status: 404,
      code: 'NoSuchBucket',
    });
  });

  it('stops checking storage that never answers', async () => {
    const hanging = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as typeof fetch;

    await expect(new S3Backend(configuration(), hanging, undefined, 50).checkOnline()).rejects.toMatchObject({
      name: 'TimeoutError',
    });
  });

  it('points restic at the same keys the client writes when the prefix has URL characters', async () => {
    const backend = new S3Backend(configuration({ prefix: 'a#b?c%2Fd e' }), fakeS3('backups').fetcher);

    const { repository } = (await backend.getResticEndpoint('id')) as { repository: string };
    const url = new URL(repository.slice('s3:'.length));

    expect(url.hash).toBe('');
    expect(url.search).toBe('');
    expect(decodeURIComponent(url.pathname)).toBe('/backups/a#b?c%2Fd e/id');
  });

  it('refuses write-once repositories it cannot protect', async () => {
    const s3 = fakeS3('backups');
    const backend = new S3Backend(configuration(), s3.fetcher);

    await expect(backend.createRepository({ name: 'Immich', worm: true })).rejects.toThrow(
      'Write-once backups are not available on S3 storage',
    );
    await expect(backend.updateRepository('a', { worm: true })).rejects.toThrow(
      'Write-once backups are not available on S3 storage',
    );
    expect(s3.requests).toHaveLength(0);
  });

  it('reports repositories as not write-once', async () => {
    const { repository } = await new S3Backend(configuration(), fakeS3('backups').fetcher).createRepository({
      name: 'Immich',
      worm: false,
    });

    expect(repository.worm).toBe(false);
  });

  it('describes the backend by where it stores repositories', () => {
    expect(describeS3Backend(configuration())).toBe('https://s3.example.com/backups/futo');
    expect(describeS3Backend(configuration({ prefix: '' }))).toBe('https://s3.example.com/backups');
  });
});

describe(parseListObjects.name, () => {
  it('decodes keys, prefixes and whether more pages follow', () => {
    expect(
      parseListObjects(
        '<ListBucketResult><Contents><Key>a&amp;b</Key></Contents><CommonPrefixes><Prefix>p&#43;/</Prefix></CommonPrefixes>' +
          '<IsTruncated>true</IsTruncated></ListBucketResult>',
      ),
    ).toEqual({ keys: ['a&b'], prefixes: ['p+/'], truncated: true });
  });
});

describe(nextStartAfter.name, () => {
  it('continues after the last key', () => {
    expect(nextStartAfter({ keys: ['a/1', 'a/2'], prefixes: [] })).toBe('a/2');
  });

  it('skips everything inside the last folder', () => {
    expect(nextStartAfter({ keys: ['a/0'], prefixes: ['a/b/', 'a/c/'] }, '/')).toBe('a/c0');
  });

  it('has nothing to continue from an empty page', () => {
    expect(nextStartAfter({ keys: [], prefixes: [] }, '/')).toBeUndefined();
  });
});

describe(S3Client.name, () => {
  const htmlPage = (() => Promise.resolve(new Response('<html><body>Sign in</body></html>'))) as typeof fetch;

  it('rejects an answer that is not a bucket listing', async () => {
    const client = new S3Client(configuration(), htmlPage);

    await expect(client.check()).rejects.toMatchObject({ code: 'InvalidResponse' });
    await expect(client.deleteAll('futo/a/')).rejects.toMatchObject({ code: 'InvalidResponse' });
  });

  it('rejects a listing that keeps returning the same page', async () => {
    const stuck = (() =>
      Promise.resolve(
        new Response(
          '<ListBucketResult><Contents><Key>futo/a/1</Key></Contents><IsTruncated>true</IsTruncated></ListBucketResult>',
        ),
      )) as typeof fetch;
    const client = new S3Client(configuration(), stuck);

    await expect(client.listPrefixes('futo/')).rejects.toMatchObject({ code: 'InvalidResponse' });
  });

  it('rejects a truncated listing it cannot continue', async () => {
    const empty = (() =>
      Promise.resolve(
        new Response('<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>'),
      )) as typeof fetch;

    await expect(new S3Client(configuration(), empty).listPrefixes('futo/')).rejects.toMatchObject({
      code: 'InvalidResponse',
    });
  });

  it('accepts any certificate only for storage that skips verification', async () => {
    const dispatchers: unknown[] = [];
    const recording = ((_: RequestInfo | URL, init?: RequestInit & { dispatcher?: unknown }) => {
      dispatchers.push(init?.dispatcher);
      return Promise.resolve(new Response('<ListBucketResult></ListBucketResult>'));
    }) as typeof fetch;

    await new S3Client(configuration({ insecureTls: true }), recording).check();
    await new S3Client(configuration(), recording).check();

    expect(dispatchers).toEqual([expect.any(Agent), undefined]);
  });

  it('gives up on a request the storage never answers', async () => {
    const hanging = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as typeof fetch;

    await expect(new S3Client(configuration(), hanging, undefined, 50).getText('futo/a/x')).rejects.toMatchObject({
      name: 'TimeoutError',
    });
  });

  it('gives up on a response body that never finishes', async () => {
    const stalled = ((_: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('<ListBucketResult>'));
              init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
            },
          }),
        ),
      )) as typeof fetch;

    await expect(new S3Client(configuration(), stalled, undefined, 50).listPrefixes('futo/')).rejects.toMatchObject({
      name: 'TimeoutError',
    });
  });

  it('shares one connection pool between storages that skip verification', async () => {
    const dispatchers: unknown[] = [];
    const recording = ((_: RequestInfo | URL, init?: RequestInit & { dispatcher?: unknown }) => {
      dispatchers.push(init?.dispatcher);
      return Promise.resolve(new Response('<ListBucketResult></ListBucketResult>'));
    }) as typeof fetch;

    await new S3Client(configuration({ insecureTls: true }), recording).check();
    await new S3Client(configuration({ insecureTls: true, bucket: 'other' }), recording).check();

    expect(dispatchers[0]).toBe(dispatchers[1]);
  });

  it('reads or releases every response body so connections are reused', async () => {
    const responses: Response[] = [];
    const answering = (status: number) =>
      (() => {
        const response = new Response(status === 404 ? '<Error><Code>NoSuchKey</Code></Error>' : 'stored', {
          status,
        });
        responses.push(response);
        return Promise.resolve(response);
      }) as typeof fetch;

    await new S3Client(configuration(), answering(404)).getText('futo/a/futo-backups.json');
    await new S3Client(configuration(), answering(200)).putText('futo/a/futo-backups.json', '{}');
    await new S3Client(configuration(), answering(404)).delete('futo/a/futo-backups.json');
    await new S3Client(configuration(), answering(200)).delete('futo/a/futo-backups.json');

    expect(responses.map((response) => response.bodyUsed)).toEqual([true, true, true, true]);
  });

  it('round-trips keys and prefixes that contain XML entities', async () => {
    const s3 = fakeS3('backups');
    s3.objects.set('futo/a&amp;b/config', 'x');
    s3.objects.set('futo/c&lt;d', 'x');
    const client = new S3Client(configuration(), s3.fetcher);

    await expect(client.listPrefixes('futo/')).resolves.toEqual(['futo/a&amp;b/']);
    const keys = [];
    for await (const page of client.list('futo/')) {
      keys.push(...page.keys);
    }
    expect(keys).toEqual(['futo/a&amp;b/config', 'futo/c&lt;d']);
  });
});

describe(assertS3Endpoint.name, () => {
  it.each([
    'https://s3.example.com',
    'https://s3.example.com/',
    'http://localhost:9000',
    'http://s3.example.com',
    'http://192.168.1.20:9000',
  ])('accepts %s', (endpoint) => {
    expect(() => assertS3Endpoint(endpoint)).not.toThrow();
  });

  it.each([
    'ftp://s3.example.com',
    'https://s3.example.com/s3',
    'https://s3.example.com/?x=1',
    'https://s3.example.com/#x',
    'https://user:pass@s3.example.com',
  ])('rejects %s', (endpoint) => {
    expect(() => assertS3Endpoint(endpoint)).toThrow();
  });
});

describe(normalizeS3Endpoint.name, () => {
  it.each([
    ['s3.example.com', 'https://s3.example.com'],
    ['nas.local:9000/', 'https://nas.local:9000'],
    [' http://nas.local:9000/ ', 'http://nas.local:9000'],
    ['https://s3.example.com//', 'https://s3.example.com'],
  ])('normalizes %s to %s', (endpoint, expected) => {
    expect(normalizeS3Endpoint(endpoint)).toBe(expected);
  });
});

const fetchFailure = (code: string) =>
  new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });

describe(explainS3Error.name, () => {
  it.each([
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'CERT_HAS_EXPIRED',
    'ERR_TLS_CERT_ALTNAME_INVALID',
  ])('points to the certificate toggle for %s', (code) => {
    expect(explainS3Error(fetchFailure(code))).toBe(
      "The storage's certificate could not be verified. If it is self-signed, turn on Don't verify the certificate.",
    );
  });

  it('reports other connection failures as unreachable', () => {
    expect(explainS3Error(fetchFailure('ECONNREFUSED'))).toBe('Could not reach that endpoint. Check the address.');
    expect(explainS3Error(new TypeError('fetch failed'))).toBe('Could not reach that endpoint. Check the address.');
  });
});

describe(normalizeS3Prefix.name, () => {
  it.each([
    ['/a//b/', 'a/b'],
    ['a///b', 'a/b'],
    ['', ''],
    [undefined, ''],
  ])('normalizes %s to %s', (prefix, expected) => {
    expect(normalizeS3Prefix(prefix)).toBe(expected);
  });
});

describe(assertS3Prefix.name, () => {
  it.each(['', 'photos.2026', 'a/.hidden', 'a/b..c'])('accepts %s', (prefix) => {
    expect(() => assertS3Prefix(prefix)).not.toThrow();
  });

  it.each(['a\rb', 'a\nb', 'a\tb', 'a\u0000b'])('rejects the control character in %j', (prefix) => {
    expect(() => assertS3Prefix(prefix)).toThrow('The folder cannot contain control characters.');
  });

  it.each(['photos/../archive', 'photos/./archive', '..', '.'])('rejects %s', (prefix) => {
    expect(() => assertS3Prefix(prefix)).toThrow('The folder cannot contain . or .. as a part of its path.');
  });
});
