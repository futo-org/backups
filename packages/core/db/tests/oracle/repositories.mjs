import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packages } from './toolchain.mjs';

const source = join(packages, 'yucca-api', 'src');
const require = createRequire(join(packages, 'yucca-api', 'package.json'));
const typescript = require('typescript');

const stubs = {
  '@common/server/otel': 'export class LoggerRepository {}',
  'src/env.js': 'export const env = { NODE_ENV: "production" };',
  'src/schema/index.js': 'export const DB = undefined;',
};

registerHooks({
  resolve(specifier, context, next) {
    if (specifier in stubs) {
      return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    }
    if (specifier.startsWith('src/')) {
      const file = join(source, specifier.slice(4)).replace(/\.js$/, '.ts');
      return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(pathToFileURL(source).href)) {
      return next(url, context);
    }
    const { outputText } = typescript.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
      },
    });
    return { format: 'module', source: outputText, shortCircuit: true };
  },
});

await import(pathToFileURL(require.resolve('reflect-metadata')).href);
const load = (path) => import(pathToFileURL(join(source, 'repositories', path)).href);

export const { DatabaseRepository } = await load('database.repository.ts');
export const { inTransaction } = await load('transaction.ts');
