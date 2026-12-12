import '@common/server/otel';

import { NestFactory } from '@nestjs/core';
import { API_OPENAPI } from './constants.js';
import { apiEnv } from './env.api.js';
import { env } from './env.js';
import { ApiModule } from './modules/api.module.js';
import { useSwagger } from './utils/openapi.js';

async function bootstrap() {
  const app = await NestFactory.create(ApiModule, { rawBody: true });
  app.setGlobalPrefix('/api');
  useSwagger(app, { ...API_OPENAPI, write: env.NODE_ENV === 'development' });
  await app.listen(apiEnv.YUCCA_API_PORT);
}

void bootstrap();
