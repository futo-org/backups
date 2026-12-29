/**
 * What `examples/staged.rs` is for the Rust version: loaded before a role in TypeScript, it sends the requests for the
 * hosts in `STAGE_HOSTS` to a test, and with `STAGE_CLOCK` the time stands still until stdin gives the next one.
 */
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import readline from 'node:readline';

const { STAGE_CLOCK, STAGE_HOSTS = '{}' } = process.env;

const stopClock = () => {
  let now = Number(STAGE_CLOCK);
  const timers = new Map();
  let started = 0;
  const NativeDate = Date;
  const StagedDate = new Proxy(NativeDate, {
    construct: (target, parameters, newTarget) =>
      Reflect.construct(target, parameters.length > 0 ? parameters : [now], newTarget),
    get: (target, name) => (name === 'now' ? () => now : Reflect.get(target, name)),
  });
  NativeDate.prototype.constructor = StagedDate;
  globalThis.Date = StagedDate;

  const { setTimeout: nativeSetTimeout } = globalThis;
  const isCronJob = () => new Error('stack').stack.includes('/cron/dist/job.js');
  globalThis.setTimeout = Object.assign((run, delay, ...parameters) => {
    if (!isCronJob()) {
      return nativeSetTimeout(run, delay, ...parameters);
    }
    timers.set(++started, { due: now + delay, run });
  }, nativeSetTimeout);

  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    now = Number(line);
    const due = [...timers].filter(([, timer]) => timer.due <= now).toSorted((a, b) => a[1].due - b[1].due);
    due.forEach(([id]) => timers.delete(id));
    due.forEach(([, { run }]) => run());
  });
};

const hosts = JSON.parse(STAGE_HOSTS);

const redirectRequests = () => {
  const redirect = (url) => {
    const origin = Object.keys(hosts).find((known) => url.startsWith(known));
    return origin ? hosts[origin] + url.slice(origin.length) : url;
  };
  const { fetch } = globalThis;
  globalThis.fetch = (input, init) =>
    input instanceof Request
      ? fetch(new Request(redirect(input.url), input), init)
      : fetch(redirect(String(input)), init);

  const { request } = https;
  const agent = new http.Agent({ keepAlive: true });
  https.request = (options, ...rest) => {
    const stage = hosts[`https://${options.host}`];
    if (!stage) {
      return request(options, ...rest);
    }
    const { hostname, port } = new URL(stage);
    return http.request({ ...options, protocol: 'http:', host: hostname, port, agent }, ...rest);
  };
  syncBuiltinESMExports();
};

if (STAGE_CLOCK) {
  stopClock();
}
if (Object.keys(hosts).length > 0) {
  redirectRequests();
}
