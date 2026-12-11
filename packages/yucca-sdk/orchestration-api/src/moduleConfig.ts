import type { Dialect } from 'kysely';
import type { Socket } from 'socket.io';
import { GatewayEvent } from './events/events.gateway.js';
import type { ResticProxyThrottle } from './proxy/resticProxy.js';

export const ModuleConfigProvider = Symbol('ModuleConfig');

export type AuthenticatedUser = { user: { isAdmin: boolean } };
export type AuthenticateFn = (client: Socket) => Promise<AuthenticatedUser>;

export type ImmichDatabaseDumpConfig = {
  enabled: boolean;
  keepLastAmount: number;
};

export type DatabaseDumpTagName = 'yucca.v1.immichBackupFileName' | 'yucca.v1.stateDumpFileName';

export type DatabaseHooks = {
  tagName: DatabaseDumpTagName;
  dump(signal: AbortSignal): Promise<string>;
  cleanup?(): Promise<void>;
  restore(fileName: string): Promise<void>;
};

export type ImmichIntegration = {
  dataPath: string;
  dataFolders: string[];
  libraries: {
    id: string;
    name: string;
    importPaths: string[];
    exclusionPatterns: string[];
  }[];
  hooks: {
    getImmichDatabaseDumpConfig(): Promise<ImmichDatabaseDumpConfig>;
    configureImmichDatabaseDump(config: Partial<ImmichDatabaseDumpConfig>): Promise<void>;
    enterMaintenanceRollback(
      repositoryId: string,
      snapshotId: string,
      backupFileName?: string,
    ): Promise<{ jwt: string }>;
  };
};

export type ResticEndpointsConfig = {
  listen: string;
  publicUrl?: string;
};

export type ModuleConfig = {
  dialect: Dialect;

  statePath: string;
  cachePath?: string;
  resticWalkConcurrency?: number;
  wellKnownUrl?: string;
  externalBaseUrl?: string;
  requireWsAuth?: boolean;
  requireSession?: boolean;
  /**
   * Hold an advisory lock to elect one module instance as 'leader' for jobs.
   * Do not use this with PGlite/any other single-connection dialect as this will saturate its only connection.
   */
  requireLock?: boolean;
  developmentMode?: boolean;
  throttle?: ResticProxyThrottle;
  resticEndpoints?: ResticEndpointsConfig;

  authenticate?: AuthenticateFn;
  onInternalEvent?: (event: GatewayEvent) => void;

  databaseHooks?: DatabaseHooks;

  immichIntegration?: ImmichIntegration;

  host?: {
    app: string;
    version: string;
  };
};
