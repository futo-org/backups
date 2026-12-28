import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPOSITORY = resolve(import.meta.dirname, '../../../../..');
const YUCCA_API = process.env.YUCCA_API_BUILD ?? join(REPOSITORY, 'packages/yucca-api');
const ORCHESTRATION_API = join(REPOSITORY, 'packages/yucca-sdk/orchestration-api');

export const requireFrom = (root) => createRequire(join(root, 'package.json'));
export const importFrom = (root, name) => import(pathToFileURL(requireFrom(root).resolve(name)));
export const loadFrom = (root, file) => import(pathToFileURL(join(root, 'dist', file)));

const filesIn = (directory) =>
  readdirSync(directory, { recursive: true })
    .filter((file) => file.endsWith('.dto.js'))
    .toSorted();

export const roots = { yucca: YUCCA_API, orchestration: ORCHESTRATION_API };

export const loadDtos = async (root) => {
  const modules = [];
  for (const file of filesIn(join(root, 'dist/dto'))) {
    modules.push({ file, exports: await loadFrom(root, join('dto', file)) });
  }
  return modules;
};

const appModules = {
  api: [YUCCA_API, async () => (await loadFrom(YUCCA_API, 'modules/api.module.js')).ApiModule],
  admin: [YUCCA_API, async () => (await loadFrom(YUCCA_API, 'modules/admin.module.js')).AdminModule],
  orchestration: [
    ORCHESTRATION_API,
    async () => {
      const { OrchestrationApiModule } = await loadFrom(ORCHESTRATION_API, 'index.js');
      return OrchestrationApiModule.forRootAsync({ useFactory: () => ({ dialect: {} }) });
    },
  ],
};

export const controllersOf = async (role) => {
  const [root, loadModule] = appModules[role];
  const { NestFactory } = await importFrom(root, '@nestjs/core');
  const app = await NestFactory.create(await loadModule(), { preview: true, logger: false });
  return [...app.container.getModules().values()].flatMap((module) =>
    [...module.controllers.values()].map((controller) => controller.metatype),
  );
};
