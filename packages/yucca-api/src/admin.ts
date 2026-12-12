import '@common/server/otel';

import { NestFactory } from '@nestjs/core';
import { ADMIN_OPENAPI } from './constants.js';
import { adminEnv } from './env.admin.js';
import { env } from './env.js';
import { AdminModule } from './modules/admin.module.js';
import { useSwagger } from './utils/openapi.js';

async function bootstrap() {
  const app = await NestFactory.create(AdminModule);
  app.setGlobalPrefix('/api');
  useSwagger(app, { ...ADMIN_OPENAPI, write: env.NODE_ENV === 'development' });
  await app.listen(adminEnv.YUCCA_ADMIN_API_PORT);
}

void bootstrap();
