import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { render } from '../../telemetry/tests/oracle/wire.mjs';
import { byFixedText } from './correspondence.mjs';
import { freePort } from './roles.mjs';

const oracle = process.env.ORACLE_ROOT ?? path.resolve(import.meta.dirname, '../../../..');
const REDIRECT_URI = 'http://localhost:36033/api/auth/oidc/callback';

const readBody = async (message) => {
  const chunks = [];
  for await (const chunk of message) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

const pairsOf = (raw) => raw.flatMap((name, index) => (index % 2 ? [] : [`${name}: ${raw[index + 1]}`]));

/** Records what one side sends. `answer(request, body, response)` replies. */
export const startRecorder = async (answer) => {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    const body = await readBody(request);
    const headers = pairsOf(request.rawHeaders);
    requests.push({ line: `${request.method} ${request.url}`, headers, body: body.toString() });
    await answer(request, body, response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return { origin: `http://localhost:${server.address().port}`, requests, take: () => requests.splice(0), close };
};

const forwardTo = (port) => (request, body, response) =>
  new Promise((resolve) => {
    const forwarded = http.request(
      { port, host: '127.0.0.1', method: request.method, path: request.url, headers: request.headers, agent: false },
      async (answer) => {
        const bytes = await readBody(answer);
        response.writeHead(answer.statusCode, answer.rawHeaders).end(bytes, resolve);
      },
    );
    forwarded.on('error', () => response.writeHead(502).end(resolve)).end(body);
  });

const answers = async (origin) => {
  try {
    const { ok } = await fetch(`${origin}/.well-known/openid-configuration`);
    return ok;
  } catch {
    return false;
  }
};

/** The identity provider of the development stack, behind a recorder that is its issuer. */
export const startIdentityProvider = async () => {
  const port = await freePort();
  const recorder = await startRecorder(forwardTo(port));
  const child = spawn(process.execPath, [path.join(oracle, 'packages/mock-oidc-provider/dist/index.js')], {
    env: { PATH: process.env.PATH, ISSUER: recorder.origin, PORT: String(port) },
    stdio: 'ignore',
  });
  while (!(await answers(recorder.origin))) {
    await sleep(20);
  }
  recorder.take();
  const signIn = async (sub) => {
    const verifier = randomBytes(32).toString('base64url');
    const query = new URLSearchParams({
      sub,
      client_id: 'client ID',
      redirect_uri: REDIRECT_URI,
      scope: 'openid profile email',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    const issued = await fetch(`http://127.0.0.1:${port}/api/form?${query}`, { redirect: 'manual' });
    const code = new URL(issued.headers.get('location')).searchParams.get('code');
    const response = await fetch(`http://127.0.0.1:${port}/token`, {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from('client%20ID:client%20secret').toString('base64')}` },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
      }),
    });
    const { access_token: accessToken } = await response.json();
    return accessToken;
  };
  const close = () => {
    child.kill();
    return recorder.close();
  };
  return { ...recorder, signIn, close };
};

export const startMailbox = () => {
  let sent = 0;
  return startRecorder((_request, _body, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ id: `00000000-0000-4000-8000-${String(++sent).padStart(12, '0')}` }));
  });
};

const TYPES = { '/logs': 'LogsRequest', '/metrics': 'MetricsRequest' };

/** Queries that run at the same time decide the order of the metrics and of their points. */
const describeMetrics = (text) =>
  text
    .split(/\n(?=metric)/)
    .map((metric) => {
      const [head, ...points] = metric.split('\n');
      return [head, ...points.map((point) => point.replace(/[ }]+$/, '')).toSorted()].join('\n');
    })
    .toSorted()
    .join('\n');

/** Decodes the exported logs and metrics, without the times. */
export const startTelemetryReceiver = async () => {
  const received = { '/logs': [], '/metrics': [] };
  const server = await startRecorder(async (request, body, response) => {
    received[request.url]?.push(render(body, TYPES[request.url], () => '*'));
    response.writeHead(200, { 'content-type': 'application/x-protobuf' }).end();
  });
  const env = {
    OTEL_METRICS: `${server.origin}/metrics`,
    OTEL_TRACING: `${server.origin}/traces`,
    OTEL_LOGGING: `${server.origin}/logs`,
    OTEL_METRICS_EXPORT_INTERVAL: '200',
  };
  /** The metrics of the second export from now, since the first may have been under way, and the logs until then. */
  const takeNext = async () => {
    received['/metrics'].length = 0;
    while (received['/metrics'].length < 2) {
      await sleep(20);
    }
    const logs = received['/logs'].splice(0).flatMap((text) => text.split('\n'));
    return { metrics: describeMetrics(received['/metrics'][1]), exportedLogs: byFixedText(logs) };
  };
  return { env, takeNext, close: server.close };
};
