import type { PageLoad } from './$types';
import { getBackupNotifications } from '@futo-org/backups-api-client';

export const load: PageLoad = async ({ fetch }) => {
  return { settings: await getBackupNotifications({ fetch }) };
};
