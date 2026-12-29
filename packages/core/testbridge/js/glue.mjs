import * as common from '@nestjs/common';
import { CompiledQuery } from 'kysely';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import {
  decode,
  deref,
  encodeDeep,
  encodeDetached,
  encodeRejection,
  encodeShallow,
  expand,
  refOf,
  registerErrors,
  setAbortHandler,
} from './codec.mjs';
import { exportedName } from './names.mjs';

export { registerErrors };

const native = createRequire(import.meta.url)(process.env.TESTBRIDGE_ADDON);
const tables = decode(JSON.parse(native.tables()));
export const sabotaged = new Set((process.env.TESTBRIDGE_SABOTAGE ?? '').split(',').filter(Boolean));

const journal = new Set();
export const record = (event, subject) => {
  const key = `${event} ${subject}`;
  if (!process.env.TESTBRIDGE_LOG || journal.has(key)) {
    return;
  }
  journal.add(key);
  const spec = globalThis.expect?.getState().testPath ?? '';
  fs.appendFileSync(process.env.TESTBRIDGE_LOG, `${JSON.stringify({ spec, event, subject })}\n`);
};

const pristine = new WeakSet();
const classes = new Map();
const environments = [];
const timers = new Map();
const intervals = new Map();
const sessions = new Map();
const children = new Map();
const iterators = new Map();
const controllers = new Map();
const calls = new Map();
let nextCall = 1;

let writeLog = (level, context, message, fields) => {
  const method = { trace: 'verbose', info: 'log' }[level] ?? level;
  const details = Object.keys(fields).length > 0 ? [fields] : [];
  new common.Logger(context ?? '')[method](message, ...details);
};
let writeMetric = () => {};

export const setLogSink = (sink) => (writeLog = sink);
export const setMetricSink = (sink) => (writeMetric = sink);

export const registerEnvironment = (environment) => environments.push(environment);

const success = (value) => JSON.stringify({ value });
const failure = (error) => JSON.stringify({ error: encodeRejection(error) });

const attempt = (work) => {
  try {
    return success(work());
  } catch (error) {
    return failure(error);
  }
};

const settleWith = (id, work, encode = encodeDeep) => {
  let result;
  try {
    result = work();
  } catch (error) {
    result = Promise.reject(error);
  }
  Promise.resolve(result).then(
    (value) => native.settle(world, id, success(encode(value))),
    (error) => native.settle(world, id, failure(error)),
  );
};

const findDescriptor = (object, name) => {
  for (let owner = object; owner; owner = Object.getPrototypeOf(owner)) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name);
    if (descriptor) {
      return descriptor;
    }
  }
};

const isOverridden = (object, name) => {
  const descriptor = findDescriptor(object, name);
  return !pristine.has(descriptor?.get ?? descriptor?.set ?? descriptor?.value);
};

const receiver = (target) => (typeof target === 'string' ? componentClass(target) : deref(target));

const callTarget = ({ target, member, arguments: parameters }) => {
  const decoded = parameters.map((parameter) => decode(parameter));
  if (Array.isArray(target)) {
    return deref(target[0])(...decoded);
  }
  const object = receiver(target);
  if (typeof object[member] !== 'function') {
    throw new TypeError(`${object.constructor?.name ?? 'dependency'}.${member} is not a function`);
  }
  return object[member](...decoded);
};

const readBody = async (response) => {
  if (typeof response.arrayBuffer === 'function') {
    return Buffer.from(await response.arrayBuffer());
  }
  if (typeof response.text === 'function') {
    return Buffer.from(await response.text());
  }
  return Buffer.from(typeof response.json === 'function' ? (JSON.stringify(await response.json()) ?? '') : '');
};

const performFetch = async ({ url, init }) => {
  const response = await fetch(url, init);
  return {
    status: response.status ?? (response.ok ? 200 : 500),
    statusText: response.statusText ?? '',
    url: response.url ?? '',
    headers: [...(response.headers ?? [])],
    reference: refOf(response),
  };
};

const readEnvironment = (name) => {
  const environment = environments.find((candidate) => name in candidate);
  const value = environment ? environment[name] : process.env[name];
  if (value instanceof URL) {
    return value.href;
  }
  return typeof value?.toMillis === 'function' && value.constructor?.name === 'Duration' ? value.toMillis() : value;
};

const ROLLBACK = Symbol('rollback');

const openSession = (id, open) => {
  let isOpen = false;
  let finished;
  try {
    finished = open(
      (connection) =>
        new Promise((resolve, reject) => {
          isOpen = true;
          sessions.set(id, { resolve, reject, ended: 0 });
          native.settle(world, id, success(refOf(connection)));
        }),
    );
  } catch (error) {
    finished = Promise.reject(error);
  }
  const finish = (answer) => {
    const waiting = isOpen ? sessions.get(id).ended : id;
    sessions.delete(id);
    if (waiting) {
      native.settle(world, waiting, answer);
    }
  };
  Promise.resolve(finished).then(
    () => finish(success(null)),
    (error) => finish(error === ROLLBACK ? success(null) : failure(error)),
  );
};

const endSession = (session, commit) => (commit ? session.resolve() : session.reject(ROLLBACK));

const spawnChild = (id, [program, parameters, options]) => {
  const child = spawn(program, parameters, options);
  children.set(id, child);
  const emit = (...event) => native.push(world, id, JSON.stringify(event));
  child.stdout?.on('data', (chunk) => emit('stdout', encodeDeep(chunk)));
  child.stderr?.on('data', (chunk) => emit('stderr', encodeDeep(chunk)));
  child.stdin?.on('error', () => {});
  child.on('error', (error) => emit('error', encodeRejection(error)));
  child.on('exit', (code, signal) => emit('exit', code, signal));
  child.on('close', (code, signal) => emit('close', code, signal));
  return child.pid ?? null;
};

const rustFunction = (id, kind) => {
  if (kind === 'sync') {
    return (...parameters) => receive(native.callFunctionSync(world, id, encodeArguments(parameters)));
  }
  return (...parameters) => expectReply((call) => native.callFunction(world, id, call, encodeArguments(parameters)));
};

const cancelStream = Symbol('cancelStream');

const rustIterator = (id) => {
  let done = false;
  let waiting;
  const finish = () => {
    done = true;
    native.closeStream(world, id);
  };
  const enqueue = (step) => {
    const settled = waiting ? waiting.then(step) : step();
    const current = settled
      .catch(() => {})
      .then(() => {
        if (waiting === current) {
          waiting = undefined;
        }
      });
    waiting = current;
    return settled;
  };
  const advance = async () => {
    if (done) {
      return { value: undefined, done: true };
    }
    const item = await expectReply((call) => native.nextItem(world, id, call)).catch((error) => {
      finish();
      throw error;
    });
    if (item.length === 0) {
      finish();
    }
    return { value: item[0], done };
  };
  return {
    next: () => enqueue(advance),
    return: (value) =>
      enqueue(async () => {
        finish();
        return { value, done: true };
      }),
    throw: (error) =>
      enqueue(async () => {
        finish();
        throw error;
      }),
    [cancelStream]: finish,
    [Symbol.asyncIterator]() {
      return this;
    },
  };
};

const operations = {
  overridden: (reference, member) => (isOverridden(deref(reference), member) ? '1' : ''),
  'overridden.class': (_, path) => {
    const [name, member] = path.split(/[#.]/);
    const Class = classes.get(name);
    return Class && isOverridden(path.includes('#') ? Class.prototype : Class, member) ? '1' : '';
  },
  call: (_, payload) => attempt(() => encodeDeep(callTarget(JSON.parse(payload)))),
  'call.async': (id, payload) => settleWith(id, () => callTarget(JSON.parse(payload))),
  read: (_, payload) => {
    const { target, member } = JSON.parse(payload);
    return attempt(() => encodeDeep(receiver(target)[member]));
  },
  write: (_, payload) => {
    const { target, member, arguments: values } = JSON.parse(payload);
    return attempt(() => {
      receiver(target)[member] = decode(values[0]);
      return null;
    });
  },
  adopt: (_, name) => String(refOf(Object.create(componentClass(name).prototype))),
  expand: (reference) => JSON.stringify(expand(deref(reference))),
  function: (id, kind) => String(refOf(rustFunction(id, kind))),
  iterator: (id) => String(refOf(rustIterator(id))),
  'iterator.next': (id, payload) => {
    const [stream, reference] = JSON.parse(payload);
    const next = async () => {
      if (!iterators.has(stream)) {
        iterators.set(stream, deref(reference)[Symbol.asyncIterator]());
      }
      const { value, done } = await iterators.get(stream).next();
      return done ? [] : [value];
    };
    settleWith(id, next);
  },
  'iterator.return': (stream) => {
    iterators.get(stream)?.return?.();
    iterators.delete(stream);
  },
  signal: () => {
    const controller = new AbortController();
    const reference = refOf(controller.signal);
    controllers.set(reference, controller);
    return String(reference);
  },
  'signal.abort': (reference, reason) => {
    controllers.get(reference)?.abort(decode(JSON.parse(reason)));
  },
  'signal.timeout': (_, delay) => JSON.stringify(encodeDeep(AbortSignal.timeout(JSON.parse(delay)))),
  now: () => JSON.stringify(encodeDeep(Date.now())),
  monotonic: () => JSON.stringify(performance.now()),
  timer: (id, delay) => {
    const timer = setTimeout(() => {
      timers.delete(id);
      native.push(world, id, 'null');
    }, JSON.parse(delay));
    timer.unref?.();
    timers.set(id, timer);
  },
  'timer.clear': (id) => {
    if (timers.has(id)) {
      clearTimeout(timers.get(id));
      timers.delete(id);
    }
  },
  interval: (id, period) => {
    const interval = setInterval(() => native.push(world, id, 'null'), JSON.parse(period));
    interval.unref?.();
    intervals.set(id, interval);
  },
  'interval.clear': (id) => {
    clearInterval(intervals.get(id));
    intervals.delete(id);
  },
  env: (_, name) => JSON.stringify(encodeDeep(readEnvironment(JSON.parse(name)))),
  fetch: (id, payload) => settleWith(id, () => performFetch(decode(JSON.parse(payload)))),
  'fetch.body': (id, reference) => settleWith(id, () => readBody(deref(JSON.parse(reference)))),
  log: (_, payload) => {
    writeLog(...decode(JSON.parse(payload)));
  },
  metric: (_, payload) => {
    writeMetric(...decode(JSON.parse(payload)));
  },
  'os.timeZone': () => JSON.stringify(Intl.DateTimeFormat().resolvedOptions().timeZone),
  'os.parallelism': () => String(os.availableParallelism()),
  'os.hostname': () => JSON.stringify(os.hostname()),
  sql: (id, payload) => {
    const { db, sql, parameters } = decode(JSON.parse(payload));
    const run = async () => {
      const { rows, numAffectedRows } = await deref(db).executeQuery(CompiledQuery.raw(sql, parameters));
      return { rows, affected: numAffectedRows === undefined ? undefined : Number(numAffectedRows) };
    };
    settleWith(id, run, encodeDetached);
  },
  transaction: (id, reference) => {
    openSession(id, (hold) => deref(JSON.parse(reference)).transaction().execute(hold));
  },
  'transaction.is': (_, reference) => JSON.stringify(deref(JSON.parse(reference)).isTransaction === true),
  connection: (id, reference) => {
    openSession(id, (hold) => deref(JSON.parse(reference)).connection().execute(hold));
  },
  'session.end': (id, payload) => {
    const [opened, commit] = JSON.parse(payload);
    const session = sessions.get(opened);
    session.ended = id;
    endSession(session, commit);
  },
  'session.abandon': (id) => {
    const session = sessions.get(id);
    if (session) {
      endSession(session, false);
    }
  },
  process: (id, payload) => attempt(() => spawnChild(id, decode(JSON.parse(payload)))),
  'process.kill': (_, payload) => {
    const [id, signal] = JSON.parse(payload);
    return JSON.stringify(children.get(id).kill(signal));
  },
  'process.write': (id, payload) => {
    const [child, chunk] = decode(JSON.parse(payload));
    const write = () =>
      new Promise((resolve, reject) => {
        children.get(child).stdin.write(chunk, (error) => (error ? reject(error) : resolve()));
      });
    settleWith(id, write);
  },
  'process.end': (_, id) => {
    children.get(JSON.parse(id)).stdin.end();
  },
  'process.release': (id) => {
    children.delete(id);
  },
  reply: (id, payload) => {
    const { resolve, reject } = calls.get(id);
    calls.delete(id);
    const answer = JSON.parse(payload);
    if ('error' in answer) {
      reject(decode(answer.error));
    } else {
      resolve(decode(answer.value));
    }
  },
  schedule: () => {
    Promise.resolve().then(() => native.drain(world));
  },
  'task.failed': (_, error) => {
    console.error('A task started with ctx.spawn failed', decode(JSON.parse(error)));
  },
};

const world = native.createWorld(
  (operation, id, payload) => operations[operation](id, payload) ?? '',
  () => native.drain(world),
);
setAbortHandler((reference, reason) => native.abort(world, reference, JSON.stringify(reason)));

const encodeArguments = (parameters) => JSON.stringify(parameters.map((parameter) => encodeDeep(parameter)));

const receive = (answer) => {
  const { value, error } = JSON.parse(answer);
  if (error !== undefined) {
    throw decode(error);
  }
  return decode(value);
};

const expectReply = (start) => {
  const call = nextCall++;
  return new Promise((resolve, reject) => {
    calls.set(call, { resolve, reject });
    start(call);
  });
};

const toObservable = (start) => {
  const { Observable } = createRequire(import.meta.url)('rxjs');
  let first = start();
  return new Observable((subscriber) => {
    const iterator = first ?? start();
    first = undefined;
    const pump = async () => {
      for await (const item of iterator) {
        subscriber.next(item);
      }
      subscriber.complete();
    };
    pump().catch((error) => subscriber.error(error));
    return () => iterator[cancelStream]();
  });
};

const invoke = (owner, index, member, reference, parameters) => {
  const path = `${owner}.${member.name}`;
  record('called', path);
  if (sabotaged.has(path)) {
    const error = new Error(`${path} is sabotaged`);
    if (member.async) {
      return Promise.reject(error);
    }
    throw error;
  }
  const encoded = encodeArguments(parameters);
  if (member.async) {
    return expectReply((call) => native.invoke(world, reference, owner, index, call, encoded));
  }
  const run = () => receive(native.invokeSync(world, reference, owner, index, encoded));
  return member.observable ? toObservable(run) : run();
};

const overloadFor = (members, index, count) => {
  const matching = members.findIndex(({ name, arity }) => name === members[index].name && arity === count);
  return matching === -1 ? index : matching;
};

const defineMember = (target, owner, index, members, referenceOf) => {
  const member = members[index];
  const run = {
    [member.name](...parameters) {
      const overload = overloadFor(members, index, parameters.length);
      return invoke(owner, overload, members[overload], referenceOf(this), parameters);
    },
  }[member.name];
  pristine.add(run);
  if (member.kind === 'method') {
    Object.defineProperty(target, member.name, { value: run, writable: true, configurable: true });
    return;
  }
  const accessors = Object.getOwnPropertyDescriptor(target, member.name);
  const [get, set] = member.kind === 'getter' ? [run, accessors?.set] : [accessors?.get, run];
  Object.defineProperty(target, member.name, { get, set, configurable: true });
};

const componentClass = (name) => {
  let Class = classes.get(name);
  if (!Class) {
    const { members } = tables.classes[name];
    const className = exportedName(name);
    Class = {
      [className]: class {
        constructor(...dependencies) {
          const encoded = JSON.stringify(dependencies.map((dependency) => encodeShallow(dependency)));
          receive(native.construct(world, refOf(this), name, encoded));
        }
      },
    }[className];
    for (const [index, member] of members.entries()) {
      const target = member.static ? Class : Class.prototype;
      defineMember(target, name, index, members, member.static ? () => 0 : (instance) => refOf(instance));
    }
    classes.set(name, Class);
  }
  return Class;
};

const copyMetadata = (from, to) => {
  for (const key of Reflect.getOwnMetadataKeys?.(from) ?? []) {
    Reflect.defineMetadata(key, Reflect.getOwnMetadata(key, from), to);
  }
};

const inheritMetadata = (Class, Original) => {
  copyMetadata(Original, Class);
  for (const name of Object.getOwnPropertyNames(Original.prototype)) {
    const method = Object.getOwnPropertyDescriptor(Original.prototype, name).value;
    const replacement = Object.getOwnPropertyDescriptor(Class.prototype, name)?.value;
    if (name !== 'constructor' && typeof method === 'function' && typeof replacement === 'function') {
      copyMetadata(method, replacement);
    }
    for (const key of Reflect.getOwnMetadataKeys?.(Original.prototype, name) ?? []) {
      Reflect.defineMetadata(key, Reflect.getOwnMetadata(key, Original.prototype, name), Class.prototype, name);
    }
  }
};

const recordMissing = (name, Class, Original) => {
  const isMissing = (from, to) => (name) => !Object.hasOwn(to, name) && typeof from[name] === 'function';
  const statics = Object.getOwnPropertyNames(Original).filter(isMissing(Original, Class));
  const methods = Object.entries(Object.getOwnPropertyDescriptors(Original.prototype))
    .filter(([name]) => !Object.hasOwn(Class.prototype, name))
    .map(([name]) => name);
  for (const member of [...statics, ...methods]) {
    record('missing', `${name}.${member}`);
  }
};

export const component = (name, original) => {
  record('redirected', name);
  const Class = componentClass(name);
  const Original = original[exportedName(name)];
  if (typeof Original !== 'function') {
    throw new Error(`The original module does not export ${exportedName(name)}`);
  }
  recordMissing(name, Class, Original);
  inheritMetadata(Class, Original);
  return Class;
};

export const moduleFunction = (moduleName, functionName) => {
  record('redirected', `${moduleName}.${functionName}`);
  const members = tables.modules[moduleName];
  const index = members.findIndex(({ name }) => name === functionName);
  const holder = {};
  defineMember(holder, moduleName, index, members, () => 0);
  return holder[functionName];
};

/** Serves the routes of a role in Rust with the given components, by the names of their classes. */
export const serve = (role, components, keepsRawBody) => {
  const encoded = Object.entries(components).map(([name, value]) => [name, encodeShallow(value)]);
  const { port, routes } = receive(
    native.serve(world, role, JSON.stringify(Object.fromEntries(encoded)), keepsRawBody),
  );
  return { port, routes, stop: () => native.stopServing(world, port) };
};
