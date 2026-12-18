import { ResticBackupCommandCouldNotReadSourceDataError } from '@futo-org/restic-wrapper';
import { jest } from '@jest/globals';
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, chmod, mkdir, mkdtemp, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  type Interruption,
  LeadershipLostError,
  ResticNotFoundError,
  ShutdownInterruptedError,
  TaskCancelledError,
} from '../utils/errors.js';
import { buildExcludeScopes, type ExcludeScope } from '../utils/exclude.js';
import type { SupportLogLine } from '../utils/supportLogShipper.js';
import { SupportSession } from '../utils/supportSession.js';
import { ResticRepository } from './restic.repository.js';
import { SupportContextRepository } from './supportContext.repository.js';

const key = new Uint8Array(32).fill(7);
const placement = { siteCode: null, storageClusterCode: null };
const DAY = 24 * 60 * 60 * 1000;

const withRestic = async <T>(resticVersion: string, run: () => Promise<T>, backupScript = 'exit 1') => {
  const bin = await mkdtemp(join(tmpdir(), 'restic-version-'));
  await writeFile(
    join(bin, 'restic'),
    `#!/bin/sh\n[ "$1" = version ] && echo '{"message_type":"version","version":"${resticVersion}","go_version":"go","go_os":"linux","go_arch":"amd64"}' && exit 0\n${backupScript}\n`,
    { mode: 0o755 },
  );
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    return await run();
  } finally {
    process.env.PATH = path;
    await rm(bin, { recursive: true, force: true });
  }
};

const withoutRestic = async <T>(run: () => Promise<T>) => {
  const bin = await mkdtemp(join(tmpdir(), 'restic-missing-'));
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    return await run();
  } finally {
    process.env.PATH = path;
    await rm(bin, { recursive: true, force: true });
  }
};

const resticScopesExclusions = async () => {
  const { stdout } = await promisify(execFile)('restic', ['backup', '--help']);
  return stdout.includes('--iexclude-scoped-glob');
};

const resticStopsGracefully = async () => {
  const { stdout } = await promisify(execFile)('restic', ['backup', '--help']);
  return stdout.includes('--stop-on-stdin-close');
};

const cancel = (controller: AbortController) => controller.abort(new TaskCancelledError());

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

describe(ResticRepository.name, () => {
  let dir: string;
  let repository: string;
  let source: string;
  let supportContext: SupportContextRepository;
  let restic: ResticRepository;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'yucca-restic-'));
    repository = join(dir, 'repository');
    source = join(dir, 'source');
    await mkdir(source);
    await writeFile(join(source, 'a.txt'), 'a');
    await writeFile(join(source, 'b.txt'), 'b');

    supportContext = new SupportContextRepository();
    const config = { getResticOptions: jest.fn(() => Promise.resolve({ connections: 2, packSizeMib: undefined })) };
    restic = new ResticRepository(
      config as never,
      { get: () => ({ cachePath: join(dir, 'cache') }) } as never,
      supportContext,
    );

    await restic.init(repository, key, placement);
  }, 30_000);

  const backupFromHost = (hostname: string, time = new Date()) =>
    promisify(execFile)(
      'restic',
      ['backup', '--no-cache', '--host', hostname, '--time', time.toISOString().slice(0, 19).replace('T', ' '), source],
      {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TZ: 'UTC',
          RESTIC_REPOSITORY: repository,
          RESTIC_PASSWORD: Buffer.from(key).toString('hex'),
        },
      },
    );

  const latestSnapshot = async () => {
    const snapshots = await restic.snapshots(repository, key, placement);
    return snapshots.toSorted((a, b) => +new Date(b.time) - +new Date(a.time))[0];
  };

  const backedUpFiles = async (directory = source) => {
    const snapshot = await latestSnapshot();
    const entries = await restic.ls(repository, key, placement, snapshot.id, directory);
    return entries.flatMap((entry) => ('path' in entry ? [entry.path] : []));
  };

  const backUpWithState = async (statePath: string, excludePaths: string[]) => {
    await mkdir(statePath, { recursive: true });
    await writeFile(join(statePath, 'db'), 'state');
    const scopes = buildExcludeScopes({
      paths: [source],
      excludePaths,
      excludePatterns: [],
      includedStatePath: statePath,
      skipKnownDirectories: true,
    });

    await restic.backup(repository, key, placement, [source], undefined, undefined, [], undefined, false, scopes);
  };

  const backUpNested = async (libraries: ExcludeScope[] = []) => {
    const nested = join(source, 'private', 'nested');
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, 'secret.txt'), 'secret');
    const scopes = buildExcludeScopes({
      paths: [source, nested],
      excludePaths: [join(source, 'private')],
      excludePatterns: [],
      libraries: libraries.map((library) => ({ ...library, paths: [nested] })),
      skipKnownDirectories: false,
    });

    await restic.backup(
      repository,
      key,
      placement,
      [source, nested],
      undefined,
      undefined,
      [],
      undefined,
      false,
      scopes,
    );
    return { files: await backedUpFiles(nested), secret: join(nested, 'secret.txt') };
  };

  const recordedLines = async (operation: () => Promise<unknown>) => {
    const local = new PassThrough();
    const chunks: string[] = [];
    local.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));
    const session = new SupportSession(local);

    await supportContext.run(session, operation);
    await session.finish();

    return chunks
      .join('')
      .split('\n')
      .filter(Boolean)
      .map((json) => JSON.parse(json) as SupportLogLine);
  };

  it('captures every file restic -vv reports during a backup in support mode', async () => {
    const lines = await recordedLines(() => restic.backup(repository, key, placement, [source]));

    const items = lines
      .filter(({ stream, command }) => stream === 'stdout' && command === 'backup')
      .map(({ message }) => JSON.parse(message) as { message_type: string; item?: string });

    expect(items.filter(({ message_type }) => message_type === 'verbose_status').map(({ item }) => item)).toEqual(
      expect.arrayContaining([join(source, 'a.txt'), join(source, 'b.txt')]),
    );
    expect(items.some(({ message_type }) => message_type === 'summary')).toBe(true);
  }, 30_000);

  it('reports per-file restore lines that only appear at verbosity 2', async () => {
    await restic.backup(repository, key, placement, [source]);
    const [snapshot] = await restic.snapshots(repository, key, placement);

    const lines = await recordedLines(() =>
      restic.restore(repository, key, placement, snapshot.id, { target: join(dir, 'target') }),
    );

    expect(lines.some(({ command, message }) => command === 'restore' && message.includes('"action":"restored"'))).toBe(
      true,
    );
  }, 30_000);

  it('keeps parsing JSON commands while verbose', async () => {
    await restic.backup(repository, key, placement, [source]);

    const lines = await recordedLines(async () => {
      await expect(restic.snapshots(repository, key, placement)).resolves.toHaveLength(1);
      await expect(restic.keyList(repository, key, placement)).resolves.toHaveLength(1);
      await expect(restic.stats(repository, key, placement)).resolves.toHaveProperty('snapshots_count', 1);
    });

    expect(new Set(lines.map(({ command }) => command))).toEqual(new Set(['snapshots', 'key list', 'stats']));
  }, 30_000);

  it('leaves restic quiet outside support mode', async () => {
    const attach = jest.spyOn(SupportSession.prototype, 'attach');

    await restic.backup(repository, key, placement, [source]);

    expect(attach).not.toHaveBeenCalled();
  }, 30_000);

  const backupCommandLine = async (
    resticWalkConcurrency?: number,
    totalKnown = false,
    excludeScopes: { paths: string[]; patterns: string[] }[] = [],
  ) => {
    const attach = jest.spyOn(SupportSession.prototype, 'attach');
    const configured = new ResticRepository(
      { getResticOptions: () => Promise.resolve({ connections: 2, packSizeMib: undefined }) } as never,
      { get: () => ({ cachePath: join(dir, 'cache'), resticWalkConcurrency }) } as never,
      supportContext,
    );

    // Only the command line matters here; the restic on PATH may not know the flag.
    await recordedLines(() =>
      configured
        .backup(repository, key, placement, [source], undefined, undefined, [], undefined, totalKnown, excludeScopes)
        .catch(() => null),
    );

    const child = attach.mock.calls.find(([, command]) => command === 'backup')?.[0];
    attach.mockRestore();

    expect(child).toBeDefined();
    return child!.spawnargs;
  };

  it('passes the configured walk concurrency to restic', async () => {
    const args = await backupCommandLine(8);

    expect(args[args.indexOf('--walk-concurrency') + 1]).toBe('8');
  }, 30_000);

  it('keeps the walk serial with an upstream restic', async () => {
    await expect(withRestic('0.19.1', () => backupCommandLine())).resolves.not.toContain('--walk-concurrency');
  }, 30_000);

  it.each([
    { paths: ['/photos'], patterns: [] },
    { paths: [], patterns: ['**/*.jpg'] },
  ])(
    'omits scoped exclusions without paths or patterns on upstream restic: %j',
    async (scope) => {
      await expect(withRestic('0.19.1', () => backupCommandLine(undefined, false, [scope]))).resolves.not.toContain(
        '--iexclude-scoped-glob',
      );
    },
    30_000,
  );

  it('preserves unrestricted libraries alongside scoped exclusions', async () => {
    const scopes = [
      { paths: [source], patterns: ['**/*.jpg'] },
      { paths: [source], patterns: [] },
    ];
    const args = await backupCommandLine(undefined, false, [...scopes, { paths: [], patterns: ['**/*.png'] }]);
    const emittedScopes = args.flatMap((arg, index) => (arg === '--iexclude-scoped-glob' ? [args[index + 1]] : []));

    expect(emittedScopes.map((scope) => JSON.parse(scope))).toEqual(scopes);
  }, 30_000);

  it('passes the configured exclusions and the known cache directories to restic', async () => {
    const scopes = buildExcludeScopes({
      paths: [source],
      excludePaths: [join(source, 'b.txt')],
      excludePatterns: ['*.log'],
      skipKnownDirectories: true,
    });
    const args = await backupCommandLine(undefined, false, scopes);
    const emittedScopes = args.flatMap((arg, index) => (arg === '--iexclude-scoped-glob' ? [args[index + 1]] : []));

    expect(emittedScopes.map((scope) => JSON.parse(scope))).toEqual(scopes);
    expect(scopes[0].patterns).toEqual(expect.arrayContaining([join(source, 'b.txt'), '**/*.log', '**/restic-cache']));
  }, 30_000);

  it.each([
    ['0.19.1+futo.3', true],
    ['0.19.1+futo.2', true],
    ['0.19.1+futo.1', false],
    ['0.19.1', false],
  ])(
    'knows whether restic %s can scope exclusions',
    async (resticVersion, supported) => {
      await expect(withRestic(resticVersion, () => restic.supportsScopedExcludes())).resolves.toBe(supported);
    },
    30_000,
  );

  const interrupt = (reason: Interruption) => (controller: AbortController) => {
    controller.abort(reason);
    restic.interruptBackups(reason);
  };

  const stopBackup = async (
    stops: Array<(controller: AbortController) => void>,
    backupScript: string,
    resticVersion = '0.20.0+futo.5',
  ) => {
    const started = join(dir, 'started');
    const controller = new AbortController();

    return await withRestic(
      resticVersion,
      async () => {
        const settled = restic
          .backup(repository, key, placement, [source], undefined, controller.signal)
          .catch((error_: unknown) => error_);
        for (let attempt = 0; attempt < 1000 && !(await exists(started)); attempt++) {
          await setTimeout(10);
        }

        const stoppedAt = performance.now();
        for (const stop of stops) {
          stop(controller);
        }
        const error = await settled;
        return { error, elapsed: performance.now() - stoppedAt };
      },
      `touch '${started}'\n${backupScript}`,
    );
  };

  it.each([
    ['0.20.0+futo.5', true],
    ['0.20.0+futo.5.abc1234', true],
    ['0.20.0+futo.6', true],
    ['0.20.0+futo.4', false],
    ['0.19.1+futo.3', false],
    ['0.20.0', false],
  ])(
    'knows whether restic %s can stop a backup gracefully',
    async (resticVersion, supported) => {
      const args = await withRestic(resticVersion, () => backupCommandLine());

      expect(args.includes('--graceful-stop')).toBe(supported);
      expect(args.includes('--stop-on-stdin-close')).toBe(supported);
    },
    30_000,
  );

  describe('when a running backup is stopped', () => {
    const { stopGraceMs, shutdownStopGraceMs } = ResticRepository;

    afterEach(() => {
      ResticRepository.stopGraceMs = stopGraceMs;
      ResticRepository.shutdownStopGraceMs = shutdownStopGraceMs;
    });

    it('waits for restic to save its progress after a user cancel', async () => {
      ResticRepository.shutdownStopGraceMs = 50;
      const stopped = join(dir, 'stopped');

      const { error } = await stopBackup([cancel], `cat >/dev/null\nsleep 0.5\ntouch '${stopped}'\nexit 130`);

      expect(error).toBeInstanceOf(TaskCancelledError);
      await expect(exists(stopped)).resolves.toBe(true);
    }, 30_000);

    it('kills restic that ignores a user cancel once the grace is over', async () => {
      ResticRepository.stopGraceMs = 300;

      const { error, elapsed } = await stopBackup([cancel], 'exec sleep 30');

      expect(error).toBeInstanceOf(TaskCancelledError);
      expect(elapsed).toBeGreaterThanOrEqual(290);
      expect(elapsed).toBeLessThan(10_000);
    }, 30_000);

    it('gives restic less time to stop when the server shuts down', async () => {
      ResticRepository.shutdownStopGraceMs = 300;

      const { error, elapsed } = await stopBackup([interrupt(new ShutdownInterruptedError())], 'exec sleep 30');

      expect(error).toBeInstanceOf(ShutdownInterruptedError);
      expect(elapsed).toBeGreaterThanOrEqual(290);
      expect(elapsed).toBeLessThan(10_000);
    }, 30_000);

    it('kills restic at once when this instance stops being the leader', async () => {
      ResticRepository.shutdownStopGraceMs = 30_000;

      const { error, elapsed } = await stopBackup([interrupt(new LeadershipLostError())], 'exec sleep 30');

      expect(error).toBeInstanceOf(LeadershipLostError);
      expect(elapsed).toBeLessThan(5000);
    }, 30_000);

    it('cuts a user cancel short when the server shuts down meanwhile', async () => {
      ResticRepository.stopGraceMs = 30_000;
      ResticRepository.shutdownStopGraceMs = 300;

      const { error, elapsed } = await stopBackup([cancel, interrupt(new ShutdownInterruptedError())], 'exec sleep 30');

      expect(error).toBeInstanceOf(TaskCancelledError);
      expect(elapsed).toBeGreaterThanOrEqual(290);
      expect(elapsed).toBeLessThan(10_000);
    }, 30_000);

    it.each([
      ['a user cancel', cancel, TaskCancelledError],
      ['a shutdown', interrupt(new ShutdownInterruptedError()), ShutdownInterruptedError],
    ])(
      'kills restic at once when this instance stops being the leader during %s',
      async (_, first, reason) => {
        ResticRepository.stopGraceMs = 30_000;
        ResticRepository.shutdownStopGraceMs = 30_000;

        const { error, elapsed } = await stopBackup([first, interrupt(new LeadershipLostError())], 'exec sleep 30');

        expect(error).toBeInstanceOf(reason);
        expect(elapsed).toBeLessThan(5000);
      },
      30_000,
    );

    it('kills a restic without graceful stop at once', async () => {
      const { error, elapsed } = await stopBackup([cancel], 'exec sleep 30', '0.19.1+futo.3');

      expect(error).toBeInstanceOf(TaskCancelledError);
      expect(elapsed).toBeLessThan(5000);
    }, 30_000);

    it('arms no kill for a restic that failed to start', async () => {
      ResticRepository.shutdownStopGraceMs = 12_345;
      const controller = new AbortController();
      await withRestic('0.20.0+futo.5', () => restic.isAvailable());
      await withoutRestic(() =>
        expect(restic.backup(repository, key, placement, [source], undefined, controller.signal)).rejects.toThrow(
          ResticNotFoundError,
        ),
      );
      const timers = jest.spyOn(globalThis, 'setTimeout');

      interrupt(new ShutdownInterruptedError())(controller);
      const delays = timers.mock.calls.map(([, delay]) => delay);
      timers.mockRestore();

      expect(delays).not.toContain(ResticRepository.shutdownStopGraceMs);
    }, 30_000);

    it('keeps what a cancelled backup saved and releases its lock', async () => {
      if (!(await resticStopsGracefully())) {
        return;
      }

      ResticRepository.stopGraceMs = 30_000;
      await writeFile(join(source, 'large'), '');
      await truncate(join(source, 'large'), 2 ** 40);
      const controller = new AbortController();
      const reading = Promise.withResolvers<void>();

      const run = restic.backup(
        repository,
        key,
        placement,
        [source],
        (event) => {
          if (event.message_type === 'status' && (event.bytes_done ?? 0) > 0) {
            reading.resolve();
          }
        },
        controller.signal,
      );
      await Promise.race([reading.promise, run]);
      controller.abort(new TaskCancelledError());

      await expect(run).rejects.toBeInstanceOf(TaskCancelledError);
      await expect(readdir(join(repository, 'locks'))).resolves.toEqual([]);
      await expect(readdir(join(repository, 'index'))).resolves.not.toEqual([]);
      await expect(restic.snapshots(repository, key, placement)).resolves.toEqual([]);
    }, 60_000);
  });

  describe('with a nested backup root under an excluded folder', () => {
    it('leaves out a nested backup path', async () => {
      if (!(await resticScopesExclusions())) {
        return;
      }

      const { files, secret } = await backUpNested();

      expect(files).not.toContain(secret);
    }, 30_000);

    it('leaves out a nested library', async () => {
      if (!(await resticScopesExclusions())) {
        return;
      }

      const { files, secret } = await backUpNested([{ paths: [], patterns: [] }]);

      expect(files).not.toContain(secret);
    }, 30_000);
  });

  describe('with included state', () => {
    it('backs up its own state under a known state directory name', async () => {
      if (!(await resticScopesExclusions())) {
        return;
      }

      await backUpWithState(join(source, '.yucca'), []);

      await expect(backedUpFiles(join(source, '.yucca'))).resolves.toContain(join(source, '.yucca', 'db'));
    }, 30_000);

    it('leaves out its own state when the backup excludes a parent of it', async () => {
      if (!(await resticScopesExclusions())) {
        return;
      }

      await backUpWithState(join(source, 'private', '.yucca'), [join(source, 'private')]);

      const files = await backedUpFiles();
      expect(files).toContain(join(source, 'a.txt'));
      expect(files).not.toContain(join(source, 'private'));
    }, 30_000);
  });

  describe('with unreadable folders', () => {
    const unreadable: string[] = [];

    afterEach(async () => {
      await Promise.all(unreadable.splice(0).map((path) => chmod(path, 0o755)));
    });

    const lockedFolder = async (...segments: string[]) => {
      const path = join(source, ...segments);
      await mkdir(path, { recursive: true });
      await writeFile(join(path, 'secret'), 'secret');
      await chmod(path, 0o000);
      unreadable.push(path);
      return path;
    };

    it('skips the caches and state of other backups and what the backup excludes, even when unreadable', async () => {
      if (process.getuid?.() === 0 || !(await resticScopesExclusions())) {
        return;
      }

      await lockedFolder('restic-cache');
      await lockedFolder('home', '.cache', 'restic');
      await lockedFolder('appdata', '.yucca');
      await lockedFolder('downloads');
      await writeFile(join(source, 'debug.log'), 'log');
      const scopes = buildExcludeScopes({
        paths: [source],
        excludePaths: [join(source, 'downloads')],
        excludePatterns: ['*.log'],
        skipKnownDirectories: true,
      });

      await restic.backup(repository, key, placement, [source], undefined, undefined, [], undefined, false, scopes);

      const files = await backedUpFiles();
      expect(files).toEqual(expect.arrayContaining([join(source, 'a.txt'), join(source, 'b.txt')]));
      expect(files.filter((path) => /restic-cache|restic$|\.yucca|downloads|debug\.log/.test(path))).toEqual([]);
    }, 30_000);

    it('still warns about unreadable folders that are not known caches', async () => {
      if (process.getuid?.() === 0) {
        return;
      }

      const locked = await lockedFolder('private');
      const scopes = buildExcludeScopes({
        paths: [source],
        excludePaths: [],
        excludePatterns: [],
        skipKnownDirectories: await resticScopesExclusions(),
      });

      const error = await restic
        .backup(repository, key, placement, [source], undefined, undefined, [], undefined, false, scopes)
        .catch((error_: unknown) => error_);

      expect(error).toBeInstanceOf(ResticBackupCommandCouldNotReadSourceDataError);
      expect((error as ResticBackupCommandCouldNotReadSourceDataError).error).toEqual(
        expect.arrayContaining([expect.objectContaining({ during: 'archival', item: locked })]),
      );
    }, 30_000);
  });

  it("walks 64 entries at a time with FUTO's restic", async () => {
    const args = await withRestic('0.19.1+futo.test', () => backupCommandLine());

    expect(args[args.indexOf('--walk-concurrency') + 1]).toBe('64');
  }, 30_000);

  it('skips the scan of a parallel walk when the size of the backup is already known', async () => {
    await expect(backupCommandLine(8, true)).resolves.toContain('--no-scan');
  }, 30_000);

  it('keeps the scan when the size of the backup is unknown', async () => {
    await expect(backupCommandLine(8)).resolves.not.toContain('--no-scan');
  }, 30_000);

  it('keeps the scan of a serial walk', async () => {
    await expect(backupCommandLine(1, true)).resolves.not.toContain('--no-scan');
    await expect(withRestic('0.19.1', () => backupCommandLine(undefined, true))).resolves.not.toContain('--no-scan');
  }, 30_000);

  it("skips the scan of FUTO's restic walking in parallel by default", async () => {
    await expect(withRestic('0.19.1+futo.test', () => backupCommandLine(undefined, true))).resolves.toContain(
      '--no-scan',
    );
  }, 30_000);

  it('finds the parent snapshot after the hostname changes', async () => {
    await backupFromHost('previous-container');
    const previous = await latestSnapshot();

    await restic.backup(repository, key, placement, [source]);

    await expect(latestSnapshot()).resolves.toMatchObject({ parent: previous.id });
  }, 30_000);

  it('uses the parent snapshot it is given', async () => {
    await restic.backup(repository, key, placement, [source]);
    const first = await latestSnapshot();
    await restic.backup(repository, key, placement, [source]);

    await restic.backup(repository, key, placement, [source], undefined, undefined, [], first.id);

    await expect(latestSnapshot()).resolves.toMatchObject({ parent: first.id });
  }, 30_000);

  it('applies the retention policy across hostnames', async () => {
    await backupFromHost('previous-container', new Date(Date.now() - 100 * DAY));
    await restic.backup(repository, key, placement, [source]);

    await restic.forgetByPolicy(repository, key, placement, { keepWithin: '60d' });

    const snapshots = await restic.snapshots(repository, key, placement);
    expect(snapshots.map(({ hostname }) => hostname)).not.toContain('previous-container');
    expect(snapshots).toHaveLength(1);
  }, 30_000);

  it('lists snapshots and their files while a prune holds the exclusive lock', async () => {
    await restic.backup(repository, key, placement, [source]);
    const [snapshot] = await restic.snapshots(repository, key, placement);
    const locked = async () => {
      const names = await readdir(join(repository, 'locks'));
      return names.some((name) => !name.includes('-tmp-'));
    };

    let prune: ChildProcess | undefined;
    for (let attempt = 0; attempt < 20 && !prune; attempt++) {
      const child = spawn('restic', ['prune', '--no-cache'], {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          RESTIC_REPOSITORY: repository,
          RESTIC_PASSWORD: Buffer.from(key).toString('hex'),
        },
      });
      const exited = once(child, 'exit');
      while (child.exitCode === null && !(await locked())) {
        await setTimeout(1);
      }
      if (child.exitCode === null && child.kill('SIGSTOP') && (await locked())) {
        prune = child;
      } else {
        child.kill('SIGCONT');
        await exited;
      }
    }
    expect(prune).toBeDefined();

    try {
      await expect(restic.snapshots(repository, key, placement)).resolves.toMatchObject([{ id: snapshot.id }]);
      await expect(restic.snapshot(repository, key, placement, snapshot.id)).resolves.toMatchObject([
        { id: snapshot.id },
      ]);
      await expect(restic.ls(repository, key, placement, snapshot.id, source)).resolves.toEqual(
        expect.arrayContaining([expect.objectContaining({ path: join(source, 'a.txt') })]),
      );
    } finally {
      prune!.kill('SIGCONT');
      await once(prune!, 'exit');
    }
  }, 60_000);

  it('stops a snapshot lookup when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(restic.snapshot(repository, key, placement, 'latest', controller.signal)).rejects.toThrow();
  }, 30_000);

  it('reports a missing restic binary with a clear error', async () => {
    await withoutRestic(async () => {
      await expect(restic.isAvailable()).resolves.toBe(false);
      await expect(restic.snapshots(repository, key, placement)).rejects.toThrow(ResticNotFoundError);
      await expect(restic.backup(repository, key, placement, [source])).rejects.toThrow(ResticNotFoundError);
    });
  }, 30_000);

  it('notices restic once it is installed', async () => {
    await withoutRestic(() => expect(restic.isAvailable()).resolves.toBe(false));

    await expect(restic.isAvailable()).resolves.toBe(true);
  }, 30_000);
});
