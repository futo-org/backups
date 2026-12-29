import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

export const SIDES = ['typescript', 'rust'];

const oracle = process.env.ORACLE_ROOT ?? path.resolve(import.meta.dirname, '../../../..');
const dist = path.join(oracle, 'packages/yucca-api/dist');
const ENTRIES = {
  api: 'main.js',
  admin: 'admin.js',
  worker: 'worker.js',
  'import-clerk-users': 'bin/import-clerk-users.js',
  'remap-subs': 'bin/remap-subs.js',
  'sync-openapi': 'bin/sync-openapi.js',
};
const PORTS = { api: 'YUCCA_API_PORT', admin: 'YUCCA_ADMIN_API_PORT', worker: 'YUCCA_METRICS_WORKER_PORT' };
const PROBE_INTERVAL_MS = 20;
const START_TIMEOUT_MS = 30_000;
/** Of Jest, and of the shells and agents that run it. The Stripe library greets an agent on stderr. */
const FOREIGN = /^(NODE_|JEST_|TESTBRIDGE_|CLAUDE|npm_|INIT_CWD$)/;
const NOWHERE = 'http://127.0.0.1:1';

/**
 * Both roles that serve HTTP describe themselves in files beside the package, so each process gets its own packages.
 * `files` are the contents of more files, or of others than the original's.
 */
export const createPackage = (files = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'roles-'));
  for (const name of ['yucca-api', 'yucca-api-client', 'admin-web']) {
    fs.mkdirSync(path.join(root, name));
  }
  const directory = path.join(root, 'yucca-api');
  fs.copyFileSync(path.join(oracle, 'packages/yucca-api/topology.dev.json'), path.join(directory, 'topology.dev.json'));
  for (const [file, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(directory, file), content);
  }
  const read = (file) => {
    const location = path.resolve(directory, file);
    return fs.existsSync(location) ? fs.readFileSync(location, 'utf8') : undefined;
  };
  return { directory, read, remove: () => fs.rmSync(root, { recursive: true, force: true }) };
};

/** `undefined` takes a variable away. */
const environment = (overrides) => {
  const inherited = Object.entries(process.env).filter(([name]) => !FOREIGN.test(name));
  const merged = {
    ...Object.fromEntries(inherited),
    NODE_ENV: 'development',
    NO_COLOR: '1',
    OTEL_METRICS: `${NOWHERE}/metrics`,
    OTEL_TRACING: `${NOWHERE}/traces`,
    OTEL_LOGGING: `${NOWHERE}/logs`,
    ...overrides,
  };
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined));
};

const programOf = (side, name, isStaged) => {
  if (side === 'rust') {
    const program = process.env.TESTBRIDGE_ROLES;
    return [isStaged ? path.join(path.dirname(program), 'examples/staged') : program, name];
  }
  const preload = isStaged ? ['--import', path.join(import.meta.dirname, 'stage.mjs')] : [];
  return [process.execPath, ...preload, path.join(dist, ENTRIES[name])];
};

/**
 * `hosts` maps origins to those of a test, and `clock` stops the time at one until `setClock` sets another. Without
 * them, the program is the one that is deployed.
 */
export const spawnRole = (side, name, { args = [], env = {}, directory, hosts, clock }) => {
  const stage = { STAGE_HOSTS: hosts && JSON.stringify(hosts), STAGE_CLOCK: clock && String(clock) };
  const [program, ...own] = programOf(side, name, Boolean(hosts ?? clock));
  const child = spawn(program, [...own, ...args], { cwd: directory, env: environment({ ...env, ...stage }) });
  const output = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr']) {
    child[stream].setEncoding('utf8').on('data', (text) => (output[stream] += text));
  }
  const finished = once(child, 'close').then(([status, signal]) => ({ status, signal }));
  return { child, output, finished };
};

export const runCommand = async (side, name, { input = '', ...options }) => {
  const { child, output, finished } = spawnRole(side, name, options);
  child.stdin.on('error', () => {}).end(input);
  return { ...(await finished), ...output };
};

const isListening = (port) =>
  new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => resolve(true)).once('error', () => resolve(false));
    socket.once('connect', () => socket.destroy());
  });

export const freePort = async () => {
  for (;;) {
    const port = randomInt(20_000, 32_000);
    if (!(await isListening(port))) {
      return port;
    }
  }
};

export const startRole = async (side, role, { env = {}, ...options }) => {
  const port = await freePort();
  const { child, output, finished } = spawnRole(side, role, {
    ...options,
    env: { ...env, [PORTS[role]]: String(port) },
  });
  let ended;
  void finished.then((result) => (ended = result));
  for (const deadline = Date.now() + START_TIMEOUT_MS; !(await isListening(port)); await sleep(PROBE_INTERVAL_MS)) {
    if (ended || Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(
        `The ${role} role in ${side} did not start: ${JSON.stringify(ended)}\n${output.stdout}\n${output.stderr}`,
      );
    }
  }
  const stop = (signal = 'SIGTERM') => {
    child.kill(signal);
    return finished;
  };
  const setClock = (time) => child.stdin.write(`${time}\n`);
  return { side, port, origin: `http://127.0.0.1:${port}`, child, output, stop, setClock };
};

const FAILED_QUERY = /^Query failed: \{\n[^]*?^\}$/gm;
const FAILED_QUERY_IN_RUST = /^Query failed: (\{".*\})$/gm;

/** The layout of a failed query is a known difference: `util.inspect` writes the one, JSON the other. */
const describeFailedQueries = (text) =>
  text
    .replaceAll(FAILED_QUERY, (block) => {
      const [, message] = /^ {2}error: \w+: ([^]*?)(?: \{)?$/m.exec(block);
      const [, code] = /^ {4}code: '(\w+)'/m.exec(block) ?? [];
      const [, statement] = /^ {2}sql: ([^]*?),\n {2}params: /m.exec(block);
      return `Query failed: ${message} ${code}\n${runInNewContext(statement)}`;
    })
    .replaceAll(FAILED_QUERY_IN_RUST, (_line, json) => {
      const { error, sql } = JSON.parse(json);
      return `Query failed: ${error.message} ${error.code}\n${sql}`;
    });

const SOURCE_FRAME = /^(node:|file:\/\/|\/)[^\n]*:\d+\n[^\n]*\n *\^+\n\n/m;

/** What both versions print: no JavaScript stack frames, process ids or times. */
export const comparableOutput = (text) => {
  const frames = /(?:\n +(?:at |\.\.\. \d+ lines matching cause stack trace)[^\n]*)+/g;
  const withoutFrames = text
    .replace(SOURCE_FRAME, '')
    .replaceAll(frames, (block) => (block.endsWith(' {') ? ' {' : ''));
  return describeFailedQueries(withoutFrames)
    .replace(/\n*Node\.js v[\d.]+\n$/, '\n')
    .replaceAll(/\[Nest\] \d+ {2}- \d+\/\d+\/\d+, [\d:]+ [AP]M/g, '[Nest] PID  - TIME')
    .replaceAll(/^\[[\d:.]+\] ([A-Z]+) \(\d+\)/gm, '[TIME] $1 (PID)')
    .replaceAll(/ \+\d+ms$/gm, ' +Nms');
};
