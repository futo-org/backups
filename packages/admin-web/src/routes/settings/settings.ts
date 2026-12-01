import type { SettingsValueDto } from '$lib/api/fetch-client';

export const settingKeys = [
  {
    key: 'restic_pack_size_mib',
    description: 'Integer from 1 to 128; restic pack size in MiB. Default 16.',
  },
  {
    key: 'connections_math',
    description:
      'Client-evaluated expression of integers, cores, min, max and + - * /, e.g. "min(cores * 2, 32)". Default "16".',
  },
] as const;

const scopeCodePattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const connectionsMathPattern = /^[\d\s+\-*/(),a-z]+$/;

export const scopeError = (scope: string): string | null => {
  if (scope === 'global') {
    return null;
  }
  const [kind, code, ...rest] = scope.split(':');
  if ((kind === 'site' || kind === 'cluster') && code && rest.length === 0 && scopeCodePattern.test(code)) {
    return null;
  }
  return "Expected 'global', 'site:<code>' or 'cluster:<code>' (lowercase letters, digits and dashes)";
};

export const scopeRank = (scope: string) => (scope === 'global' ? 0 : scope.startsWith('site:') ? 1 : 2);

export type ParsedValue = { value: SettingsValueDto; errors: [] } | { value: null; errors: string[] };

export const parseValue = (raw: string): ParsedValue => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      value: null,
      errors: [`Invalid JSON: ${(error as Error).message}`],
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { value: null, errors: ['The value must be a JSON object'] };
  }

  const errors: string[] = [];
  const known = new Set<string>(settingKeys.map(({ key }) => key));
  for (const key of Object.keys(parsed)) {
    if (!known.has(key)) {
      errors.push(`Unknown key '${key}'`);
    }
  }

  const { restic_pack_size_mib: packSize, connections_math: connectionsMath } = parsed as Record<string, unknown>;
  if (
    packSize !== undefined &&
    (typeof packSize !== 'number' || !Number.isInteger(packSize) || packSize < 1 || packSize > 128)
  ) {
    errors.push('restic_pack_size_mib must be an integer from 1 to 128');
  }
  if (
    connectionsMath !== undefined &&
    (typeof connectionsMath !== 'string' || !connectionsMathPattern.test(connectionsMath))
  ) {
    errors.push('connections_math must be a string of integers, cores, min, max and + - * / ( ) ,');
  }

  return errors.length > 0 ? { value: null, errors } : { value: parsed as SettingsValueDto, errors: [] };
};
