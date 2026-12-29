import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { once } from 'node:events';
import net from 'node:net';
import { compareCommand } from '../../js/commands.mjs';
import { openDatabase } from '../../js/postgres.mjs';
import { SIDES, comparableOutput, createPackage, freePort, startRole } from '../../js/roles.mjs';

const ROLES = ['api', 'admin', 'worker'];
const NOWHERE = 'http://127.0.0.1:1';
const PORTS = { YUCCA_API_PORT: '39001', YUCCA_ADMIN_API_PORT: '39002', YUCCA_METRICS_WORKER_PORT: '39003' };
/** The hooks of the worker run at once: the one that fails ends it, and the others have logged their failure or not. */
const RACING = ['logs'];
const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];

describe.each(ROLES)('the %s role does not start', (role) => {
  let database;

  beforeAll(async () => {
    database = await openDatabase();
  });

  afterAll(() => database.drop());

  const fails = async (env, files) => {
    const { status, stderr } = await compareCommand(role, {
      env: { ...PORTS, POSTGRES_DATABASE: database.name, ...env },
      files,
      except: role === 'worker' ? RACING : [],
    });
    expect([status, stderr.join('') === '']).toEqual([1, false]);
  };

  it.each([
    ['without a database host', { POSTGRES_HOST: undefined }],
    ['with several wrong settings', { NODE_ENV: 'staging', POSTGRES_USERNAME: undefined, WEB_BASE_URL: 'nowhere' }],
    ['with a wrong address for the telemetry', { OTEL_METRICS: 'nowhere' }],
    ['with a wrong port', { [Object.keys(PORTS)[ROLES.indexOf(role)]]: '80' }],
    ['with a wrong address for the mail service', { RESEND_API_URL: 'nowhere' }],
    ['if the database refuses', { POSTGRES_PORT: '1' }],
    ['with the wrong password', { POSTGRES_PASSWORD: 'wrong' }],
    ['if the database is missing', { POSTGRES_DATABASE: 'absent' }],
    ['without its topology', { TOPOLOGY_FILE: './absent.json' }],
  ])('%s', (_name, env) => fails(env));

  const shared = { POSTGRES_HOST: undefined };
  const own = { [Object.keys(PORTS)[ROLES.indexOf(role)]]: '80' };
  const mail = { RESEND_API_URL: 'nowhere' };
  it.each([
    ['shared and of the role', { ...shared, ...own }],
    ['shared and of the mail service', { ...shared, ...mail }],
    ['of the role and of the mail service', { ...own, ...mail }],
    ['all of them', { ...shared, ...own, ...mail, OTEL_SAMPLE_RATE: '5' }],
  ])('with wrong settings in several places: %s', (_name, env) => fails(env));

  it.each([
    ['no JSON', '{'],
    ['another shape', '{"schema_version": 1}'],
  ])('if the topology is %s', (_name, topology) => fails({}, { 'topology.dev.json': topology }));

  it('on a port that is taken', async () => {
    const port = await freePort();
    const taken = net.createServer().listen(port);
    await once(taken, 'listening');
    await fails(Object.fromEntries(Object.keys(PORTS).map((name) => [name, String(port)])));
    taken.close();
  });
});

describe.each([
  ['api', 'OIDC_ISSUER'],
  ['admin', 'OIDC_ADMIN_ISSUER'],
])('the %s role', (role, setting) => {
  it('does not start without its identity provider', async () => {
    const env = { ...PORTS, [setting]: NOWHERE };
    const { status } = await compareCommand(role, { env, seed: async () => {} });
    expect(status).toBe(1);
  });
});

/** A request whose body never ends, so that it is open when the signal arrives. */
const openRequest = async (port) => {
  const socket = net.connect(port, '127.0.0.1');
  let answer = '';
  socket.setEncoding('utf8').on('data', (text) => (answer += text));
  socket.on('error', () => {});
  await once(socket, 'connect');
  const head = ['POST /api/session HTTP/1.1', 'host: parity.test', 'content-type: application/json'];
  socket.write([...head, 'content-length: 100', '', '{'].join('\r\n'));
  const finished = new Promise((resolve) => socket.on('close', () => resolve(answer)));
  return { finished };
};

describe.each(ROLES)('the %s role', (role) => {
  it.each(SIGNALS)('ends at once at %s', async (signal) => {
    const database = await openDatabase();
    const results = await Promise.all(
      SIDES.map(async (side) => {
        const files = createPackage();
        const env = { POSTGRES_DATABASE: database.name };
        const running = await startRole(side, role, { directory: files.directory, env });
        const { finished } = await openRequest(running.port);
        const ended = await running.stop(signal);
        files.remove();
        return { ended, answer: await finished, errors: comparableOutput(running.output.stderr) };
      }),
    );
    await database.drop();
    expect(results[1]).toEqual(results[0]);
    expect(results[0]).toMatchObject({ ended: { status: null, signal }, answer: '' });
  });
});
