import type { PageLoad } from './$types';
import {
  listWebhookDeliveries,
  listWebhookEndpoints,
} from '@futo-org/backups-api-client';
import { error } from '@sveltejs/kit';

export const load: PageLoad = async ({ fetch, params }) => {
  const { endpoints } = await listWebhookEndpoints({ fetch });
  const endpoint = endpoints.find(({ id }) => id === params.id);
  if (!endpoint) {
    error(404, 'Webhook not found');
  }
  const deliveries = await listWebhookDeliveries(params.id, {}, { fetch });
  return { endpoint, deliveries };
};
