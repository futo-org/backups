import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const commonDirectory = fileURLToPath(new URL('../../../../common/', import.meta.url));
export const requireCommon = createRequire(`${commonDirectory}package.json`);
export const importCommon = (name) => import(pathToFileURL(`${commonDirectory}node_modules/${name}`).href);

export const nest = await importCommon('@nestjs/common/index.js');

const customClass = (name) => ({ [name]: class extends Error {} })[name];

const postgres = await import(`${commonDirectory}../yucca-api/node_modules/postgres/src/errors.js`);
const { z } = await importCommon('zod/index.js');

const thrownBy = (promise) => promise.catch((error) => error);
const abortedSleep = await thrownBy(sleep(1, undefined, { signal: AbortSignal.abort() }));
const failedFetch = await thrownBy(fetch('http://127.0.0.1:1'));
const refusedAddresses = await thrownBy(fetch('http://localhost:2'));
const silent = createServer(() => {});
await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
const timedOutFetch = await thrownBy(
  fetch(`http://127.0.0.1:${silent.address().port}`, { signal: AbortSignal.timeout(5) }),
);
silent.closeAllConnections();
silent.close();

const DRIVER_ERRORS = {
  AbortedSleep: () => abortedSleep,
  FailedFetch: () => failedFetch,
  RefusedAddresses: () => refusedAddresses,
  RefusedConnection: () => refusedAddresses.cause,
  AggregateError: ({ message, errors }) => new AggregateError(errors.map(decode), message),
  PostgresError: ({ message, fields }) => postgres.Errors.postgres({ ...decode(fields ?? {}), message }),
  ZodError: () => z.object({ size: z.number(), name: z.string() }).safeParse({ size: 'x' }).error,
  AbortError: () => AbortSignal.abort().reason,
  TimeoutError: () => timedOutFetch,
  HttpException: ({ message, status, fields }) => new nest.HttpException(fields ? decode(fields) : message, status),
};

const buildError = (description) => DRIVER_ERRORS[description.class]?.(description) ?? buildPlainError(description);

const buildPlainError = ({ class: name, message, http, code, fields, cause }) => {
  const options = cause ? { cause: decode(cause) } : undefined;
  let error;
  if (http) {
    error = message === undefined ? new nest[name]() : new nest[name](message, options);
  } else {
    error = new (globalThis[name] ?? customClass(name))(message ?? '', options);
  }
  if (code !== undefined) {
    error.code = code;
  }
  return Object.assign(error, decode(fields ?? {}));
};

const TAGS = {
  undefined: () => undefined,
  number: ({ value }) => Number(value),
  date: ({ value }) => new Date(value),
  error: buildError,
};

export const decode = (value) => {
  if (Array.isArray(value)) {
    return value.map(decode);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value.$) {
    return TAGS[value.$](value);
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, decode(entry)]));
};

export const undefinedValue = { $: 'undefined' };
export const number = (value) => ({ $: 'number', value: String(value) });
export const date = (value) => ({ $: 'date', value });
export const error = (name, message, rest = {}) => ({ $: 'error', class: name, message, ...rest });

export const createRandom = (seed) => {
  let state = seed;
  const next = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
  const pick = (values) => values[Math.floor(next() * values.length)];
  const TEXTS = [
    '',
    'plain',
    'two\nlines',
    'crlf\r\nend',
    'quote " and \' and `',
    'back\\slash \\\\ twice',
    'tab\t\u0001\u007f\u0085',
    'emoji 🎉 é ü',
    '\u2028\u2029',
    '${x} \'"`',
    '%s %d %j',
    'x'.repeat(200),
    '\u001b[39mansi\u001b[39m',
  ];
  const NUMBERS = [
    0,
    1,
    -1,
    42,
    0.1,
    -2.5,
    1e21,
    1e-7,
    123_456_789_012,
    2 ** 53,
    -(2 ** 60),
    9_223_372_036_854_775_808,
    1.5e300,
    5e-324,
  ];
  const KEYS = ['a', 'b', '1', '0', '10', 'with space', 'dotted.key', 'cam-el', '_x', 'message', 'stack', 'é'];
  const scalar = () =>
    pick([
      () => pick(TEXTS),
      () => pick(TEXTS),
      () => pick(NUMBERS),
      () => next() < 0.5,
      () => null,
      () => undefinedValue,
      () => number(pick(['NaN', 'Infinity', '-0'])),
      () => date(Math.floor(next() * 2e12)),
    ])();
  const value = (depth) => {
    if (depth === 0 || next() < 0.5) {
      return scalar();
    }
    return next() < 0.4 ? Array.from({ length: Math.floor(next() * 4) }, () => value(depth - 1)) : object(depth - 1);
  };
  const object = (depth) =>
    Object.fromEntries(Array.from({ length: Math.floor(next() * 5) }, () => [pick(KEYS), value(depth)]));
  return { next, pick, scalar, value, object, text: () => pick(TEXTS), number: () => pick(NUMBERS) };
};
