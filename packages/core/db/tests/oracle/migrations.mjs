import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crate, loadMigrations, placement, recordStep, sets } from './toolchain.mjs';

const BREAKPOINT = '\n--> statement-breakpoint\n';
const CODED = new Set(['20260729120000-AddSettingsAndSiteColumns']);

Object.assign(process.env, placement);

for (const set of Object.keys(sets)) {
  const folder = join(crate, 'migrations', set);
  await mkdir(folder, { recursive: true });
  for (const file of await readdir(folder)) {
    if (file.endsWith('.sql')) {
      await rm(join(folder, file));
    }
  }

  for (const [name, migration] of Object.entries(await loadMigrations(set))) {
    for (const direction of ['up', 'down']) {
      if (direction === 'up' && CODED.has(name)) {
        continue;
      }
      const statements = await recordStep(migration, direction);
      if (statements.some(({ params }) => params.length > 0)) {
        throw new Error(`${name} ${direction} binds parameters and cannot be plain SQL`);
      }
      const text = statements.map(({ sql }) => sql).join(BREAKPOINT);
      await writeFile(join(folder, `${name}.${direction}.sql`), `${text}\n`);
    }
  }
}
