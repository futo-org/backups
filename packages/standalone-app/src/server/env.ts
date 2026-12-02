import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { z } from 'zod';

const optionalString = z.string().trim().min(1).optional();

const schema = z.object({
  PORT: z.coerce.number().int().min(1).max(65_535).default(22_676),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  YUCCA_STATE_PATH: z.string().trim().min(1).default(resolve(homedir(), '.yucca')),
  YUCCA_CACHE_PATH: optionalString,
  YUCCA_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  YUCCA_WELL_KNOWN_URL: optionalString,
  YUCCA_UI_PATH: optionalString,
  YUCCA_DISABLE_AUTH: z.stringbool().default(false),
  RESTIC_WALK_CONCURRENCY: z.coerce.number().int().min(1).optional(),
  YUCCA_RESTIC_ENDPOINTS_LISTEN: optionalString,
  YUCCA_RESTIC_ENDPOINTS_PUBLIC_URL: z.url({ protocol: /^https?$/ }).optional(),
});

export type Env = {
  port: number;
  host: string;
  statePath: string;
  cachePath?: string;
  databaseUrl?: string;
  wellKnownUrl?: string;
  uiPath?: string;
  disableAuth: boolean;
  resticWalkConcurrency?: number;
  resticEndpoints?: { listen: string; publicUrl?: string };
};

export const readEnv = (source: NodeJS.ProcessEnv = process.env): Env => {
  const present = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value.trim() !== ''),
  );

  const parsed = schema.parse({
    ...present,
    YUCCA_WELL_KNOWN_URL: present.YUCCA_WELL_KNOWN_URL ?? present.FUTO_BACKUPS_WELL_KNOWN_URL,
  });

  return {
    port: parsed.PORT,
    host: parsed.HOST,
    statePath: resolve(parsed.YUCCA_STATE_PATH),
    cachePath: parsed.YUCCA_CACHE_PATH ? resolve(parsed.YUCCA_CACHE_PATH) : undefined,
    databaseUrl: parsed.YUCCA_DATABASE_URL,
    wellKnownUrl: parsed.YUCCA_WELL_KNOWN_URL,
    uiPath: parsed.YUCCA_UI_PATH ? resolve(parsed.YUCCA_UI_PATH) : undefined,
    disableAuth: parsed.YUCCA_DISABLE_AUTH,
    resticWalkConcurrency: parsed.RESTIC_WALK_CONCURRENCY,
    resticEndpoints: parsed.YUCCA_RESTIC_ENDPOINTS_LISTEN
      ? { listen: parsed.YUCCA_RESTIC_ENDPOINTS_LISTEN, publicUrl: parsed.YUCCA_RESTIC_ENDPOINTS_PUBLIC_URL }
      : undefined,
  };
};
