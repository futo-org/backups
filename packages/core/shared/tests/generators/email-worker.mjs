import { syncBuiltinESMExports } from 'node:module';
import timers from 'node:timers/promises';
import { describeError, fromPackages } from './support.mjs';

const { scenarios, now: start } = JSON.parse(process.argv[2]);
let now = start;
let trace;
let responses;
let abort;
let controller;

Date.now = () => now;
const count = (kind) => trace.filter(([name]) => name === kind).length;
const record = (kind, details) => {
  const earlier = count(kind);
  trace.push([kind, details]);
  return earlier;
};
const abortIf = (kind, index) => {
  if (abort?.[0] === kind && abort[1] === index) {
    controller.abort();
  }
};
const actualDelay = (delay) => {
  const timer = setTimeout(() => {}, delay);
  const { _idleTimeout: elapsed } = timer;
  clearTimeout(timer);
  return Math.trunc(elapsed);
};

const { setTimeout: sleep } = timers;
timers.setTimeout = async (delay, value, options) => {
  if (options?.signal?.aborted) {
    return sleep(delay, value, options);
  }
  const elapsed = actualDelay(delay);
  abortIf('sleep', record('sleep', elapsed));
  if (options?.signal?.aborted) {
    return sleep(delay, value, options);
  }
  now += elapsed;
};
syncBuiltinESMExports();
process.on('warning', () => {});

globalThis.fetch = async (url, { method, headers, body, signal }) => {
  abortIf('fetch', record('fetch', { method, url: `${url}`, headers, body }));
  signal?.throwIfAborted();
  const [status, statusText, responseHeaders, text] = responses.shift();
  const bytes = typeof text === 'string' ? text : Buffer.from(text.hex, 'hex');
  return new Response(bytes, { status, statusText, headers: responseHeaders });
};
const log = (level) => (first, message) => {
  const fields = first instanceof Error ? { type: first.constructor.name, message: first.message, status: first.status } : first;
  abortIf('log', record('log', [level, fields, message]));
};

let repository;
try {
  const { EmailRepository } = await fromPackages('common/dist/email/email.repository.js');
  repository = new EmailRepository({ info: log('info'), warn: log('warn'), error: log('error') });
} catch (error) {
  process.stdout.write(JSON.stringify({ error: describeError(error) }));
  process.exit(0);
}
const describe = (error) =>
  error instanceof DOMException ? { type: error.name, text: `${error}` } : describeError(error);
const manyMessages = (length) =>
  Array.from({ length }, (_, index) => ({ to: `${index}`, subject: 's', htmlBody: 'h', textBody: 't' }));
const results = [];
for (const scenario of scenarios) {
  ({ responses, abort } = structuredClone(scenario));
  trace = [];
  controller = new AbortController();
  if (abort?.[0] === 'before') {
    controller.abort();
  }
  now += scenario.pause;
  const signal = scenario.abort && controller.signal;
  let result;
  try {
    const { batch, idempotencyKey } = scenario;
    result = {
      ok: batch
        ? await repository.sendBatch(typeof batch === 'number' ? manyMessages(batch) : batch, { idempotencyKey })
        : ((await repository.send(scenario.message, { idempotencyKey, signal })) ?? null),
    };
  } catch (error) {
    result = { error: { ...describe(error), cause: error.cause === undefined ? null : describe(error.cause) } };
  }
  results.push([scenario, result, trace, now]);
}
process.stdout.write(JSON.stringify({ enabled: repository.isEnabled(), results }));
