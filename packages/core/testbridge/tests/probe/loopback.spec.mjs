import { execFile } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';

const loopback = path.resolve(import.meta.dirname, '../../js/loopback.cjs');

// The system seldom picks the port of the other program, so the first pick is replaced with it.
const script = `
  const http = require('node:http');
  const net = require('node:net');
  const { once } = require('node:events');
  const { _createServerHandle } = net;

  const serve = async (answer, ...where) => {
    const server = http.createServer((_, response) => response.end(answer)).listen(...where);
    await once(server, 'listening');
    return server;
  };
  const ask = (port) => new Promise((resolve) =>
    http.get({ host: '127.0.0.1', port }, (response) => response.on('data', (chunk) => resolve(String(chunk)))));

  (async () => {
    const [first, ...others] = process.argv.slice(1);
    const other = await serve('other', 0, first);
    const { port } = other.address();
    for (const address of others) {
      await serve('other', port, address);
    }
    let picks = 0;
    net._createServerHandle = (address, wanted, ...rest) =>
      _createServerHandle(address, wanted === 0 && picks++ === 0 ? port : wanted, ...rest);

    const own = [await serve('own', 0), await serve('own', { port: 0 })].map((server) => server.address().port);
    const answers = await Promise.all(own.map((port) => ask(port)));
    console.log(JSON.stringify({ picks, isAvoided: !own.includes(port), answers, other: await ask(port) }));
    process.exit();
  })();
`;

const contested = `
  const net = require('node:net');
  const { once } = require('node:events');
  const { _createServerHandle } = net;

  const takes = [];
  const take = (port) => {
    const handle = _createServerHandle('::', port, 6);
    takes.push(typeof handle !== 'number' && handle.listen(1) === 0);
  };
  net._createServerHandle = (address, port, ...rest) => {
    const handle = _createServerHandle(address, port, ...rest);
    if (address === '127.0.0.1') {
      const close = handle.close.bind(handle);
      handle.close = () => {
        close();
        take(port);
      };
    }
    return handle;
  };

  (async () => {
    await once(net.createServer().listen(0), 'listening');
    console.log(JSON.stringify(takes));
    process.exit();
  })();
`;

const run = async (source, ...addresses) => {
  const { stdout } = await promisify(execFile)(process.execPath, ['--require', loopback, '-e', source, ...addresses]);
  return JSON.parse(stdout);
};

describe('loopback.cjs', () => {
  it.each([[['127.0.0.1']], [['127.0.0.1', '::1']]])(
    'avoids a port that another program has on %s',
    async (addresses) => {
      await expect(run(script, ...addresses)).resolves.toEqual({
        picks: 3,
        isAvoided: true,
        answers: ['own', 'own'],
        other: 'other',
      });
    },
  );

  it('keeps the port it picked until the server listens', async () => {
    await expect(run(contested)).resolves.toEqual([false]);
  });
});
