import '@common/server/otel';

import { NestFactory } from '@nestjs/core';
import { workerEnv } from './env.worker.js';
import { WorkerModule } from './modules/worker.module.js';

async function bootstrap() {
  const app = await NestFactory.create(WorkerModule);
  await app.listen(workerEnv.YUCCA_METRICS_WORKER_PORT);
}

void bootstrap();
