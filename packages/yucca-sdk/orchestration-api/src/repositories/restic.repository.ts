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
import type { ResticEndpoint } from '../backends/backend.js';
import { RepositorySnapshotRestoreRequestDto } from '../dto/repository.dto.js';
import { resticUserAgent } from '../utils/clientHeaders.js';
import { explainMissingRestic, ResticNotFoundError } from '../utils/errors.js';
import type { ExcludeScope } from '../utils/exclude.js';
import { createSampledLogWriter, RetentionPolicy } from '../utils/restic.js';
import { ConfigRepository, ResticKey, ResticPlacement, toResticPassword } from './config.repository.js';
import { ModuleConfigRepository } from './moduleConfig.repository.js';
import { SupportContextRepository } from './supportContext.repository.js';

const DEFAULT_WALK_CONCURRENCY = 64;

type Targetable = {
  insecureTls(enabled?: boolean): unknown;
  option(option?: string): unknown;
  repository(repository: string): unknown;
  toEnv(): Record<string, string>;
};

type Traceable = {
  httpUserAgent(userAgent: string): unknown;
  verbose(level?: boolean | number): unknown;
  on(event: 'process', listener: (process: ChildProcess) => void): unknown;
};

@Injectable()
export class ResticRepository {
  private versionInfo?: ReturnType<typeof version>;

  constructor(
    private readonly config: ConfigRepository,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly supportContext: SupportContextRepository,
  ) {}

  private get cacheDir() {
    return this.moduleConfig.get().cachePath;
  }

  private target<T extends Targetable>(builder: T, endpoint: ResticEndpoint, connections: number): T {
    const { repository, environment, insecureTls } = typeof endpoint === 'string' ? { repository: endpoint } : endpoint;
    builder.option(`${repository.startsWith('s3:') ? 's3' : 'rest'}.connections=${connections}`);
    builder.repository(repository);
    if (insecureTls) {
      builder.insecureTls();
    }
    if (environment) {
      const toEnv = builder.toEnv.bind(builder);
      builder.toEnv = () => ({ ...toEnv(), ...environment });
    }
    return builder;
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

  async init(repository: ResticEndpoint, key: ResticKey, placement: ResticPlacement) {
    const { connections } = await this.config.getResticOptions(placement);
    await this.traced('init', this.target(init(), repository, connections))
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .run()
      .catch(explainMissingRestic);
  }

  async backup(
    repository: ResticEndpoint,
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
    const scopes = excludeScopes.filter(({ paths }) => paths.length > 0);

    // restic's default parent match includes the hostname, which in a container changes on every recreate and
    // would force a full re-read.
    return await this.traced('backup', this.target(backup(), repository, connections))
      .packSize(packSizeMib)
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
      .on('event', write)
      .run()
      .catch(explainMissingRestic);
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
    repository: ResticEndpoint,
    key: ResticKey,
    placement: ResticPlacement,
    snapshotId: string,
    { include, target }: RepositorySnapshotRestoreRequestDto,
    log?: (event: RestoreMessage) => void,
    signal?: AbortSignal,
  ) {
    const write = createSampledLogWriter(log);
    const { connections } = await this.config.getResticOptions(placement);

    let command = this.traced('restore', this.target(restore(), repository, connections))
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

  async ls(repository: ResticEndpoint, key: ResticKey, placement: ResticPlacement, snapshotId: string, path: string) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('ls', this.target(ls(), repository, connections))
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .snapshot(snapshotId)
      .directory(path)
      .noLock()
      .run()
      .catch(explainMissingRestic);
  }

  async stats(repository: ResticEndpoint, key: ResticKey, placement: ResticPlacement, signal?: AbortSignal) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('stats', this.target(stats(), repository, connections))
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .signal(signal)
      .modeRawData()
      .run()
      .catch(explainMissingRestic);
  }

  async snapshots(repository: ResticEndpoint, key: ResticKey, placement: ResticPlacement) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('snapshots', this.target(snapshots(), repository, connections))
      .noLock()
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .run()
      .catch(explainMissingRestic);
  }

  async snapshot(
    repository: ResticEndpoint,
    key: ResticKey,
    placement: ResticPlacement,
    snapshotId: string,
    signal?: AbortSignal,
  ) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('snapshots', this.target(snapshots(), repository, connections))
      .noLock()
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .snapshot(snapshotId)
      .signal(signal)
      .run()
      .catch(explainMissingRestic);
  }

  async forget(
    repository: ResticEndpoint,
    key: ResticKey,
    placement: ResticPlacement,
    snapshotId: string,
    prune = true,
    signal?: AbortSignal,
  ) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('forget', this.target(forget(), repository, connections))
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .snapshot(snapshotId)
      .prune(prune)
      .signal(signal)
      .run()
      .catch(explainMissingRestic);
  }

  async forgetByPolicy(
    repository: ResticEndpoint,
    key: ResticKey,
    placement: ResticPlacement,
    policy: RetentionPolicy,
    signal?: AbortSignal,
  ) {
    const { connections } = await this.config.getResticOptions(placement);
    // Policies are measured from each group's newest snapshot, so grouping by the container's hostname leaves the
    // snapshots of every previous container in a group that never expires.
    return await this.traced('forget', this.target(forget(), repository, connections))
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

  async prune(repository: ResticEndpoint, key: ResticKey, placement: ResticPlacement, signal?: AbortSignal) {
    const { connections, packSizeMib } = await this.config.getResticOptions(placement);
    return await this.traced('prune', this.target(prune(), repository, connections))
      .packSize(packSizeMib)
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .signal(signal)
      .run()
      .catch(explainMissingRestic);
  }

  async keyList(repository: ResticEndpoint, key: ResticKey, placement: ResticPlacement) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('key list', this.target(keyList(), repository, connections))
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .run()
      .catch(explainMissingRestic);
  }

  async unlockAll(repository: ResticEndpoint, key: ResticKey, placement: ResticPlacement) {
    const { connections } = await this.config.getResticOptions(placement);
    return await this.traced('unlock', this.target(unlock(), repository, connections))
      .removeAll()
      .cacheDir(this.cacheDir)
      .password(toResticPassword(key))
      .run()
      .catch(explainMissingRestic);
  }
}
