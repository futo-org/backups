import {
  type DatabaseHooks,
  LoggingRepository,
  OrchestrationApiModule,
  YuccaService,
} from '@futo-org/backups-orchestrator-api';
import { createPGliteDatabase } from '@futo-org/backups-orchestrator-api/pglite';
import { createPostgresDatabase, type PostgresEventBus } from '@futo-org/backups-orchestrator-api/postgres';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express from 'express';
import type { Dialect } from 'kysely';
import { ZodValidationPipe } from 'nestjs-zod';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { resolve } from 'node:path';
import { type Env, readEnv } from './env.js';

type Database = { dialect: Dialect; databaseHooks?: DatabaseHooks; events?: PostgresEventBus };

const openDatabase = async (env: Env): Promise<Database> => {
  if (env.databaseUrl) {
    return createPostgresDatabase(env.databaseUrl);
  }

  return createPGliteDatabase(resolve(env.statePath, 'state-pglite'), env.statePath);
};

const readVersion = async (): Promise<string> => {
  const packageJson = await readFile(findPackageJSON(import.meta.url)!, 'utf8');
  return JSON.parse(packageJson).version;
};

async function bootstrap() {
  const env = readEnv();
  const uiPath = env.uiPath ?? resolve(process.cwd(), 'build');
  const indexHtml = resolve(uiPath, 'index.html');

  await stat(indexHtml);

  await mkdir(env.statePath, { recursive: true });

  if (env.cachePath) {
    await mkdir(env.cachePath, { recursive: true });
  }

  const { dialect, databaseHooks, events } = await openDatabase(env);
  const version = await readVersion();

  const app = await NestFactory.create<NestExpressApplication>(
    OrchestrationApiModule.forRootAsync({
      useFactory: () => ({
        dialect,
        statePath: env.statePath,
        cachePath: env.cachePath,
        wellKnownUrl: env.wellKnownUrl,
        requireSession: !env.disableAuth,
        resticWalkConcurrency: env.resticWalkConcurrency,
        resticEndpoints: env.resticEndpoints,
        databaseHooks,
        requireLock: events !== undefined,
        host: { app: 'standalone', version },
        onInternalEvent: events && ((event) => void events.publish(event)),
      }),
    }),
    { forceCloseConnections: true },
  );

  const logger = await app.resolve(LoggingRepository);
  logger.setContext('Bootstrap');

  await events?.listen(app.get(YuccaService));

  app.enableShutdownHooks();
  app.useGlobalPipes(new ZodValidationPipe());
  app.setGlobalPrefix('api');

  app.use(
    express.static(uiPath, {
      setHeaders: (response, path) => {
        if (path.includes('/_app/immutable/')) {
          response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
  app.use((request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (request.method !== 'GET' || request.path.startsWith('/api') || request.path.startsWith('/_app/')) {
      next();
      return;
    }
    response.sendFile(indexHtml);
  });

  await app.listen(env.port, env.host);

  logger.log(`FUTO Backups listening on http://${env.host}:${env.port}`);
  logger.log(`State directory: ${env.statePath}`);
}

void bootstrap();
