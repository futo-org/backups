import { NestApplication, NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerCustomOptions, SwaggerDocumentOptions, SwaggerModule } from '@nestjs/swagger';
import { PGliteDialect } from 'kysely-pglite-dialect';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { OrchestrationApiModule } from '../index.js';
import { createPGlite } from './pglite.js';

async function main() {
  const database = await createPGlite();
  const app = await NestFactory.create<NestApplication>(
    OrchestrationApiModule.forRootAsync({
      useFactory: () => ({
        dialect: new PGliteDialect(database),
      }),
    }),
  );

  app.setGlobalPrefix('api');

  const builder = new DocumentBuilder().setTitle('FUTO Backups').setDescription('FUTO Backups SDK');

  const config = builder.build();

  const options: SwaggerDocumentOptions = {
    operationIdFactory: (_: string, methodKey: string) => methodKey,
  };

  const specification = cleanupOpenApiDoc(SwaggerModule.createDocument(app, config, options));

  const customOptions: SwaggerCustomOptions = {
    swaggerOptions: {
      persistAuthorization: true,
    },
    jsonDocumentUrl: '/api/spec.json',
    yamlDocumentUrl: '/api/spec.yaml',
    customSiteTitle: 'FUTO Backups SDK Documentation',
  };

  SwaggerModule.setup('doc', app, specification, customOptions);

  const outputPath = resolve(process.cwd(), 'openapi-specs.json');
  writeFileSync(outputPath, JSON.stringify(specification, null, 2), { encoding: 'utf8' });

  await app.close();
  await database.close();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
