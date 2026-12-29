import fs from 'node:fs';
import path from 'node:path';
import { exportedName } from './names.mjs';

const namesOf = (redirect) => (Array.isArray(redirect) ? redirect : [redirect]);

const redirectedExports = (name, tables) => {
  if (tables.classes[name]) {
    return [`export const ${exportedName(name)} = component('${name}', original);`];
  }
  if (tables.modules[name]) {
    const functions = tables.modules[name].map((member) => member.name);
    return functions.map((member) => `export const ${member} = moduleFunction('${name}', '${member}');`);
  }
  throw new Error(`${name} is in manifest.json but not in src/registry.rs`);
};

const componentShim = (source, redirect, tables, glue) =>
  [
    `import { component, moduleFunction } from ${JSON.stringify(glue)};`,
    `import './errors.mjs';`,
    `import * as original from ${JSON.stringify(`@ts-original${source}`)};`,
    `export * from ${JSON.stringify(`@ts-original${source}`)};`,
    ...namesOf(redirect).flatMap((name) => redirectedExports(name, tables)),
  ].join('\n');

const environmentShim = (source, name, glue) =>
  [
    `import { registerEnvironment } from ${JSON.stringify(glue)};`,
    `import { ${name} } from ${JSON.stringify(`@ts-original${source}`)};`,
    `export * from ${JSON.stringify(`@ts-original${source}`)};`,
    `registerEnvironment(${name});`,
  ].join('\n');

const errorsShim = (sources, glue) => {
  const holders = sources.map((source) => source.split('#'));
  return [
    `import { registerErrors } from ${JSON.stringify(glue)};`,
    ...holders.map(([module], index) => `import * as errors${index} from ${JSON.stringify(module)};`),
    ...holders.map(
      ([, member], index) => `registerErrors(() => ${[`errors${index}`, member].filter(Boolean).join('.')});`,
    ),
  ].join('\n');
};

export const writeShims = ({ entry, packageRoot, shimRoot, glue, tables, only }) => {
  fs.rmSync(shimRoot, { recursive: true, force: true });
  fs.mkdirSync(shimRoot, { recursive: true });
  const redirects = {};
  const write = (source, text) => {
    const shim = path.join(shimRoot, `${source.replaceAll('/', '__').replace(/\.m?[jt]s$/, '')}.mjs`);
    fs.writeFileSync(shim, `${text}\n`);
    redirects[path.join(packageRoot, source)] = shim;
  };
  for (const [source, redirect] of Object.entries(entry.redirects)) {
    if (namesOf(redirect).some((name) => only.includes(name))) {
      write(source, componentShim(path.join(packageRoot, source), redirect, tables, glue));
    }
  }
  for (const [source, name] of Object.entries(entry.environments)) {
    write(source, environmentShim(path.join(packageRoot, source), name, glue));
  }
  const errors = entry.errors.map((source) => (source.endsWith('.ts') ? path.join(packageRoot, source) : source));
  fs.writeFileSync(path.join(shimRoot, 'errors.mjs'), `${errorsShim(errors, glue)}\n`);
  return redirects;
};
