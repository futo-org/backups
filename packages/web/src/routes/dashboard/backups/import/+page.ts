import { redirect } from '@sveltejs/kit';
import { listImports } from '@futo-org/backups-api-client';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, parent }) => {
  const { user, showBilling } = await parent();
  if (
    !user?.features['restic-import'] ||
    !user.features['connection-restic'] ||
    !showBilling
  ) {
    redirect(302, '/dashboard/backups');
  }
  return { initial: await listImports({ fetch }) };
};
