import { once } from 'node:events';

import { generators, randomSource } from './cases.mjs';
import { record } from './oracle.mjs';

process.env.TZ = 'UTC';
const [seed, count, ...names] = process.argv.slice(2);
const random = randomSource(Number(seed));
for (const name of names.length > 0 ? names : Object.keys(generators)) {
  for (let index = 0; index < Number(count); index++) {
    if (!process.stdout.write(`${await record(name, ...generators[name](random))}\n`)) {
      await once(process.stdout, 'drain');
    }
  }
}
