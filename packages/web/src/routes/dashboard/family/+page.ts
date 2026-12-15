import type { PageLoad } from './$types';
import { getBilling, getFamily } from '@futo-org/backups-api-client';

export const load: PageLoad = async ({ fetch }) => {
  const [family, { required, rejoinWaitDays }] = await Promise.all([
    getFamily({ fetch }),
    getBilling({ fetch }),
  ]);

  return { family, required, rejoinWaitDays };
};
