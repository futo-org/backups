import {
  ConfigRepository,
  type DatabaseHooks,
  LoggingRepository,
  OrchestrationApiModule,
  SessionService,
  YuccaService,
} from '@futo-org/backups-orchestrator-api';
import { createPGliteDatabase } from '@futo-org/backups-orchestrator-api/pglite';
import { createPostgresDatabase, type PostgresEventBus } from '@futo-org/backups-orchestrator-api/postgres';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express from 'express';
import type { Dialect } from 'kysely';
import { ZodValidationPipe } from 'nestjs-zod';
import { mkdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { deviceDashboard, runDevices } from './devices.js';
import { type Env, readEnv } from './env.js';

type Database = { dialect: Dialect; databaseHooks?: DatabaseHooks; events?: PostgresEventBus };

const openDatabase = async (env: Env): Promise<Database> => {
  if (env.databaseUrl) {
    return createPostgresDatabase(env.databaseUrl);
  }

  return createPGliteDatabase(resolve(env.statePath, 'state-pglite'), env.statePath);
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

  const deviceDir =
    process.env.FUTO_BUNDLED_DEVICES === '1' && !env.databaseUrl ? resolve(env.statePath, 'devices') : undefined;
  app.use(
    '/api/standalone/features',
    (request: express.Request, response: express.Response, next: express.NextFunction) => {
      if (request.method !== 'GET' || request.path !== '/') {
        next();
        return;
      }
      response.setHeader('Cache-Control', 'no-store');
      response.json({ devices: !!deviceDir });
    },
  );
  if (deviceDir) {
    app.use('/api/device-backups', deviceDashboard(deviceDir, app.get(SessionService)));
  }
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

  if (deviceDir) {
    app.getHttpServer().once('close', runDevices(deviceDir, app.get(ConfigRepository), app.get(SessionService)));
  }

  logger.log(`FUTO Backups listening on http://${env.host}:${env.port}`);
  logger.log(`State directory: ${env.statePath}`);
}

void bootstrap();
