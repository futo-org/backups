import { defaults } from '@futo-org/backups-api-client';
import packageJson from '../../package.json' with { type: 'json' };
import type { ModuleConfig } from '../moduleConfig.js';

export const ClientHeader = {
  SdkVersion: 'x-sdk-version',
  HostApp: 'x-host-app',
  HostVersion: 'x-host-version',
} as const;

let currentHost: ModuleConfig['host'];

export const clientHeaders = (): Record<string, string> => ({
  [ClientHeader.SdkVersion]: packageJson.version,
  ...(currentHost && { [ClientHeader.HostApp]: currentHost.app, [ClientHeader.HostVersion]: currentHost.version }),
});

export const resticUserAgent = () =>
  [
    'restic',
    `futo-backups-sdk/${packageJson.version}`,
    ...(currentHost ? [`${currentHost.app}/${currentHost.version}`] : []),
  ].join(' ');

export const applyClientHeaders = (host: ModuleConfig['host']) => {
  currentHost = host;
  defaults.headers = {
    ...defaults.headers,
    [ClientHeader.HostApp]: undefined,
    [ClientHeader.HostVersion]: undefined,
    ...clientHeaders(),
  };
};
