import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { appScenario, environments, nestScenarios, scenarios, timeZones } from './scenarios.mjs';
import { render } from './wire.mjs';

const local = (name) => fileURLToPath(new URL(name, import.meta.url));
const workspace = mkdtempSync(join(tmpdir(), 'telemetry-oracle-'));
const HEADERS = ['authorization', 'content-encoding', 'content-type', 'user-agent', 'x-empty', 'x-logs', 'x-shared'];
let files = 0;

const signalOf = (path) => (path.includes('metrics') ? 'metrics' : path.includes('logs') ? 'logs' : 'traces');

const capture = async (responses = {}) => {
  const requests = [];
  const pending = structuredClone(responses);
  const server = createServer(async (request, response) => {
    const chunks = await request.toArray();
    const signal = signalOf(request.url);
    const plan = pending[signal]?.shift() ?? {};
    requests.push({ signal, request, body: Buffer.concat(chunks) });
    if (plan.reset) {
      request.socket.destroy();
    } else if (!plan.hang) {
      response.writeHead(plan.status ?? 200, plan.headers).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { requests, origin: `http://127.0.0.1:${server.address().port}`, close };
};

const run = async (script, input, env) => {
  const file = join(workspace, `${files++}.json`);
  writeFileSync(file, JSON.stringify(input ?? {}));
  const child = spawn(process.execPath, [local(script), file], {
    env: { PATH: process.env.PATH, TZ: 'UTC', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const read = async (stream) => Buffer.concat(await stream.toArray()).toString('utf8');
  const [stdout, stderr] = await Promise.all([read(child.stdout), read(child.stderr), once(child, 'close')]);
  if (child.exitCode !== 0) {
    throw new Error(`${script} failed: ${stderr}`);
  }
  return { stdout, stderr, pid: child.pid, file };
};

const normalise = (text, pid) =>
  text
    .replaceAll(
      /\n *(?:\u001b\[90m)? +(?:at [^\n]*?|\.\.\. \d+ lines matching cause stack trace \.\.\.)(?:\u001b\[39m)?( \{|,)?(?=\n|$)/g,
      '$1',
    )
    .replaceAll(/\\n +at [^"\\]*/g, '')
    .replaceAll(`"pid":${pid},"hostname":${JSON.stringify(hostname())}`, '"pid":P,"hostname":"H"')
    .replaceAll(`(${pid})`, '(P)')
    .replaceAll(`/${pid})`, '/P)')
    .replaceAll(`[Nest] ${pid} `, '[Nest] P ')
    .replaceAll(/"time":\d{13}/g, '"time":T')
    .replaceAll(/^\[\d\d:\d\d:\d\d\.\d{3}\]/gm, '[T]')
    .replaceAll(/\d\d\/\d\d\/\d{4}, \d{1,2}:\d\d:\d\d [AP]M/g, 'NOW')
    .replaceAll(/(timestamp"?(?:\u001b\[39m)?: ?)"[^"]*"/g, '$1"T"')
    .replaceAll(/(duration_ms"?(?:\u001b\[39m)?: ?)\d+/g, '$1D')
    .replaceAll(/[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}/g, 'UUID');

const SHUTDOWN = 'SDK shut down successfully\n';
const shutdownLast = (text) => (text.includes(SHUTDOWN) ? text.replace(SHUTDOWN, '') + SHUTDOWN : text);
const lines = (text) => text.split('\n');

const renderRequests = (requests, signal, { timing, summary }) => {
  const type = signal === 'logs' ? 'LogsRequest' : 'MetricsRequest';
  const selected = requests.filter((request) => request.signal === signal);
  const times = new Set();
  const plain = ({ request, body }) => (request.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body);
  if (timing) {
    selected.forEach((request) => render(plain(request), type, (time) => times.add(time)));
  }
  const ranks = [...times].sort((left, right) => Number(left - right));
  const renderTime = (time) => (timing ? `#${ranks.indexOf(time)}` : time % 1_000_000n === 0n ? 'T' : 'T+');
  const texts = selected.map((entry) => {
    const { method, url, headers } = entry.request;
    const shown = HEADERS.filter((name) => headers[name] !== undefined).map((name) => `${name}=${headers[name]}`);
    const body = lines(render(plain(entry), type, renderTime));
    const kept = summary ? [`${body.length} lines`, ...body.slice(0, 5), ...body.slice(-25)] : body;
    return [`${method} ${url} ${shown.join(' ')}`, ...kept];
  });
  const key = (text) => text.join('\n');
  return signal === 'logs' ? texts.sort((left, right) => (key(left) < key(right) ? -1 : 1)) : texts;
};

const runScenario = async (scenario, script = 'runner.mjs', settings = {}) => {
  const server = await capture(scenario.responses);
  const urls = {
    OTEL_METRICS: '{origin}/v1/metrics',
    OTEL_LOGGING: '{origin}/v1/logs',
    OTEL_TRACING: '{origin}/v1/traces',
    ...scenario.env,
  };
  const env = Object.fromEntries(
    Object.entries(urls).map(([key, value]) => [key, value.replace('{origin}', server.origin)]),
  );
  const { stdout, stderr, pid, file } = await run(script, scenario, { ...settings, ...env });
  server.close();
  const shown = lines(shutdownLast(normalise(stdout, pid)));
  return {
    ...scenario,
    env: urls,
    expected: {
      stdout: scenario.summary ? shown.slice(-25) : shown,
      stderr: lines(normalise(stderr, pid)),
      logs: renderRequests(server.requests, 'logs', scenario),
      metrics: renderRequests(server.requests, 'metrics', scenario),
    },
    file,
  };
};

const runApp = async (scenario) => {
  const settings = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('POSTGRES_')));
  const { file, ...result } = await runScenario(scenario, 'app.mjs', settings);
  result.expected.responses = JSON.parse(readFileSync(`${file}.responses`, 'utf8'));
  return result;
};

const inBatches = async (items, work) => {
  const results = [];
  for (let index = 0; index < items.length; index += 8) {
    results.push(...(await Promise.all(items.slice(index, index + 8).map(work))));
  }
  return results;
};

const runEnvironment = async (env) => ({
  env,
  expected: JSON.parse((await run('environment.mjs', undefined, env)).stdout.trim().split('\n').at(-1)),
});

const runNest = async (scenario) => {
  const { stdout, stderr, pid } = await run('nest.mjs', scenario, scenario.env);
  return { ...scenario, expected: { stdout: lines(normalise(stdout, pid)), stderr: lines(normalise(stderr, pid)) } };
};

const runTimeZone = async (TZ) => ({
  env: { TZ },
  minutes: Number((await run('timeZone.mjs', undefined, { TZ })).stdout),
});

const write = (name, value) => writeFileSync(local(`../fixtures/${name}.jsonl`), `${JSON.stringify(value)}\n`);

const only = process.argv.slice(2);
const wanted = (name) => only.length === 0 || only.includes(name);
for (const result of await inBatches(
  scenarios.filter(({ name }) => wanted(name)),
  (scenario) => runScenario(scenario),
)) {
  const { file, ...recorded } = result;
  write(result.name, recorded);
}
if (wanted('app')) {
  write('app', await runApp(appScenario));
}
if (wanted('environments')) {
  write('environments', await inBatches(environments, runEnvironment));
}
if (wanted('nest')) {
  write('nest', await inBatches(nestScenarios, runNest));
}
if (wanted('time-zones')) {
  write('time-zones', await inBatches(timeZones, runTimeZone));
}
rmSync(workspace, { recursive: true });
