import { createServer } from 'node:http';

const readRequest = async (request) => {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  const headers = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    headers.push([request.rawHeaders[index], request.rawHeaders[index + 1]]);
  }
  return { method: request.method, url: request.url, headers, body: Buffer.concat(chunks).toString() };
};

export const headerOf = ({ headers }, name) => headers.find(([key]) => key.toLowerCase() === name)?.[1];

/**
 * Records each request as it arrives and sends what `respond(request, index)` gives:
 * `{ status, statusText, headers, body, ending }`, 'drop' to close the connection, or 'silence'
 * to never answer. The `ending` 'broken' closes the
 * connection halfway the body, and 'stalled' leaves it open there.
 */
export const startCapture = async () => {
  const capture = { requests: [], respond: () => ({}) };
  const server = createServer(async (incoming, outgoing) => {
    outgoing.sendDate = false;
    const request = await readRequest(incoming);
    capture.requests.push(request);
    const answer = capture.respond(request, capture.requests.length - 1);
    if (answer === 'drop') {
      incoming.socket.destroy();
      return;
    }
    if (answer === 'silence') {
      return;
    }
    const { status = 200, statusText, headers = {}, body = {}, ending } = answer;
    outgoing.writeHead(status, statusText, { 'content-type': 'application/json', ...headers });
    const bytes = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    if (!ending) {
      outgoing.end(bytes);
      return;
    }
    outgoing.write(bytes.slice(0, Math.ceil(bytes.length / 2)) || ' ', () => {
      if (ending === 'broken') {
        setTimeout(() => incoming.socket.destroy(), 20);
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '::1', resolve));
  capture.origin = `http://localhost:${server.address().port}`;
  capture.close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return capture;
};

/** Sends the requests of `fetch` to other hosts to the capture server, and keeps the host they were meant for. */
export const captureFetch = (capture) => {
  const { fetch } = globalThis;
  const intended = [];
  globalThis.fetch = (input, init) => {
    const url = new URL(String(input));
    intended.push(url.href);
    return fetch(new URL(url.pathname + url.search, capture.origin), init);
  };
  return { intended, restore: () => (globalThis.fetch = fetch) };
};
