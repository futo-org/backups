import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const packages = new URL('../../../../', import.meta.url);

export const fromPackages = (path) => import(new URL(path, packages).href);

export const pathInPackages = (path) => fileURLToPath(new URL(path, packages));

export const pathOfFixture = (name) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));

const oneItemPerLine = (value) => {
  if (Array.isArray(value)) {
    return `[\n${value.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
  }
  const entries = Object.entries(value).map(
    ([key, item]) => `${JSON.stringify(key)}: ${Array.isArray(item) ? oneItemPerLine(item) : JSON.stringify(item)}`,
  );
  return `{\n${entries.join(',\n')}\n}`;
};

export const writeFixture = (name, value) => writeFileSync(pathOfFixture(name), `${oneItemPerLine(value)}\n`);

export const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

export const describeError = (error) => ({
  type: error?.constructor?.name,
  text: `${error}`.toWellFormed(),
  ...(error?.code === undefined ? {} : { code: error.code }),
});

export const outcome = (run) => {
  try {
    return { ok: run() };
  } catch (error) {
    return { error: describeError(error) };
  }
};

export const createRandom = (seed) => {
  let state = seed;
  const next = () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const below = (limit) => Math.floor(next() * limit);
  return {
    next,
    below,
    chance: (probability) => next() < probability,
    pick: (values) => values[below(values.length)],
    times: (limit, make) => Array.from({ length: below(limit + 1) }, make),
  };
};
