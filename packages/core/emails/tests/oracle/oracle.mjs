import { createHash } from 'node:crypto';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';

// Campaign templates draw a random namespace; the port takes it from a digest of the content.
let content = '';
crypto.randomBytes = (size) => createHash('sha256').update(content).digest().subarray(0, size);
syncBuiltinESMExports();

export const emails = await import('../../../../emails/dist/index.mjs');

export const compileMarkdownEmail = (input) => {
  content = [input.subject, input.markdown, input.preview ?? ''].join('\0');
  return emails.compileMarkdownEmail(input);
};

export const digest = (value) => createHash('sha256').update(value).digest('hex').slice(0, 16);

export const createRandom = (seed) => {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const integer = (bound) => Math.floor(next() * bound);
  const pick = (values) => values[integer(values.length)];
  const chance = (probability) => next() < probability;
  return { integer, pick, chance };
};
