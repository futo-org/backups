// node tests/oracle/generate-cases.mjs <cases per schema> <seed> <output.jsonl.gz>
// Runs generated inputs through the zod schemas of the TypeScript applications. The committed fixture is
// `8 1 tests/fixtures/schema-cases.jsonl.gz`; longer runs are replayed with SCHEMA_CASES=<file> cargo test.
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { importFrom, loadDtos, roots } from './apps.mjs';
import { battery } from './battery.mjs';
import { Inputs, random, tagged } from './inputs.mjs';

const [count, seed, output] = process.argv.slice(2);
const source = random(Number(seed));
const { z } = await importFrom(roots.yucca, 'zod');

// String(date) depends on the time zone of the host; the Rust schemas print a Date as ISO text there.
const LOCAL_TIME = 'battery/coerceString';

const outcome = (run) => {
  try {
    const result = run();
    return result.success ? [1, tagged(result.data)] : [0, result.error.issues];
  } catch (error) {
    return [2, error.constructor.name];
  }
};

const schemas = Object.entries(battery(z)).map(([name, schema]) => [`battery/${name}`, schema, z]);
for (const [app, root] of Object.entries(roots)) {
  const { z: own } = await importFrom(root, 'zod');
  for (const { file, exports } of await loadDtos(root)) {
    for (const [name, dto] of Object.entries(exports).filter(([, dto]) => dto?.isZodDto && dto.schema)) {
      schemas.push([`${app}/${file.replace('.dto.js', '')}/${name}`, dto.schema, own]);
    }
  }
}

const lines = [];
for (const [name, schema, own] of schemas) {
  const cases = [];
  for (let index = 0; index < Number(count) * (name.startsWith('battery/') ? 3 : 1); index++) {
    const isEncode = source.chance(0.2);
    const answer = (part, value) => outcome(() => (isEncode ? own.safeEncode(part, value) : part.safeParse(value)));
    const accepts = (part, value) => answer(part, value)[0] !== 0;
    const isValid = source.chance(0.35);
    const isPlain = name === LOCAL_TIME || (!isEncode && (isValid || source.chance(0.8)));
    const input = new Inputs(source, isPlain, isValid && accepts).value(schema);
    const recorded = JSON.stringify(tagged(input));
    cases.push(`[${isEncode ? 1 : 0},${recorded},${JSON.stringify(answer(schema, input))}]`);
  }
  lines.push(`[${JSON.stringify(name)},[${cases.join(',')}]]`);
}
const text = `${lines.join('\n')}\n`;
writeFileSync(output, gzipSync(text, { level: 9 }));
process.stdout.write(`${schemas.length} schemas, ${lines.length * Number(count)}+ cases, ${text.length} bytes\n`);
process.exit(0);
