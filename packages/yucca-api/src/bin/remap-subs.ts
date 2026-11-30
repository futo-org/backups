import { Kysely } from 'kysely';
import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { getKyselyConfig } from 'src/utils/database.js';
import { parseSubMappings, remapSubs, reverseSubMappings } from 'src/utils/subRemap.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    apply: { type: 'boolean', default: false },
    reverse: { type: 'boolean', default: false },
    'allow-unmapped': { type: 'boolean', default: false },
  },
});

const readMappings = async () => {
  const [path] = positionals;
  const input = path ? await readFile(path, 'utf8') : await text(process.stdin);
  const mappings = parseSubMappings(JSON.parse(input));
  return values.reverse ? reverseSubMappings(mappings) : mappings;
};

async function main() {
  const mappings = await readMappings();
  const db = new Kysely<DB>(getKyselyConfig());

  try {
    const plan = await new UserRepository(db).withTransaction((users) =>
      remapSubs(users, mappings, { apply: values.apply, allowUnmapped: values['allow-unmapped'] }),
    );

    console.log(
      JSON.stringify(
        {
          mode: values.apply ? 'applied' : 'dry-run',
          direction: values.reverse ? 'reverse' : 'forward',
          updates: plan.updates.length,
          alreadyRemapped: plan.alreadyRemapped,
          unused: plan.unused,
          unmapped: plan.unmapped,
          conflicts: plan.conflicts,
        },
        null,
        2,
      ),
    );
  } finally {
    await db.destroy();
  }
}

void main().then(
  // eslint-disable-next-line unicorn/no-process-exit
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    // eslint-disable-next-line unicorn/no-process-exit
    process.exit(1);
  },
);
