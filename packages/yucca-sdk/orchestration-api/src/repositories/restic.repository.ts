import {
  backup,
  type BackupMessage,
  features,
  forget,
  init,
  keyList,
  ls,
  prune,
  restore,
  type RestoreMessage,
  snapshots,
  stats,
  unlock,
  version,
} from '@futo-org/restic-wrapper';
import { Injectable } from '@nestjs/common';
import type { ChildProcess } from 'node:child_process';
import { RepositorySnapshotRestoreRequestDto } from '../dto/repository.dto.js';
import { resticUserAgent } from '../utils/clientHeaders.js';
import { explainMissingRestic, type Interruption, LeadershipLostError, ResticNotFoundError } from '../utils/errors.js';
import type { ExcludeScope } from '../utils/exclude.js';
import { createSampledLogWriter, RetentionPolicy } from '../utils/restic.js';
import { ConfigRepository, ResticKey, ResticPlacement, toResticPassword } from './config.repository.js';
import { ModuleConfigRepository } from './moduleConfig.repository.js';
import { SupportContextRepository } from './supportContext.repository.js';

const DEFAULT_WALK_CONCURRENCY = 64;

type Traceable = {
  httpUserAgent(userAgent: string): unknown;
  verbose(level?: boolean | number): unknown;
  on(event: 'process', listener: (process: ChildProcess) => void): unknown;
};

@Injectable()
export class ResticRepository {
  static stopGraceMs = 60_000;
  static shutdownStopGraceMs = 20_000;

  private versionInfo?: ReturnType<typeof version>;
  private readonly runningBackups = new Set<(reason: Interruption) => void>();

  constructor(
    private readonly config: ConfigRepository,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly supportContext: SupportContextRepository,
  ) {}

  private get cacheDir() {
    return this.moduleConfig.get().cachePath;
  }

  private traced<T extends Traceable>(command: string, builder: T): T {
    builder.httpUserAgent(resticUserAgent());
    const session = this.supportContext.current();
    if (session) {
      builder.verbose(session.verbosity);
      builder.on('process', (process) => session.attach(process, command));
    }

    return builder;
  }

  async init(repository: string, key: ResticKey, placement: ResticPlacement) {
    const { connections } = await this.config.getResticOptions(placement);
    await this.traced('init', init())
      .option(`rest.connections=${connections}`)
      .repository(repository)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .run()
      .catch(explainMissingRestic);
  }

  async backup(
    repository: string,
    key: ResticKey,
    placement: ResticPlacement,
    paths: string[],
    log?: (event: BackupMessage) => void,
    signal?: AbortSignal,
    tags: string[] = [],
    parent?: string,
    totalKnown = false,
    excludeScopes: ExcludeScope[] = [],
  ) {
    const write = createSampledLogWriter(log);
    const { connections, packSizeMib } = await this.config.getResticOptions(placement);
    const walkConcurrency = await this.walkConcurrency();
    const gracefulStop = await this.supportsGracefulStop();
    const scopes = excludeScopes.filter(({ paths }) => paths.length > 0);

    // restic's default parent match includes the hostname, which in a container changes on every recreate and
    // would force a full re-read.
    return await this.traced('backup', backup())
      .option(`rest.connections=${connections}`)
      .packSize(packSizeMib)
      .repository(repository)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .tag(...tags)
      .groupBy('paths')
      .parent(parent)
      .walkConcurrency(walkConcurrency)
      // A serial walk is faster with restic's scan running ahead of it, which warms the cache.
      .noScan(totalKnown && (walkConcurrency ?? 1) > 1)
      .addFile(...paths)
      .excludeCaches()
      .iexcludeScopedGlob(...(scopes.some(({ patterns }) => patterns.length > 0) ? scopes : []))
      .signal(signal)
      .gracefulStop(gracefulStop ? ResticRepository.stopGraceMs : false)
      .on('process', (child) => {
        if (gracefulStop && child.pid !== undefined) {
          this.killWhenInterrupted(child);
        }
      })
      .on('event', write)
      .run()
      .catch(explainMissingRestic);
  }

  interruptBackups(reason: Interruption) {
    for (const interrupt of this.runningBackups) {
      interrupt(reason);
    }
  }

  private killWhenInterrupted(child: ChildProcess) {
    let kill: NodeJS.Timeout | undefined;
    const interrupt = (reason: Interruption) => {
      // The new leader may unlock and prune this repository right away, while restic would still be writing to it.
      if (reason instanceof LeadershipLostError) {
        child.kill('SIGKILL');
        return;
      }

      kill ??= setTimeout(() => child.kill('SIGKILL'), ResticRepository.shutdownStopGraceMs);
    };

    this.runningBackups.add(interrupt);
    child.once('exit', () => {
      clearTimeout(kill);
      this.runningBackups.delete(interrupt);
    });
  }

  private async walkConcurrency() {
    const configured = this.moduleConfig.get().resticWalkConcurrency;
    if (configured !== undefined) {
      return configured;
    }

    // Only FUTO's restic build walks in parallel; upstream restic rejects the flag.
    const futoBuild = await this.version().then(
      (info) => info.version.includes('+futo.'),
      () => false,
    );
    return futoBuild ? DEFAULT_WALK_CONCURRENCY : undefined;
  }

  async supportsScopedExcludes() {
    return await this.version().then(
      (info) => features(info).iexcludeScopedGlob,
      () => false,
    );
  }

  private async supportsGracefulStop() {
    return await this.version().then(
      (info) => features(info).gracefulStop,
      () => false,
    );
  }

  async isAvailable() {
    try {
      await this.version();
      return true;
    } catch (error) {
      return !(error instanceof ResticNotFoundError);
    }
  }

  private version() {
    this.versionInfo ??= version().catch((error: unknown) => {
      this.versionInfo = undefined;
      return explainMissingRestic(error);
    });
    return this.versionInfo;
  }

  async restore(
    repository: string,
    key: ResticKey,
    placement: ResticPlacement,
    snapshotId: string,
    { include, target }: RepositorySnapshotRestoreRequestDto,
    log?: (event: RestoreMessage) => void,
    signal?: AbortSignal,
  ) {
    const write = createSampledLogWriter(log);
    const { connections } = await this.config.getResticOptions(placement);

    let command = this.traced('restore', restore())
      .option(`rest.connections=${connections}`)
      .repository(repository)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .snapshot(snapshotId)
      .target(target ?? '/')
      .signal(signal)
      .on('event', write);

    if (include) {
      command = command.include(...include);
    }

    return await command.run().catch(explainMissingRestic);
  }

  async ls(repository: string, key: ResticKey, placement: ResticPlacement, snapshotId: string, path: string) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('ls', ls())
      .option(`rest.connections=${connections}`)
      .repository(repository)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .snapshot(snapshotId)
      .directory(path)
      .noLock()
      .run()
      .catch(explainMissingRestic);
  }

  async stats(repository: string, key: ResticKey, placement: ResticPlacement, signal?: AbortSignal) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('stats', stats())
      .option(`rest.connections=${connections}`)
      .repository(repository)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .signal(signal)
      .modeRawData()
      .run()
      .catch(explainMissingRestic);
  }

  async snapshots(repository: string, key: ResticKey, placement: ResticPlacement) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('snapshots', snapshots())
      .option(`rest.connections=${connections}`)
      .noLock()
      .repository(repository)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .run()
      .catch(explainMissingRestic);
  }

  async snapshot(
    repository: string,
    key: ResticKey,
    placement: ResticPlacement,
    snapshotId: string,
    signal?: AbortSignal,
  ) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('snapshots', snapshots())
      .option(`rest.connections=${connections}`)
      .noLock()
      .repository(repository)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .snapshot(snapshotId)
      .signal(signal)
      .run()
      .catch(explainMissingRestic);
  }

  async forget(
    repository: string,
    key: ResticKey,
    placement: ResticPlacement,
    snapshotId: string,
    prune = true,
    signal?: AbortSignal,
  ) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('forget', forget())
      .option(`rest.connections=${connections}`)
      .repository(repository)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .snapshot(snapshotId)
      .prune(prune)
      .signal(signal)
      .run()
      .catch(explainMissingRestic);
  }

  async forgetByPolicy(
    repository: string,
    key: ResticKey,
    placement: ResticPlacement,
    policy: RetentionPolicy,
    signal?: AbortSignal,
  ) {
    const { connections } = await this.config.getResticOptions(placement);
    // Policies are measured from each group's newest snapshot, so grouping by the container's hostname leaves the
    // snapshots of every previous container in a group that never expires.
    return await this.traced('forget', forget())
      .option(`rest.connections=${connections}`)
      .repository(repository)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .signal(signal)
      .groupBy('paths')
      .keepLast(policy.keepLast)
      .keepWithin(policy.keepWithin)
      .keepWithinHourly(policy.keepWithinHourly)
      .keepWithinDaily(policy.keepWithinDaily)
      .keepWithinWeekly(policy.keepWithinWeekly)
      .keepWithinMonthly(policy.keepWithinMonthly)
      .keepWithinYearly(policy.keepWithinYearly)
      .run()
      .catch(explainMissingRestic);
  }

  async prune(repository: string, key: ResticKey, placement: ResticPlacement, signal?: AbortSignal) {
    const { connections, packSizeMib } = await this.config.getResticOptions(placement);
    return await this.traced('prune', prune())
      .option(`rest.connections=${connections}`)
      .packSize(packSizeMib)
      .repository(repository)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .signal(signal)
      .run()
      .catch(explainMissingRestic);
  }

  async keyList(repository: string, key: ResticKey, placement: ResticPlacement) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('key list', keyList())
      .option(`rest.connections=${connections}`)
      .repository(repository)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .run()
      .catch(explainMissingRestic);
  }

  async unlockAll(repository: string, key: ResticKey, placement: ResticPlacement) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('unlock', unlock())
      .option(`rest.connections=${connections}`)
      .removeAll()
      .repository(repository)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .run()
      .catch(explainMissingRestic);
  }
}
