import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import {
  brotliCompressSync,
  createBrotliDecompress,
  createGunzip,
  createInflate,
  deflateSync,
  gzipSync,
} from 'node:zlib';

const count = Number(process.argv[2] ?? 1500);
let state = Number(process.argv[3] ?? 1);
const output = process.argv[4] ?? join(import.meta.dirname, '../fixtures/inflate.jsonl.gz');

const random = (limit) => {
  state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
  return Math.floor((state / 2 ** 32) * limit);
};
const pick = (items) => items[random(items.length)];

const codecs = {
  gzip: [gzipSync, createGunzip],
  deflate: [deflateSync, createInflate],
  br: [brotliCompressSync, createBrotliDecompress],
};
const texts = [
  '',
  '{}',
  '{"a":1}',
  'abc'.repeat(40),
  '{"é":"😀"}',
  () => Array.from({ length: 60 }, () => random(256).toString(36)).join(''),
];

const damage = (bytes) => {
  const kind = random(6);
  if (kind === 0) {
    return bytes.subarray(0, random(bytes.length + 1));
  }
  if (kind === 1) {
    return Buffer.concat([
      bytes,
      Buffer.from(Array.from({ length: random(12) }, () => pick([0, 0, 31, 139, random(256)]))),
    ]);
  }
  const damaged = Buffer.from(bytes);
  for (let edits = kind === 2 ? 0 : 1 + random(3); edits > 0; edits--) {
    damaged[random(damaged.length)] = random(256);
  }
  return damaged;
};

const inflate = async (create, input) => {
  const stream = create();
  stream.end(input);
  try {
    return { output: (await buffer(stream)).toString('base64') };
  } catch (error) {
    return { error: error.message };
  }
};

const lines = [];
for (let index = 0; index < count; index++) {
  const encoding = pick(Object.keys(codecs));
  const [compress, create] = codecs[encoding];
  const text = pick(texts);
  const input = damage(compress(typeof text === 'function' ? text() : text, { level: random(10) }));
  lines.push(JSON.stringify({ encoding, input: input.toString('base64'), ...(await inflate(create, input)) }));
}
writeFileSync(output, gzipSync(lines.join('\n'), { level: 9 }));
console.log(`${count} inputs`);
