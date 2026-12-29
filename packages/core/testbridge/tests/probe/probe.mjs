import { BadGatewayException, HttpException, Logger, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import { spawn } from 'node:child_process';
import { Observable } from 'rxjs';
import { startCron as startCronPackage } from './cron.mjs';
import { env } from './env.mjs';

const sleep = (delay) => new Promise((resolve) => setTimeout(resolve, delay));

export class ProbeCollaborator {
  join(...words) {
    return words.join(' ');
  }

  async load(id) {
    return { id, size: 1, note: null };
  }

  async lease(work) {
    return await work({ id: 'native', renew: () => 1 });
  }

  async *watch() {
    yield 'first';
    yield 'second';
  }

  closed() {}
}

export class ProbeService {
  #mode = 'idle';
  #logger = new Logger('ProbeService');

  constructor(collaborator) {
    this.collaborator = collaborator;
  }

  static version(suffix) {
    return `1${suffix}`;
  }

  static fullVersion() {
    return `v${ProbeService.version('.0')}`;
  }

  get mode() {
    return this.#mode;
  }

  set mode(mode) {
    this.#mode = mode;
  }

  modeTwice() {
    return `${this.mode} ${this.mode}`;
  }

  greet(name, punctuation) {
    if (punctuation === undefined) {
      return this.collaborator.join('Hello', name);
    }
    return this.collaborator.join('Hello', name, punctuation);
  }

  describe(item) {
    return `${item.id}:${item.size}`;
  }

  async load(id) {
    return this.describe(await this.collaborator.load(id));
  }

  async copy(id) {
    const item = await this.collaborator.load(id);
    return { ...item, seen: true };
  }

  async same(id) {
    return await this.collaborator.load(id);
  }

  echo(value) {
    return value;
  }

  invert(entries) {
    return new Map([...entries].map(([key, value]) => [value, key]));
  }

  union(left, right) {
    return new Set([...left, ...right]);
  }

  reverse(bytes) {
    return Buffer.from(bytes).reverse();
  }

  half(value) {
    return value / 2;
  }

  tomorrow(date) {
    return new Date(date.getTime() + 86_400_000);
  }

  host(url) {
    return url.host;
  }

  patch(dto) {
    if (dto.name === undefined) {
      return 'keep';
    }
    return dto.name === null ? 'clear' : `set ${dto.name}`;
  }

  find(id) {
    return id === 'known' ? { id, size: 2, note: null } : undefined;
  }

  findOrNull(id) {
    return id === 'known' ? { id, size: 2, note: null } : null;
  }

  fail(id) {
    throw new NotFoundException(`No item ${id}`);
  }

  async wrap(id) {
    try {
      return await this.collaborator.load(id);
    } catch (error) {
      throw new BadGatewayException('Upstream failed', { cause: error });
    }
  }

  async codeOf(id) {
    try {
      await this.collaborator.load(id);
      return undefined;
    } catch (error) {
      return error.code;
    }
  }

  async report(id) {
    try {
      await this.collaborator.load(id);
      return undefined;
    } catch (error) {
      return {
        name: error?.name ?? 'NonError',
        code: typeof error?.code === 'string' ? error.code : null,
        isHttp: error instanceof HttpException,
        isNotFound: error instanceof NotFoundException,
        isError: error instanceof Error,
        errors: (error?.errors ?? []).map(({ message }) => message),
        detail: error?.detail?.reason,
      };
    }
  }

  async loadAll(ids) {
    return await Promise.all(ids.map(async (id) => (await this.collaborator.load(id)).id));
  }

  async loadUntil(id, signal) {
    signal.throwIfAborted();
    const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    return await Promise.race([this.collaborator.load(id), aborted]);
  }

  forward(parcel, parameters, target, component) {
    const state = parameters === '' ? {} : { state: 'sent' };
    return { ...parcel, ...state, row: `${parameters}${target}${component}` };
  }

  extend(value) {
    return { ...value, added: 1 };
  }

  async waitFor(delay) {
    const startedAt = Date.now();
    await sleep(delay);
    return Date.now() - startedAt;
  }

  async heartbeats(period, count) {
    const beats = [];
    await new Promise((resolve) => {
      const timer = setInterval(() => {
        beats.push(Date.now());
        if (beats.length === count) {
          clearInterval(timer);
          resolve();
        }
      }, period);
    });
    return beats;
  }

  async untilAborted(signal) {
    signal.throwIfAborted();
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    throw signal.reason;
  }

  async leased(suffix) {
    return await this.collaborator.lease(async (lease) => `${lease.id}${suffix}`);
  }

  async visit(ids, visitor) {
    const seen = [];
    for (const id of ids) {
      seen.push(await visitor(id));
    }
    return seen;
  }

  measure(words, measurer) {
    return words.map((word) => measurer(word));
  }

  counter(start) {
    let value = start;
    return () => value++;
  }

  async *pages(ids) {
    try {
      for (const id of ids) {
        yield await this.collaborator.load(id);
      }
    } finally {
      this.collaborator.closed();
    }
  }

  async firstWatched(count) {
    const seen = [];
    for await (const item of this.collaborator.watch()) {
      seen.push(item);
      if (seen.length === count) {
        break;
      }
    }
    return seen;
  }

  updates(ids) {
    return new Observable((subscriber) => {
      const emit = async () => {
        for (const id of ids) {
          subscriber.next(await this.collaborator.load(id));
        }
        subscriber.complete();
      };
      emit().catch((error) => subscriber.error(error));
    });
  }

  settings() {
    return { origin: env.ORIGIN.href, limit: env.LIMIT, empty: env.EMPTY };
  }

  announce(id) {
    this.#logger.warn(`Announcing ${id}`);
  }

  async request(url) {
    const response = await fetch(url, { method: 'POST', headers: { 'x-probe': '1' }, body: 'ping' });
    return `${response.status} ${await response.text()}`;
  }

  async feed(program, input) {
    const child = spawn(program);
    child.stdin.on('error', () => {});
    await new Promise((resolve, reject) => {
      child.stdin.write(input, (error) => (error ? reject(error) : resolve()));
    });
  }

  async run(program, parameters) {
    const child = spawn(program, parameters);
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    return { output, code };
  }
}

export class ProbeRepository {
  constructor(db) {
    this.db = db;
  }

  async rename(id, name) {
    const { rows } = await sql`update "items" set "name" = ${name} where "id" = ${id} returning *`.execute(this.db);
    return rows[0];
  }

  async together(operation) {
    return await this.db.transaction().execute(async (trx) => {
      const stores = { items: new ProbeRepository(trx) };
      const name = await operation(stores);
      return await stores.items.rename('after', name);
    });
  }

  async renameAll(names, approve) {
    await this.db.transaction().execute(async (trx) => {
      for (const [id, name] of Object.entries(names)) {
        await sql`update "items" set "name" = ${name} where "id" = ${id}`.execute(trx);
        await approve(trx, id);
      }
    });
  }
}

export const slug = (text) => text.toLowerCase().replaceAll(' ', '-');

export const slugLater = async (text, delay) => {
  await sleep(delay);
  return slug(text);
};

export const startCron = (...parameters) => startCronPackage(...parameters);
