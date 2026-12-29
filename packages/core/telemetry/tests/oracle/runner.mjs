import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { commonDirectory, decode, importCommon, nest } from './values.mjs';

const otel = await import(`${commonDirectory}dist/otel/index.js`);
const { default: sdk } = await import(`${commonDirectory}dist/otel/init.js`);
const { LoggerRepository, LoggingExceptionFilter, LoggingInterceptor, WideContextRepository } = otel;
const { MetricService } = await importCommon('nestjs-otel/lib/index.js');
const { concat, concatMap, from, lastValueFrom, throwError, timer } = await importCommon('rxjs/dist/cjs/index.js');
nest.Logger.overrideLogger(false);

const { steps } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const logger = new LoggerRepository();
const metrics = new MetricService();

const applyContext = (context) => {
  const wideContext = new WideContextRepository();
  for (const [method, ...parameters] of context ?? []) {
    wideContext[method](...parameters.map(decode));
  }
  return wideContext;
};

const host = (request, response) => ({
  switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  getArgByIndex: () => response,
});

const steppers = {
  log: ({ level, args }) => logger[level](...args.map(decode)),
  logs: ({ count }) => {
    for (let index = 0; index < count; index++) {
      logger.info({ index }, 'burst');
    }
  },
  sleep: ({ ms }) => sleep(ms),
  flush: () => sdk._meterProvider?.forceFlush(),
  counter: ({ name, description, value, attributes }) =>
    metrics.getCounter(name, { description }).add(decode(value), decode(attributes)),
  gauge: ({ name, description, value, attributes }) =>
    metrics.getGauge(name, { description }).record(decode(value), decode(attributes)),
  histogram: ({ name, description, value, attributes }) =>
    metrics.getHistogram(name, { description }).record(decode(value), decode(attributes)),
  burst: ({ name, from: start, to }) => {
    for (let index = start; index < to; index++) {
      metrics.getGauge(name, {}).record(index, { index });
    }
  },
  request: async ({ request, handler, method, context, statusCode, emissions = 1, delay = 0, error }) => {
    const interceptor = new LoggingInterceptor(logger, applyContext(context), metrics);
    const emitted = from(Array.from({ length: error ? emissions - 1 : emissions }));
    const source = error
      ? concat(
          emitted,
          throwError(() => decode(error)),
        )
      : emitted;
    const execution = {
      ...host(request, { statusCode }),
      getClass: () => ({ name: handler }),
      getHandler: () => ({ name: method }),
    };
    const result = timer(delay).pipe(concatMap(() => source));
    await lastValueFrom(interceptor.intercept(execution, { handle: () => result })).catch(() => {});
  },
  rejection: ({ request, context, error }) => {
    const filter = new LoggingExceptionFilter(logger, applyContext(context), metrics);
    filter.applicationRef = { isHeadersSent: () => false, reply: () => {} };
    filter.catch(decode(error), host(request, {}));
  },
};

for (const step of steps) {
  await steppers[step.op](step);
}
await otel.shutdownOtel();
