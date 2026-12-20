import type { PageLoad } from './$types';
import { listApiTokens } from '@futo-org/backups-api-client';

export const load: PageLoad = async ({ fetch }) => {
  const { tokens } = await listApiTokens({ fetch });
  return { tokens };
};
