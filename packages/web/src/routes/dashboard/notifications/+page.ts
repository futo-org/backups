import type { PageLoad } from './$types';
import {
  getBackupNotifications,
  listWebhookEndpoints,
} from '@futo-org/backups-api-client';

export const load: PageLoad = async ({ fetch }) => {
  const [settings, { endpoints }] = await Promise.all([
    getBackupNotifications({ fetch }),
    listWebhookEndpoints({ fetch }),
  ]);
  return { settings, webhooks: endpoints };
};
