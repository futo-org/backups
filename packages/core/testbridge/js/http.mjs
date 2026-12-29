import { expect } from '@jest/globals';
import { sql } from 'kysely';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { Correspondence, byFixedText } from './correspondence.mjs';
import { dumpTables, makeRepeatable, openDatabase } from './postgres.mjs';
import { SIDES, comparableOutput, createPackage, startRole } from './roles.mjs';
import { startIdentityProvider, startMailbox, startRecorder, startTelemetryReceiver } from './servers.mjs';
import { startStatementRecorder } from './statements.mjs';

const SETTLE_MS = 10;
const MEASURED = /\b(duration_?\w*"?|responseTime): [\d.]+/gi;
const LOG_LINE = /^(?=\[)/m;

const EFFECTS = ['requests', 'statements', 'logs', 'errors', 'rows', 'metrics', 'exportedLogs'];

const both = (work) => Promise.all(SIDES.map((_, side) => work(side)));

const hostOf = ({ origin }) => new URL(origin).host;

const send = (origin, { method = 'GET', path, headers = {}, body }) =>
  new Promise((resolve, reject) => {
    const { hostname, port } = new URL(origin);
    const content = typeof body === 'object' && !Buffer.isBuffer(body) ? JSON.stringify(body) : body;
    const described = content !== undefined && content !== body ? { 'content-type': 'application/json' } : {};
    const request = http.request(
      { hostname, port, method, path, headers: { host: 'parity.test', ...described, ...headers }, agent: false },
      async (response) => {
        const chunks = [];
        for await (const chunk of response) {
          chunks.push(chunk);
        }
        const { statusCode, statusMessage, rawHeaders } = response;
        resolve({ status: `${statusCode} ${statusMessage}`, rawHeaders, body: Buffer.concat(chunks) });
      },
    );
    request.on('error', reject).end(content);
  });

const entityTag = (body) =>
  `W/"${body.length.toString(16)}-${createHash('sha1').update(body).digest('base64').slice(0, 27)}"`;

/**
 * A header that is right for its own body is written as such, because the bodies can hold different random values. The
 * case of a name has no meaning, and hyper writes `Etag`.
 */
const describeHeader = (name, value, body) => {
  if (name === 'etag' && body.length === 0) {
    return value.replace(/-[\w+/]{27}"$/, '-<of the body left out>"');
  }
  const isOwn =
    (name === 'etag' && value === entityTag(body)) || (name === 'content-length' && value === String(body.length));
  return isOwn ? '<of the body>' : value;
};

const describeHeaders = ({ rawHeaders, body }) =>
  rawHeaders.flatMap((text, index) => {
    const name = text.toLowerCase();
    if (index % 2 || name === 'date') {
      return [];
    }
    return [`${name}: ${describeHeader(name, rawHeaders[index + 1], body)}`];
  });

const isText = (body) => Buffer.from(body.toString()).equals(body);

const describeResponse = (response) =>
  [
    response.status,
    ...describeHeaders(response),
    '',
    isText(response.body) ? response.body.toString() : response.body.toString('base64'),
  ].join('\n');

/** The Stripe library names its runtime and how long its last request took. */
const RUNTIME = /("(?:lang_version|platform)":)"[^"]*"|("request_duration_ms":)\d+/g;

export const describeOutgoing = ({ line, headers, body }) => {
  const described = headers.filter((header) => !/^content-length:/i.test(header));
  return [line, ...described.map((header) => header.replaceAll(RUNTIME, '$1$2*')), '', body].join('\n');
};

const describeLogs = (text) =>
  comparableOutput(text)
    .split(LOG_LINE)
    .map((entry) => entry.replaceAll(MEASURED, '$1: *'));

const tablesOf = async (db) => {
  const { rows } = await sql`select tablename as name from pg_tables
    where schemaname = 'public' and tablename not like 'kysely%' order by tablename`.execute(db);
  return rows.map(({ name }) => name);
};

/**
 * The same role in both versions, each with its own database, identity provider and mail service. `compare(request)`
 * sends a request to both and compares the answers, the tables, the requests the role sent, the mails and the logs.
 * `except` names the effects that a difference listed in `docs/rust-core.md` changes: requests,
 * statements, logs, errors or rows.
 * With `hasTelemetry`, the exported metrics and logs are effects too. `files` go into the directory of the package.
 * `quietMs` is how long nothing may happen before the effects are read. `services` maps the origins of other services to what answers for them, as in `startRecorder`, and `clock` stops the
 * time. A request is an object, or a function of the side (0 and 1) when it carries a value that only that side knows.
 */
export const openTwins = async (role, options) => {
  const cleanups = [];
  const close = async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
  };
  try {
    return { ...(await openBoth(role, options, cleanups)), close };
  } catch (error) {
    await close();
    throw error;
  }
};

const openBoth = async (role, options = {}, cleanups) => {
  const { env = {}, seed = async () => {}, services = {}, files, clock, quietMs = 50, hasTelemetry = false } = options;
  const openEach = async (open, close) => {
    const opened = await both(open);
    cleanups.push(() => Promise.all(opened.map((resource) => close(resource))));
    return opened;
  };
  const providers = await openEach(startIdentityProvider, (provider) => provider.close());
  const mailboxes = await openEach(startMailbox, (mailbox) => mailbox.close());
  const recorders = {};
  for (const [origin, answer] of Object.entries(services)) {
    recorders[origin] = await openEach(
      () => startRecorder(answer),
      (recorder) => recorder.close(),
    );
  }
  const outside = [providers, mailboxes, ...Object.values(recorders)];
  const hostsOf = (side) =>
    Object.fromEntries(Object.entries(recorders).map(([origin, recorder]) => [origin, recorder[side].origin]));
  const packages = await openEach(
    () => createPackage(files),
    (directory) => directory.remove(),
  );
  const databases = await openEach(
    () => openDatabase(),
    (database) => database.drop(),
  );
  for (const { db } of databases) {
    await makeRepeatable(db, { hasRandomIds: role === 'worker' });
    await seed(db);
  }
  const tables = await tablesOf(databases[0].db);
  const statements = await openEach(startStatementRecorder, (recorder) => recorder.close());
  const receivers = hasTelemetry ? await openEach(startTelemetryReceiver, (receiver) => receiver.close()) : [];
  const start = (side) =>
    startRole(SIDES[side], role, {
      directory: packages[side].directory,
      hosts: Object.keys(services).length > 0 ? hostsOf(side) : undefined,
      clock,
      env: {
        ...receivers[side]?.env,
        POSTGRES_HOST: '127.0.0.1',
        POSTGRES_PORT: String(statements[side].port),
        POSTGRES_DATABASE: databases[side].name,
        OIDC_ISSUER: providers[side].origin,
        OIDC_DEVICE_ISSUER: providers[side].origin,
        OIDC_ADMIN_ISSUER: providers[side].origin,
        RESEND_API_URL: mailboxes[side].origin,
        ...env,
      },
    });
  const roles = await openEach(start, (running) => running.stop());
  const values = new Correspondence({
    'identity provider': providers.map(hostOf),
    'mail service': mailboxes.map(hostOf),
    ...Object.fromEntries(Object.entries(recorders).map(([origin, pair]) => [origin, pair.map(hostOf)])),
    application: roles.map(({ port }) => `:${port}`),
    database: databases.map(({ name }) => name),
  });
  const position = roles.map(() => ({ stdout: 0, stderr: 0 }));

  const settle = async () => {
    const size = () =>
      roles.map(({ output }) => output.stdout.length + output.stderr.length).join() +
      outside
        .flat()
        .map(({ requests }) => requests.length)
        .join();
    for (let [last, same] = [size(), 0]; same < quietMs / SETTLE_MS; same = size() === last ? same + 1 : 0) {
      last = size();
      await sleep(SETTLE_MS);
    }
  };
  const takeOutput = (side, stream) => {
    const text = roles[side].output[stream].slice(position[side][stream]);
    position[side][stream] += text.length;
    return text;
  };
  const effectsOf = async (side) => {
    const dump = await dumpTables(databases[side].db, tables);
    const outgoing = outside.flatMap((pair) => pair[side].take()).map((request) => describeOutgoing(request));
    const logs = describeLogs(takeOutput(side, 'stdout'));
    const exported = receivers.length > 0 ? await receivers[side].takeNext() : {};
    return {
      ...exported,
      requests: byFixedText(outgoing),
      statements: byFixedText(statements[side].take()),
      logs: role === 'worker' ? byFixedText(logs) : logs,
      errors: comparableOutput(takeOutput(side, 'stderr')),
      rows: Object.entries(dump).map(([table, rows]) =>
        [table, ...byFixedText(rows.map((row) => JSON.stringify(row)))].join('\n'),
      ),
    };
  };
  const expectSame = (left, right) => {
    const [typescript, rust] = values.align(left, right);
    expect(rust.split('\n')).toEqual(typescript.split('\n'));
  };
  const expectSameEffects = async (except = []) => {
    await settle();
    const [typescript, rust] = await both(effectsOf);
    for (const effect of EFFECTS.filter((name) => !except.includes(name))) {
      expectSame([typescript[effect] ?? []].flat().join('\n\n'), [rust[effect] ?? []].flat().join('\n\n'));
    }
    return typescript;
  };

  await settle();
  roles.forEach((_, side) => ['stdout', 'stderr'].forEach((stream) => takeOutput(side, stream)));
  for (const recorder of [...outside.flat(), ...statements]) {
    recorder.take();
  }

  const compare = async (request, { except } = {}) => {
    const requests = SIDES.map((_, side) => (typeof request === 'function' ? request(side) : request));
    const responses = await both((side) => send(roles[side].origin, requests[side]));
    expectSame(...responses.map((response) => describeResponse(response)));
    const effects = await expectSameEffects(except);
    const [{ status, body }] = responses;
    return { ...effects, status: Number.parseInt(status), responses, body: body.toString() };
  };
  return { compare, expectSameEffects, databases, providers, mailboxes, recorders, roles };
};
