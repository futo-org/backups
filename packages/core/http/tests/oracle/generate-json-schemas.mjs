// node tests/oracle/generate-json-schemas.mjs > tests/fixtures/json-schemas.jsonl
import { importFrom, roots } from './apps.mjs';
import { battery } from './battery.mjs';

const { z } = await importFrom(roots.yucca, 'zod');

const convert = (schema, io) => {
  try {
    return z.toJSONSchema(schema, { io });
  } catch (error) {
    return error.message;
  }
};

for (const [name, schema] of Object.entries(battery(z))) {
  console.log(JSON.stringify([name, convert(schema, 'input'), convert(schema, 'output')]));
}
