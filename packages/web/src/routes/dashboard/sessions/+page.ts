import type { PageLoad } from './$types';
import { listSessions } from '@futo-org/backups-api-client';

export const load: PageLoad = async ({ fetch }) => {
  const { sessions } = await listSessions({ fetch });
  return { sessions };
};
