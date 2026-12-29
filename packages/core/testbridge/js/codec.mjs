import * as common from '@nestjs/common';
import * as kysely from 'kysely';
import { IncomingMessage } from 'node:http';

const refs = [undefined];
const ids = new WeakMap();
const signals = new WeakSet();
const errorSources = [() => common, () => ({ NoResultError: kysely.NoResultError })];

const open = new Set();

let onAbort = () => {};

export const setAbortHandler = (handler) => {
  onAbort = handler;
};

export const registerErrors = (source) => errorSources.push(source);

export const refOf = (value) => {
  const isReferenceable = (typeof value === 'object' && value !== null) || typeof value === 'function';
  if (!isReferenceable) {
    return refs.push(value) - 1;
  }
  let id = ids.get(value);
  if (id === undefined) {
    id = refs.push(value) - 1;
    ids.set(value, id);
  }
  return id;
};

export const deref = (id) => refs[id];

// What a spec passes where a string or URL goes, a symbol or a promise, crosses as a text that stands for it.
const STAND_IN = '\u{E000}ref:';

const tagOf = (value) => Object.prototype.toString.call(value);

const isPlain = (value) => {
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
};

const encodeNumber = (value) =>
  Number.isFinite(value) && !Object.is(value, -0) ? value : { $num: Object.is(value, -0) ? '-0' : String(value) };

const escapeKey = (key) => (key.startsWith('$') ? `$${key}` : key);

const unescapeKey = (key) => (key.startsWith('$$') ? key.slice(1) : key);

const encodeEntries = (value, encode) =>
  Object.fromEntries(Object.keys(value).map((key) => [escapeKey(key), encode(value[key])]));

const className = (error) => {
  if (tagOf(error) === '[object DOMException]') {
    return error.name;
  }
  return error.constructor?.name || error.name || 'Error';
};

const parentsOf = (error) => {
  const names = [];
  let parent = Object.getPrototypeOf(Object.getPrototypeOf(error));
  while (parent && Object.getPrototypeOf(parent)) {
    names.push(String(parent.constructor?.name));
    parent = Object.getPrototypeOf(parent);
  }
  return names;
};

const ERROR_FIELDS = new Set(['message', 'name', 'stack', 'cause']);
const HTTP_FIELDS = new Set(['status', 'response', 'options']);

const encodeError = (error) => {
  const details = { kind: className(error), name: String(error.name), message: String(error.message) };
  const parents = parentsOf(error);
  if (parents.length > 0) {
    details.parents = parents;
  }
  if (open.has(error)) {
    return details;
  }
  open.add(error);
  try {
    const own = { ...error };
    if (typeof error.code === 'string') {
      details.code = error.code;
      delete own.code;
    }
    const isHttp = error instanceof common.HttpException;
    if (isHttp) {
      details.http = { status: error.getStatus(), body: encodeDeep(error.getResponse()) };
    } else if (typeof error.status === 'number') {
      details.status = error.status;
    }
    if (Array.isArray(error.errors)) {
      own.errors = error.errors;
    }
    const names = Object.keys(own).filter((key) => !ERROR_FIELDS.has(key) && !(isHttp && HTTP_FIELDS.has(key)));
    if (names.length > 0) {
      details.own = Object.fromEntries(names.map((key) => [escapeKey(key), encodeDeep(own[key])]));
    }
    if (error.cause !== undefined) {
      details.cause = encodeRejection(error.cause);
    }
    return details;
  } finally {
    open.delete(error);
  }
};

const isError = (value) => value instanceof Error || Error.isError(value);

export const encodeRejection = (value) => {
  if (isError(value)) {
    return { $o: refOf(value), $err: encodeError(value) };
  }
  const details = { kind: 'NonError' };
  if (typeof value === 'object' && value !== null) {
    details.message = typeof value.message === 'string' ? value.message : '';
    if (typeof value.code === 'string') {
      details.code = value.code;
    }
  }
  return { $o: refOf(value), $err: details };
};

const encodeSignal = (signal) => {
  const id = refOf(signal);
  if (!signals.has(signal)) {
    signals.add(signal);
    signal.addEventListener('abort', () => onAbort(id, encodeRejection(signal.reason)), { once: true });
  }
  return { $o: id, $signal: signal.aborted ? encodeRejection(signal.reason) : { $undef: 1 } };
};

export const isObservable = (value) => typeof value.subscribe === 'function' && typeof value.pipe === 'function';

const observableItems = (observable) => ({
  [Symbol.asyncIterator]: () => {
    const items = [];
    let wake = () => {};
    const push = (item) => {
      items.push(item);
      wake();
    };
    const subscription = observable.subscribe({
      next: (value) => push({ value }),
      error: (error) => push({ error }),
      complete: () => push({ done: true }),
    });
    return {
      async next() {
        while (items.length === 0) {
          await new Promise((resolve) => (wake = resolve));
        }
        const { value, error, done = false } = items.shift();
        if (error !== undefined) {
          throw error;
        }
        return { value, done };
      },
      return() {
        subscription.unsubscribe();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  },
});

const encodeHostObject = (value) => {
  if (value instanceof Date || tagOf(value) === '[object Date]') {
    const at = value.getTime();
    return { $date: Number.isNaN(at) ? null : at };
  }
  if (ArrayBuffer.isView(value) || tagOf(value) === '[object ArrayBuffer]') {
    const bytes = ArrayBuffer.isView(value)
      ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      : Buffer.from(value);
    return { $bytes: bytes.toString('base64') };
  }
  if (isError(value)) {
    return encodeRejection(value);
  }
  switch (tagOf(value)) {
    case '[object Map]': {
      return { $o: refOf(value), $map: [...value].map((entry) => entry.map((item) => encodeDeep(item))) };
    }
    case '[object Set]': {
      return { $o: refOf(value), $set: [...value].map((item) => encodeDeep(item)) };
    }
    case '[object URL]': {
      return { $o: refOf(value), $url: value.href };
    }
    case '[object AbortSignal]': {
      return encodeSignal(value);
    }
    case '[object Promise]': {
      value.catch(() => {});
      return { $promise: { $o: refOf(() => value), $fn: 1 } };
    }
  }
  if (value instanceof IncomingMessage) {
    return undefined;
  }
  if (isObservable(value)) {
    return { $o: refOf(observableItems(value)), $iter: 1 };
  }
  if (typeof value[Symbol.asyncIterator] === 'function' && value.constructor?.name !== 'Readable') {
    return { $o: refOf(value), $iter: 1 };
  }
  return undefined;
};

const encodeWith = (value, objects) => {
  switch (typeof value) {
    case 'undefined': {
      return { $undef: 1 };
    }
    case 'number': {
      return encodeNumber(value);
    }
    case 'bigint': {
      return { $big: String(value) };
    }
    case 'function': {
      return { $o: refOf(value), $fn: 1 };
    }
    case 'symbol': {
      return `${STAND_IN}${refOf(value)}`;
    }
    case 'object': {
      if (value === null) {
        return null;
      }
      if (Array.isArray(value)) {
        return Array.from(value, (item) => encodeWith(item, objects));
      }
      return encodeHostObject(value) ?? objects(value);
    }
    default: {
      return value;
    }
  }
};

const opaque = (value) => ({ $o: refOf(value), $obj: 1 });

export const encodeShallow = (value) => encodeWith(value, opaque);

export const encodeDeep = (value) =>
  encodeWith(value, (object) => {
    if (!isPlain(object) || open.has(object)) {
      return opaque(object);
    }
    return expand(object);
  });

export const expand = (object) => {
  open.add(object);
  try {
    // Node keeps the headers of a request behind a getter of its prototype.
    const inherited = object instanceof IncomingMessage ? { headers: encodeDeep({ ...object.headers }) } : {};
    return { $o: refOf(object), ...encodeEntries(object, encodeDeep), ...inherited };
  } finally {
    open.delete(object);
  }
};

export const encodeDetached = (value) =>
  encodeWith(value, (object) => (isPlain(object) ? encodeEntries(object, encodeDetached) : opaque(object)));

const SPECIAL_ERRORS = { TypeError, RangeError, SyntaxError, AggregateError, ReferenceError, EvalError, URIError };

const findErrorClass = (kind) => {
  if (kind === 'Error') {
    return Error;
  }
  for (const source of errorSources) {
    const found = source()[kind];
    if (typeof found === 'function') {
      return found;
    }
  }
  return SPECIAL_ERRORS[kind];
};

export const decodeError = (details) => {
  const { kind, name = kind, message, code, status, http, own = {} } = details;
  if (kind === 'AbortError' || kind === 'TimeoutError') {
    return new DOMException(message, kind);
  }
  const options = 'cause' in details ? { cause: decode(details.cause) } : undefined;
  const Class = findErrorClass(kind);
  const error = http
    ? Reflect.construct(common.HttpException, [decode(http.body), http.status, options], Class ?? common.HttpException)
    : Reflect.construct(Error, [message, options], Class ?? Error);
  if (error.message !== message) {
    error.message = message;
  }
  if (error.name !== name) {
    Object.defineProperty(error, 'name', { value: name, configurable: true, writable: true });
  }
  if (code !== undefined) {
    error.code = code;
  }
  if (status !== undefined) {
    error.status = status;
  }
  return Object.assign(error, decode(own));
};

const DECODERS = {
  $undef: () => undefined,
  $num: Number,
  $big: BigInt,
  $date: (at) => new Date(at ?? Number.NaN),
  $bytes: (bytes) => Buffer.from(bytes, 'base64'),
  $url: (href) => {
    const url = decode(href);
    return typeof url === 'string' ? new URL(url) : url;
  },
  $map: (entries) => new Map(entries.map((entry) => entry.map((item) => decode(item)))),
  $set: (items) => new Set(items.map((item) => decode(item))),
  $err: decodeError,
  $json: (text) => JSON.parse(text),
  $promise: (start) => decode(start)(),
};

export const decode = (value) => {
  if (typeof value === 'string' && value.startsWith(STAND_IN)) {
    const original = deref(value.slice(STAND_IN.length));
    return typeof original === 'function' ? original() : original;
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => decode(item));
  }
  if (value.$o !== undefined) {
    return deref(value.$o);
  }
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0].startsWith('$') && Object.hasOwn(DECODERS, keys[0])) {
    return DECODERS[keys[0]](value[keys[0]]);
  }
  return Object.fromEntries(keys.map((key) => [unescapeKey(key), decode(value[key])]));
};
