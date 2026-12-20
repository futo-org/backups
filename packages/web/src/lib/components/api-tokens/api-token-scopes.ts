import type { ApiTokenScope } from '@futo-org/backups-api-client';
import { msg } from 'svelte-i18n-lingui';

export type ApiTokenAccess = 'none' | 'read' | 'write';

export type ApiTokenResource =
  | 'account'
  | 'repositories'
  | 'metrics'
  | 'connections'
  | 'notifications'
  | 'billing';

export const API_TOKEN_RESOURCES = [
  {
    resource: 'account',
    levels: ['read'],
    examplePath: 'auth',
    title: msg`Account`,
    description: msg`Your name, email address and enabled features.`,
  },
  {
    resource: 'repositories',
    levels: ['read', 'write'],
    examplePath: 'repository',
    title: msg`Backups`,
    description: msg`Read lists backups and their history. Write also creates and changes them, and hands out storage access to them.`,
  },
  {
    resource: 'metrics',
    levels: ['read', 'write'],
    examplePath: 'metrics/prometheus',
    title: msg`Backup reports`,
    description: msg`Read exposes the status, size and storage of your backups and connections as Prometheus metrics. Write also reports when backups start and finish, their size and their logs.`,
  },
  {
    resource: 'connections',
    levels: ['read', 'write'],
    examplePath: 'connections',
    title: msg`Connections`,
    description: msg`Read lists connections. Write also adds, renames and removes them.`,
  },
  {
    resource: 'notifications',
    levels: ['read', 'write'],
    examplePath: 'notifications/backups',
    title: msg`Notification settings`,
    description: msg`Read shows which backup emails you get. Write also changes them.`,
  },
  {
    resource: 'billing',
    levels: ['read'],
    examplePath: 'billing',
    title: msg`Billing`,
    description: msg`Your plan and storage usage.`,
  },
] satisfies {
  resource: ApiTokenResource;
  levels: Exclude<ApiTokenAccess, 'none'>[];
  examplePath?: string;
  title: ReturnType<typeof msg>;
  description: ReturnType<typeof msg>;
}[];

export const toScopes = (
  access: Partial<Record<ApiTokenResource, ApiTokenAccess>>,
): ApiTokenScope[] =>
  API_TOKEN_RESOURCES.flatMap(({ resource }) => {
    const level = access[resource];
    return level && level !== 'none'
      ? [`${resource}:${level}` as ApiTokenScope]
      : [];
  });

export const accessOf = (
  scopes: readonly string[],
  resource: ApiTokenResource,
): ApiTokenAccess => {
  if (scopes.includes(`${resource}:write`)) {
    return 'write';
  }
  return scopes.includes(`${resource}:read`) ? 'read' : 'none';
};

export const examplePath = (scopes: readonly string[]) =>
  API_TOKEN_RESOURCES.find(
    (entry) =>
      'examplePath' in entry && accessOf(scopes, entry.resource) !== 'none',
  )?.examplePath;

export type ApiTokenExpiry = '7' | '30' | '90' | '365' | 'custom' | 'never';

const DAY_MS = 86_400_000;

export const expiryDate = (
  expiry: ApiTokenExpiry,
  customDate: string,
  now = new Date(),
): Date | null | undefined => {
  if (expiry === 'never') {
    return null;
  }
  if (expiry !== 'custom') {
    return new Date(now.getTime() + Number(expiry) * DAY_MS);
  }
  const date = new Date(`${customDate}T23:59:59.999Z`);
  return Number.isNaN(date.getTime()) || date <= now ? undefined : date;
};
