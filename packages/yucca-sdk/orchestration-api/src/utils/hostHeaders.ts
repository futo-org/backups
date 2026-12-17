import { defaults } from '@futo-org/backups-api-client';
import type { ModuleConfig } from '../moduleConfig.js';

export const HostHeader = {
  App: 'x-host-app',
  Version: 'x-host-version',
} as const;

export const applyHostHeaders = (host: ModuleConfig['host']) => {
  defaults.headers = {
    ...defaults.headers,
    [HostHeader.App]: host?.app,
    [HostHeader.Version]: host?.version,
  };
};
