import '@common/server/otel';

import { NestFactory } from '@nestjs/core';
import { env } from './env.js';
import { ApiModule } from './modules/api.module.js';
import { useSwagger } from './utils/openapi.js';

async function bootstrap() {
  const app = await NestFactory.create(ApiModule, { rawBody: true });
  app.setGlobalPrefix('/api');
  useSwagger(app, { write: env.NODE_ENV === 'development' });
  await app.listen(env.YUCCA_API_PORT);
}

void bootstrap();
