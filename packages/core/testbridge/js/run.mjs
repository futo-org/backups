import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { writeShims } from './shims.mjs';

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    package: { type: 'string', default: 'packages/yucca-api' },
    suite: { type: 'string', default: 'unit' },
    only: { type: 'string' },
    except: { type: 'string' },
    sabotage: { type: 'string' },
    features: { type: 'string' },
    'no-build': { type: 'boolean', default: false },
    'no-redirects': { type: 'boolean', default: false },
  },
});

const ROLE_TIMEOUT_MS = 120_000;

const glueRoot = import.meta.dirname;
const workspace = path.resolve(glueRoot, '../../../..');
const oracle = path.resolve(process.env.ORACLE_ROOT ?? workspace);
const target = path.resolve(workspace, process.env.CARGO_TARGET_DIR ?? 'target');
const output = path.join(target, 'testbridge');
const manifest = JSON.parse(fs.readFileSync(path.join(glueRoot, 'manifest.json'), 'utf8'));
const entry = manifest[options.package];
if (!entry) {
  console.error(`${options.package} is not in manifest.json; it has ${Object.keys(manifest).join(', ')}`);
  process.exit(1);
}
const packageRoot = path.join(entry.modules ? workspace : oracle, options.package);
const moduleRoot = path.join(oracle, entry.modules ?? options.package, 'src');
const lane = `${options.package.replaceAll('/', '_')}-${options.suite}-${process.pid}`;

const suite = entry.suites[options.suite];
if (!suite) {
  console.error(`${options.package} has the suites ${Object.keys(entry.suites).join(', ')}, not ${options.suite}`);
  process.exit(1);
}

const build = (cwd, program, ...parameters) => {
  if (options['no-build']) {
    return;
  }
  const built = spawnSync(program, parameters, { cwd, stdio: 'inherit' });
  if (built.status !== 0) {
    process.exit(built.status ?? 1);
  }
};

/** A suite of roles runs whole processes of both versions beside each other, and has no use for the addon. */
const buildRoles = () => {
  build(workspace, 'cargo', 'build', '--quiet', '-p', 'yucca-api', '--bins', '--examples');
  build(oracle, 'pnpm', '--silent', '--filter', 'yucca-api', '--filter', 'mock-oidc-provider', 'build');
};

const buildAddon = () => {
  const features = options.features ? ['--features', options.features] : [];
  build(workspace, 'cargo', 'build', '--quiet', '-p', 'testbridge', ...features);
  const library = { darwin: 'libtestbridge.dylib', win32: 'testbridge.dll' }[process.platform] ?? 'libtestbridge.so';
  const addon = path.join(output, `${lane}.node`);
  fs.copyFileSync(path.join(target, 'debug', library), addon);
  return addon;
};

const ownSpecs = suite.specs && path.join(glueRoot, '..', suite.specs);

const jestConfig = () => {
  const source = path.join(packageRoot, suite.config ?? suite);
  const parsed = JSON.parse(fs.readFileSync(source, 'utf8'));
  const config = parsed.jest ?? parsed;
  const rootDir = path.resolve(path.dirname(source), config.rootDir ?? '.');
  return {
    ...config,
    rootDir,
    roots: [ownSpecs ?? rootDir],
    ...(ownSpecs && { testRegex: String.raw`\.spec\.mjs$` }),
    resolver: path.join(glueRoot, 'resolver.cjs'),
    ...(suite.setup && {
      setupFilesAfterEnv: [...(config.setupFilesAfterEnv ?? []), path.join(glueRoot, suite.setup)],
    }),
    ...(suite.roles && { testTimeout: ROLE_TIMEOUT_MS, forceExit: true }),
    moduleFileExtensions: [...new Set([...(config.moduleFileExtensions ?? []), 'js', 'mjs', 'node'])],
  };
};

const readJournal = (file) =>
  fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];

const report = (journal) => {
  const specs = Map.groupBy(journal, ({ spec }) => path.relative(packageRoot, spec));
  console.log('\nRust used per spec file (missing = in the TypeScript class but not public in Rust):');
  for (const [spec, events] of [...specs].sort(([left], [right]) => left.localeCompare(right))) {
    const subjects = (event) => events.filter((item) => item.event === event).map(({ subject }) => subject);
    console.log(`  ${spec}`);
    console.log(`    redirected: ${subjects('redirected').sort().join(', ')}`);
    console.log(
      `    called:     ${subjects('called').sort().join(', ') || 'nothing, so this spec only tested TypeScript'}`,
    );
    console.log(`    missing:    ${subjects('missing').sort().join(', ') || 'nothing'}`);
    if (suite.setup) {
      console.log(`    answered by Rust: ${subjects('answered').sort().join(', ') || 'nothing'}`);
      console.log(`    answered by Nest: ${subjects('left to Nest').sort().join(', ') || 'nothing'}`);
    }
  }
};

fs.mkdirSync(output, { recursive: true });
if (suite.roles) {
  buildRoles();
}
const addon = suite.roles ? undefined : buildAddon();
const tables = addon && JSON.parse(createRequire(import.meta.url)(addon).tables());
const shimRoot = path.join(output, `${lane}-shims`);
const planFile = path.join(output, `${lane}-plan.json`);
const configFile = path.join(output, `${lane}-jest.json`);
const journalFile = path.join(output, `${lane}.log`);
const excluded = options.except?.split(',') ?? [];
const included = options.only?.split(',') ?? Object.values(entry.redirects).flat();
const only = options['no-redirects'] ? [] : included.filter((name) => !excluded.includes(name));
const redirects = suite.roles
  ? {}
  : writeShims({ entry, packageRoot, shimRoot, glue: path.join(glueRoot, 'glue.mjs'), tables, only });
const rebased = [shimRoot, glueRoot, ownSpecs, entry.modules && packageRoot].filter(Boolean);
fs.writeFileSync(planFile, JSON.stringify({ moduleRoot, rebased, redirects }));
fs.writeFileSync(configFile, JSON.stringify(jestConfig()));

const jest = createRequire(path.join(moduleRoot, 'index.js')).resolve('jest/bin/jest');
const isIntegration = options.suite.startsWith('integration');
const isSerial = isIntegration || suite.roles;
const finished = spawnSync(
  process.execPath,
  [
    '--experimental-vm-modules',
    ...(isIntegration ? ['--require', path.join(glueRoot, 'loopback.cjs')] : []),
    jest,
    '--ci',
    '--config',
    configFile,
    ...(isSerial ? ['--runInBand'] : []),
    ...positionals,
  ],
  {
    cwd: packageRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...(addon && { TESTBRIDGE_ADDON: addon }),
      TESTBRIDGE_ROLES: path.join(target, 'debug', 'yucca-api'),
      TESTBRIDGE_PLAN: planFile,
      TESTBRIDGE_LOG: journalFile,
      TESTBRIDGE_SABOTAGE: options.sabotage ?? '',
      TMPDIR: os.tmpdir(),
    },
  },
);
if (addon) {
  report(readJournal(journalFile));
}
for (const file of [addon, planFile, configFile, journalFile, shimRoot].filter(Boolean)) {
  fs.rmSync(file, { recursive: true, force: true });
}
process.exit(finished.status ?? 1);
