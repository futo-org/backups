// node tests/oracle/generate-fetch.mjs [<mutations> <seed> <output>]
// Records what fetch sends to a scripted server and makes of its answers. The committed fixture is `400 1`; longer
// runs are replayed with FETCH_CASES=<file> cargo test.
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { random } from '../../../http/tests/oracle/inputs.mjs';
import { cases, mutations } from './cases.mjs';
import { describe } from './describe.mjs';
import { scripted } from './server.mjs';

const [count = '400', seed = '1', output = join(import.meta.dirname, '../fixtures/fetch.jsonl.gz')] =
  process.argv.slice(2);

const closedPort = async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
};

const signalOf = ({ abort, timeout }) => {
  if (timeout !== undefined) {
    return AbortSignal.timeout(timeout);
  }
  if (abort === undefined) {
    return undefined;
  }
  const controller = new AbortController();
  if (abort === 'before') {
    controller.abort();
  } else {
    setTimeout(() => controller.abort(), abort);
  }
  return controller.signal;
};

const perform = async ({ wait = 0, method, url, headers, body, bytes, manual, ...rest }) => {
  await sleep(wait);
  const signal = signalOf(rest);
  const init = {
    method,
    ...(headers?.length && { headers: Object.fromEntries(headers) }),
    ...(body !== undefined && { body }),
    ...(bytes !== undefined && { body: Buffer.from(bytes, 'latin1') }),
    ...(signal && { signal }),
    ...(manual && { redirect: 'manual' }),
  };
  try {
    const response = await fetch(url, init);
    const content = Buffer.from(await response.arrayBuffer()).toString('latin1');
    const { status, statusText } = response;
    return { status, statusText, url: response.url, headers: [...response.headers], body: content };
  } catch (error) {
    return { error: describe(error) };
  }
};

const play = async ({ name, servers, requests, concurrent = false }) => {
  const closed = await closedPort();
  const running = [];
  const live = structuredClone(servers);
  for (const server of live) {
    running.push(await scripted(server));
  }
  const names = [...running.map(({ port }, index) => [port, `{${index}}`]), [closed, '{closed}']];
  const real = (value) =>
    JSON.parse(names.reduce((text, [port, name]) => text.replaceAll(name, port), JSON.stringify(value)));
  for (const answer of live.flatMap(({ answers = [] }) => answers)) {
    answer.parts = real(answer.parts);
  }
  const outcomes = [];
  if (concurrent) {
    outcomes.push(...(await Promise.all(requests.map((request) => perform(real(request))))));
  } else {
    for (const request of requests) {
      outcomes.push(await perform(real(request)));
    }
  }
  await sleep(50);
  const anonymous = (key, value) => {
    if (Array.isArray(value) && value[0] === 'socket') {
      return ['socket', { ...value[1], localPort: '{local}' }];
    }
    return value;
  };
  let recorded = JSON.stringify({ outcomes, received: running.map(({ requests }) => requests) }, anonymous);
  for (const [port, name] of names) {
    recorded = recorded
      .replaceAll(`:${port}`, (match, at, text) => (text[at - 1] === '"' ? `:"${name}"` : `:${name}`))
      .replaceAll(`["port",${port}]`, `["port","${name}"]`);
  }
  running.forEach(({ close }) => close());
  return { name, servers, requests, concurrent, ...JSON.parse(recorded) };
};

const everything = [...cases, ...mutations(Number(count), random(Number(seed)))];
const recorded = Array.from({ length: everything.length });
let next = 0;
const worker = async () => {
  for (let index = next++; index < everything.length; index = next++) {
    recorded[index] = await Promise.race([
      play(everything[index]),
      sleep(15_000, undefined).then(() => ({ ...everything[index], hangs: true })),
    ]);
  }
};
await Promise.all(Array.from({ length: 16 }, () => worker()));
writeFileSync(output, gzipSync(recorded.map((line) => JSON.stringify(line)).join('\n'), { level: 9 }));
console.log(`${recorded.length} cases, ${recorded.filter(({ hangs }) => hangs).length} hang`);
process.exit(0);
