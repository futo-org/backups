import type { PageLoad } from './$types';
import { getFamily } from '@futo-org/backups-api-client';

export const load: PageLoad = async ({ fetch }) => {
  return { family: await getFamily({ fetch }) };
};
