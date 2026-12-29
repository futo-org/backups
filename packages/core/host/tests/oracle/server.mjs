import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const complete = (received) => {
  const end = received.indexOf('\r\n\r\n');
  const length = end === -1 ? 0 : Number(/^content-length: (\d+)/im.exec(received.slice(0, end))?.[1] ?? 0);
  return end !== -1 && received.length >= end + 4 + length ? end + 4 + length : 0;
};

// Answers the requests in the order they arrive with `answers`, whatever connection they come on. An answer is
// { parts, pause, then }: what to write, the milliseconds before each following part, and 'end' or 'reset' to finish.
// With `greeting` 'end' or 'reset' the connection is closed as soon as it opens.
export const scripted = async ({ answers = [], greeting }) => {
  const requests = [];
  const waiting = [...answers];
  let connections = 0;
  const respond = async (socket) => {
    const { parts, pause = 20, then } = waiting.shift() ?? { parts: [] };
    for (const [index, part] of parts.entries()) {
      await sleep(index === 0 ? 0 : pause);
      socket.write(Buffer.from(part, 'latin1'));
    }
    if (then === 'end') {
      socket.end();
    } else if (then === 'reset') {
      await sleep(pause);
      socket.resetAndDestroy();
    }
  };
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const connection = connections++;
    let received = '';
    socket.setNoDelay(true).on('error', () => {});
    if (greeting) {
      return greeting === 'end' ? socket.end() : socket.resetAndDestroy();
    }
    socket
      .on('end', () => socket.end())
      .on('data', (chunk) => {
        received += chunk.toString('latin1');
        for (let length = complete(received); length > 0; length = complete(received)) {
          requests.push({ connection, request: received.slice(0, length) });
          received = received.slice(length);
          void respond(socket);
        }
      });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { port: server.address().port, requests, close: () => server.close() };
};
