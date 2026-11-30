import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { ClerkRepository } from 'src/repositories/clerk.repository.js';
import { parseZitadelExport, planClerkImport, runClerkImport } from 'src/utils/clerkImport.js';
import { z } from 'zod';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    apply: { type: 'boolean', default: false },
    'sync-passwords': { type: 'boolean', default: false },
    org: { type: 'string', multiple: true, default: [] },
    mapping: { type: 'string' },
  },
});

const { CLERK_SECRET_KEY } = z.object({ CLERK_SECRET_KEY: z.string().startsWith('sk_') }).parse(process.env);

async function main() {
  const [exportPath] = positionals;
  if (!exportPath) {
    throw new Error('usage: import-clerk-users <zitadel-export.json> [--org <id>]... [--apply --mapping <out.json>]');
  }

  if (values.apply && !values.mapping) {
    throw new Error('--apply needs --mapping <out.json> for remap-subs');
  }

  const users = parseZitadelExport(JSON.parse(await readFile(exportPath, 'utf8')), values.org);
  const clerk = new ClerkRepository(CLERK_SECRET_KEY);
  const plan = planClerkImport(users, await clerk.listUsers(), { syncPasswords: values['sync-passwords'] });

  const summary = {
    mode: values.apply ? 'applied' : 'dry-run',
    zitadelUsers: users.length,
    toCreate: plan.create.length,
    alreadyInClerk: plan.existing.length,
    passwordsToSync: plan.syncPassword.length,
    hashFormats: plan.hashFormats,
    withoutPassword: plan.withoutPassword,
    unsupportedHashes: plan.unsupportedHashes,
    withOtp: plan.withOtp,
    unverifiedEmails: plan.unverifiedEmails,
    idpLinked: plan.idpLinked,
    skippedStates: plan.skippedStates,
    skippedWithoutEmail: plan.skippedWithoutEmail,
  };

  if (!values.apply) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const result = await runClerkImport(clerk, plan);
  await writeFile(values.mapping!, JSON.stringify(result.mappings, null, 2));

  console.log(
    JSON.stringify(
      {
        ...summary,
        created: result.created,
        passwordsSynced: result.passwordsSynced,
        mappings: result.mappings.length,
        failures: result.failures,
      },
      null,
      2,
    ),
  );

  if (result.failures.length > 0) {
    process.exitCode = 1;
  }
}

void main().then(
  // eslint-disable-next-line unicorn/no-process-exit
  () => process.exit(),
  (error: unknown) => {
    console.error(error);
    // eslint-disable-next-line unicorn/no-process-exit
    process.exit(1);
  },
);
