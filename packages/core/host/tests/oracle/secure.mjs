// node tests/oracle/secure.mjs <directory of certificates>
// What fetch makes of servers that speak TLS, as JSON on a line, and the ports of the same servers for the test, which
// run until stdin closes. The test sets NODE_EXTRA_CA_CERTS.
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import http2 from 'node:http2';
import https from 'node:https';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe } from './describe.mjs';

const directory = process.argv[2];
const file = (name) => readFileSync(join(directory, name));
const identity = (name) => ({ key: file(`${name}.key`), cert: file(`${name}.pem`) });

const sessions = () => {
  const known = new Map();
  return (session) => known.get(session) ?? known.set(session, known.size).get(session);
};

const collect = async (stream) => Buffer.concat(await Array.fromAsync(stream));

const answerHttp2 = () => {
  const number = sessions();
  let refusals = 0;
  let goaways = 0;
  const answers = {
    '/repeated': (stream) =>
      stream.respond(
        { ':status': 200, 'x-many': ['a', 'b'], 'set-cookie': ['a=1', 'b=2'], 'x-latin': 'caf\u00E9' },
        { endStream: true },
      ),
    '/gzip': (stream) => (
      stream.respond({ ':status': 200, 'content-encoding': 'gzip' }),
      stream.end(gzipSync('decoded'))
    ),
    '/none': (stream) => stream.respond({ ':status': 204 }, { endStream: true }),
    '/missing': (stream) => (stream.respond({ ':status': 404 }), stream.end('missing')),
    '/redirect': (stream) => stream.respond({ ':status': 302, location: '/none' }, { endStream: true }),
    '/reset': (stream) => stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR),
    '/reset-body': (stream) => (
      stream.respond({ ':status': 200 }),
      stream.write('some'),
      setTimeout(() => stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR), 50)
    ),
    '/refused-once': (stream) =>
      refusals++ === 0
        ? stream.close(http2.constants.NGHTTP2_REFUSED_STREAM)
        : (stream.respond({ ':status': 200 }), stream.end('accepted')),
    '/refused': (stream) => stream.close(http2.constants.NGHTTP2_REFUSED_STREAM),
    '/goaway-once': (stream) =>
      goaways++ === 0
        ? stream.session.goaway(0, stream.id - 2)
        : (stream.respond({ ':status': 200 }), stream.end('accepted')),
    '/short': (stream) => (stream.respond({ ':status': 200, 'content-length': 10 }), stream.end('four')),
    '/closed': (stream) => stream.session.socket.destroy(),
    '/closed-body': (stream) => (
      stream.respond({ ':status': 200 }),
      stream.write('some'),
      setTimeout(() => stream.session?.socket.destroy(), 50)
    ),
    '/big': (stream) => (stream.respond({ ':status': 200 }), stream.end('x'.repeat(3_000_000))),
    '/slow': (stream) =>
      setTimeout(() => stream.destroyed || (stream.respond({ ':status': 200 }), stream.end('slow')), 300),
  };
  return async (stream, headers, flags, raw) => {
    stream.on('error', () => {});
    const answer = answers[headers[':path']];
    if (answer) {
      return answer(stream);
    }
    const body = await collect(stream);
    stream.respond({ ':status': 200, 'content-type': 'application/json' });
    // The order of the names that start with a colon has no meaning, and every library has its own.
    const pseudo = raw
      .slice(0, 8)
      .join('\n')
      .match(/^:.+\n.+$/gm)
      .sort();
    stream.end(JSON.stringify({ session: number(stream.session), pseudo, headers: raw.slice(8), length: body.length }));
  };
};

const listen = async (server) => {
  server
    .on('error', () => {})
    .on('sessionError', () => {})
    .on('tlsClientError', () => {})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};

const plain = (name) =>
  https.createServer(identity(name), (request, response) =>
    response.end(JSON.stringify({ version: request.httpVersion, headers: request.rawHeaders })),
  );

const serve = async () => {
  const both = http2.createSecureServer({ ...identity('good'), allowHTTP1: true });
  const servers = {
    http2: both.on('stream', answerHttp2()),
    http1: plain('good'),
    hangup: createServer((socket) => socket.once('data', () => socket.destroy())),
    ...Object.fromEntries(
      ['expired', 'future', 'self', 'name', 'address', 'leaf', 'partial', 'chain'].map((name) => [name, plain(name)]),
    ),
  };
  const ports = {};
  for (const [name, server] of Object.entries(servers)) {
    ports[name] = await listen(server);
  }
  return ports;
};

const get = (server, path = '/', more = {}) => ({
  name: `${server} ${path}`,
  url: `https://localhost:{${server}}${path}`,
  ...more,
});
const paths = [
  '/',
  '/repeated',
  '/gzip',
  '/none',
  '/missing',
  '/redirect',
  '/reset',
  '/reset-body',
  '/refused-once',
  '/refused',
  '/goaway-once',
  '/',
  '/short',
  '/closed',
  '/',
  '/closed-body',
  '/big',
  '/',
];
const cases = [
  ...paths.map((path) => get('http2', path)),
  get('http2', '/', { method: 'HEAD' }),
  get('http2', '/', { method: 'POST' }),
  get('http2', '/', {
    method: 'POST',
    body: 'text',
    headers: [
      ['X-Custom', 'Value'],
      ['Accept', 'a/b'],
    ],
  }),
  get('http2', '/', { method: 'DELETE', body: 'text' }),
  get('http2', '/query?a=b', {
    method: 'PUT',
    body: 'y'.repeat(1_000_000),
    headers: [
      ['Connection', 'close'],
      ['Host', 'other'],
    ],
  }),
  get('http2', '/slow', { abort: 100 }),
  get('http2', '/slow'),
  get('http2', '/', { wait: 5000 }),
  get('http1'),
  get('http1', '/', { method: 'POST', body: 'text' }),
  ...['hangup', 'expired', 'future', 'self', 'name', 'leaf', 'partial', 'chain'].map((server) => get(server)),
  { name: 'address by number', url: 'https://127.0.0.1:{address}/' },
  { name: 'name by number', url: 'https://127.0.0.1:{name}/' },
];

const signalOf = ({ abort }) => {
  if (abort === undefined) {
    return undefined;
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), abort);
  return controller.signal;
};

const perform = async (ports, { url, method, headers, body, wait = 0, ...rest }) => {
  await new Promise((resolve) => setTimeout(resolve, wait));
  const target = url.replace(/\{(\w+)\}/, (_, name) => ports[name]);
  try {
    const response = await fetch(target, {
      method,
      body,
      headers: Object.fromEntries(headers ?? []),
      signal: signalOf(rest),
    });
    const content = Buffer.from(await response.arrayBuffer()).toString('latin1');
    const { status, statusText } = response;
    return { status, statusText, url: response.url, headers: [...response.headers], body: content };
  } catch (error) {
    return { error: describe(error) };
  }
};

// The error about the names of a certificate has the whole certificate, of which the core tells only the names.
const withoutCertificate = (key, value) => (key === 'fields' ? value.filter(([name]) => name !== 'cert') : value);

const own = await serve();
const outcomes = [];
for (const request of cases) {
  outcomes.push(
    await Promise.race([perform(own, request), new Promise((resolve) => setTimeout(resolve, 10_000, 'hangs').unref())]),
  );
}
console.log(JSON.stringify({ cases, outcomes, own, ports: await serve() }, withoutCertificate));
process.stdin.resume().on('end', () => process.exit(0));
