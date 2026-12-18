import { AwsClient } from 'aws4fetch';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agent } from 'undici';
import { z } from 'zod';
import { S3Backend, type S3BackendConfiguration } from '../../src/backends/s3.backend.js';
import { S3Client } from '../../src/backends/s3.client.js';
import { BackendType } from '../../src/enum.js';
import { ResticRepository } from '../../src/repositories/restic.repository.js';
import { SupportContextRepository } from '../../src/repositories/supportContext.repository.js';

const TargetSchema = z.object({
  name: z.string(),
  endpoint: z.string(),
  region: z.string().default(''),
  accessKeyId: z.string(),
  secretAccessKey: z.string(),
  insecureTls: z.boolean().default(false),
});

type Target = z.infer<typeof TargetSchema>;

const targets = z
  .array(TargetSchema)
  .min(1)
  .parse(JSON.parse(process.env.S3_COMPAT_TARGETS ?? '[]'));

const key = new Uint8Array(32).fill(5);
const placement = { siteCode: null, storageClusterCode: null };

const signer = (target: Target) =>
  new AwsClient({
    accessKeyId: target.accessKeyId,
    secretAccessKey: target.secretAccessKey,
    region: target.region || 'us-east-1',
    service: 's3',
  });

const insecureAgent = new Agent({ connect: { rejectUnauthorized: false } });

const send = async (target: Target, url: string, init: RequestInit) => {
  const dispatcher = target.insecureTls ? insecureAgent : undefined;
  const options: RequestInit & { dispatcher?: Agent } = { dispatcher };
  return await fetch(await signer(target).sign(url, init), options);
};

const createBucket = async (target: Target, bucket: string) => {
  const region = target.region || 'us-east-1';
  const body =
    region === 'us-east-1'
      ? undefined
      : `<CreateBucketConfiguration><LocationConstraint>${region}</LocationConstraint></CreateBucketConfiguration>`;
  const response = await send(target, `${target.endpoint}/${bucket}`, { method: 'PUT', body });
  if (!response.ok) {
    throw new Error(`Creating ${bucket} on ${target.name} failed with ${response.status}: ${await response.text()}`);
  }
};

const removeBucket = async (target: Target, bucket: string) => {
  await new S3Client({ ...target, bucket }).deleteAll('');
  await send(target, `${target.endpoint}/${bucket}`, { method: 'DELETE' });
};

describe.each(targets)('S3 storage on $name', (target) => {
  const bucket = `futo-compat-${randomUUID().slice(0, 8)}`;
  let dir: string;
  let restic: ResticRepository;

  const configuration = (overrides: Partial<S3BackendConfiguration> = {}): S3BackendConfiguration => ({
    type: BackendType.S3,
    endpoint: target.endpoint,
    region: target.region,
    bucket,
    prefix: `nested/${randomUUID().slice(0, 8)}`,
    accessKeyId: target.accessKeyId,
    secretAccessKey: target.secretAccessKey,
    connectionType: 'standalone',
    insecureTls: target.insecureTls,
    ...overrides,
  });

  beforeAll(async () => {
    await createBucket(target, bucket);
    dir = await mkdtemp(join(tmpdir(), 'yucca-s3-compat-'));
    restic = new ResticRepository(
      { getResticOptions: () => Promise.resolve({ connections: 4, packSizeMib: undefined }) } as never,
      { get: () => ({ cachePath: join(dir, 'cache') }) } as never,
      new SupportContextRepository(),
    );
  });

  afterAll(async () => {
    await removeBucket(target, bucket);
    await rm(dir, { recursive: true, force: true });
  });

  it('accepts working settings', async () => {
    await expect(new S3Backend(configuration()).checkOnline()).resolves.toBeUndefined();
  });

  it('reports rejected keys', async () => {
    await expect(
      new S3Backend(configuration({ secretAccessKey: 'not-the-secret' })).checkOnline(),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('reports a missing bucket', async () => {
    await expect(new S3Backend(configuration({ bucket: `${bucket}-missing` })).checkOnline()).rejects.toMatchObject({
      status: 404,
    });
  });

  it('backs up with restic and restores the same files', async () => {
    const backend = new S3Backend(configuration());
    const { repository } = await backend.createRepository({ name: 'Photos', worm: false });
    const endpoint = await backend.getResticEndpoint(repository.id);
    const source = join(dir, 'source');
    await mkdir(join(source, 'albums'), { recursive: true });
    await writeFile(join(source, 'albums', 'summer.txt'), 'sunny');
    await writeFile(join(source, 'notes.txt'), 'hello');

    await restic.init(endpoint, key, placement);
    await restic.backup(endpoint, key, placement, [source]);
    const [snapshot] = await restic.snapshots(endpoint, key, placement);
    const target = join(dir, 'restored');
    await restic.restore(endpoint, key, placement, snapshot.id, { target });

    await expect(readFile(join(target, source, 'albums', 'summer.txt'), 'utf8')).resolves.toBe('sunny');
    await expect(readFile(join(target, source, 'notes.txt'), 'utf8')).resolves.toBe('hello');
    await expect(backend.getRepository(repository.id)).resolves.toEqual({
      repository: expect.objectContaining({ id: repository.id, name: 'Photos', connectionType: 'standalone' }),
    });
  }, 120_000);

  it('deletes a restic repository completely', async () => {
    const settings = configuration();
    const backend = new S3Backend(settings, fetch, 2);
    const { repository } = await backend.createRepository({ name: 'Doomed', worm: false });
    const endpoint = await backend.getResticEndpoint(repository.id);
    const source = join(dir, 'doomed-source');
    await mkdir(source, { recursive: true });
    await Promise.all(
      Array.from({ length: 5 }, (_, index) => writeFile(join(source, `${index}.bin`), randomUUID().repeat(4096))),
    );
    await restic.init(endpoint, key, placement);
    await restic.backup(endpoint, key, placement, [source]);

    await backend.deleteRepository(repository.id);

    const client = new S3Client(settings);
    await expect(client.exists(`${settings.prefix}/${repository.id}/`)).resolves.toBe(false);
    await expect(backend.getRepositories()).resolves.toEqual({ repositories: [] });
  }, 120_000);

  it('lists every repository across pages, whichever client made it', async () => {
    const settings = configuration();
    const backend = new S3Backend(settings, fetch, 2);
    const made = await Promise.all(
      ['Immich', 'Ünïcödé 📷', 'Third'].map((name) => backend.createRepository({ name, worm: false })),
    );
    const client = new S3Client(settings);
    await client.putText(
      `${settings.prefix}/mac/futo-backups.json`,
      JSON.stringify({ name: 'MacBook', connectionType: 'macos' }),
    );
    await client.putText(`${settings.prefix}/unnamed/config`, 'restic');
    await client.putText(`${settings.prefix}-sibling/elsewhere/config`, 'restic');

    const { repositories } = await backend.getRepositories();

    expect(
      repositories
        .map(({ id, name, connectionType }) => ({ id, name, connectionType }))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
    ).toEqual(
      [
        ...made.map(({ repository }) => ({ id: repository.id, name: repository.name, connectionType: 'standalone' })),
        { id: 'mac', name: 'MacBook', connectionType: 'macos' },
        { id: 'unnamed', name: 'Unknown', connectionType: 's3' },
      ].toSorted((a, b) => a.id.localeCompare(b.id)),
    );
  });

  it('renames a repository without losing metadata it does not know', async () => {
    const settings = configuration();
    const client = new S3Client(settings);
    await client.putText(
      `${settings.prefix}/shared/futo-backups.json`,
      JSON.stringify({ name: 'Old', connectionType: 'windows', addedByAnotherClient: true }),
    );

    await new S3Backend(settings).updateRepository('shared', { name: 'New' });

    expect(JSON.parse((await client.getText(`${settings.prefix}/shared/futo-backups.json`))!)).toEqual({
      name: 'New',
      connectionType: 'windows',
      addedByAnotherClient: true,
    });
  });

  it('deletes a repository across pages and leaves its neighbours', async () => {
    const settings = configuration();
    const client = new S3Client(settings);
    const doomed = Array.from({ length: 7 }, (_, index) => `${settings.prefix}/doomed/data/${index}`);
    await Promise.all([...doomed, `${settings.prefix}/doomed-not/config`].map((name) => client.putText(name, 'x')));

    await new S3Backend(settings, fetch, 3).deleteRepository('doomed');

    await expect(client.exists(`${settings.prefix}/doomed/`)).resolves.toBe(false);
    await expect(client.exists(`${settings.prefix}/doomed-not/`)).resolves.toBe(true);
  });

  it('keeps repositories at the bucket root without a folder', async () => {
    const root = `${bucket}-root`;
    await createBucket(target, root);
    try {
      const backend = new S3Backend(configuration({ bucket: root, prefix: '' }));
      const { repository } = await backend.createRepository({ name: 'Root', worm: false });

      const { repositories } = await backend.getRepositories();

      expect(repositories.map(({ id }) => id)).toEqual([repository.id]);
    } finally {
      await removeBucket(target, root);
    }
  });
});

const unverifiedTargets = targets.filter(({ insecureTls }) => insecureTls);

if (unverifiedTargets.length > 0) {
  describe.each(unverifiedTargets)('S3 storage on $name with verification', (target) => {
    const bucket = `futo-compat-${randomUUID().slice(0, 8)}`;

    beforeAll(() => createBucket(target, bucket));
    afterAll(() => removeBucket(target, bucket));

    it('names the certificate as the reason the check fails', async () => {
      const backend = new S3Backend({
        type: BackendType.S3,
        endpoint: target.endpoint,
        region: target.region,
        bucket,
        accessKeyId: target.accessKeyId,
        secretAccessKey: target.secretAccessKey,
      });

      await expect(backend.verifySession()).rejects.toThrow(
        "The storage's certificate could not be verified. If it is self-signed, turn on Don't verify the certificate.",
      );
    });
  });
}
