import type { PageLoad } from './$types';
import {
  listWebhookDeliveries,
  listWebhookEndpoints,
} from '@futo-org/backups-api-client';
import { error } from '@sveltejs/kit';

export const load: PageLoad = async ({ fetch, params }) => {
  const [{ endpoints }, deliveries] = await Promise.all([
    listWebhookEndpoints({ fetch }),
    listWebhookDeliveries(params.id, {}, { fetch }).catch(() => null),
  ]);
  const endpoint = endpoints.find(({ id }) => id === params.id);
  if (!endpoint || !deliveries) {
    error(404, 'Webhook not found');
  }
  return { endpoint, deliveries };
};
