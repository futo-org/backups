import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import {
  brotliCompressSync,
  createBrotliDecompress,
  createGunzip,
  createInflate,
  createInflateRaw,
  createZstdDecompress,
  deflateRawSync,
  deflateSync,
  gzipSync,
  zstdCompressSync,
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
  raw: [deflateRawSync, createInflateRaw],
  zstd: [zstdCompressSync, createZstdDecompress],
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
  const kind = random(7);
  if (kind === 6) {
    const more = pick([bytes, [0x50, 0x2a, 0x4d, 0x18, 1, 0, 0, 0, 9], [0x28, 0xb5, 0x2f, 0xfd], [0x1f, 0x8b]]);
    return Buffer.concat([
      bytes,
      Buffer.from(more).subarray(0, 1 + random(more.length + 4)),
      pick([bytes, Buffer.alloc(0)]),
    ]);
  }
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

const inflate = async (create, input, size) => {
  const stream = create();
  stream.on('error', () => {});
  for (let start = 0; start < input.length; start += size) {
    stream.write(input.subarray(start, start + size));
  }
  stream.end();
  try {
    return { output: (await buffer(stream)).toString('base64') };
  } catch (error) {
    return { error: error.message, code: error.code, errno: error.errno };
  }
};

const lines = [];
for (let index = 0; index < count; index++) {
  const encoding = pick(Object.keys(codecs));
  const [compress, create] = codecs[encoding];
  const text = pick(texts);
  const input = damage(compress(typeof text === 'function' ? text() : text, { level: random(10) }));
  const outcomes = { whole: await inflate(create, input, input.length), parts: await inflate(create, input, 7) };
  lines.push(JSON.stringify({ encoding, input: input.toString('base64'), ...outcomes }));
}
writeFileSync(output, gzipSync(lines.join('\n'), { level: 9 }));
console.log(`${count} inputs`);
