import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ADMIN_OPENAPI, API_OPENAPI } from 'src/constants.js';
import { AdminModule } from 'src/modules/admin.module.js';
import { ApiModule } from 'src/modules/api.module.js';
import { useSwagger } from 'src/utils/openapi.js';

async function main() {
  for (const [module, options] of [
    [ApiModule, API_OPENAPI],
    [AdminModule, ADMIN_OPENAPI],
  ] as const) {
    const app = await NestFactory.create<NestExpressApplication>(module, { preview: true });
    app.setGlobalPrefix('/api');
    useSwagger(app, { ...options, write: true });
    await app.close();
  }
}

void main().then(
  // eslint-disable-next-line unicorn/no-process-exit
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    // eslint-disable-next-line unicorn/no-process-exit
    process.exit(1);
  },
);
