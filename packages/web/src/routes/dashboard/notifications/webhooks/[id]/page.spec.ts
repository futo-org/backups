import {
  listWebhookDeliveries,
  listWebhookEndpoints,
  type WebhookEndpointDto,
} from '@futo-org/backups-api-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { load } from './+page';

vi.mock('@futo-org/backups-api-client', () => ({
  listWebhookDeliveries: vi.fn(),
  listWebhookEndpoints: vi.fn(),
}));

const endpoint: WebhookEndpointDto = {
  id: 'endpoint',
  url: 'https://hooks.example.com/backups',
  description: '',
  eventTypes: ['backup.failed'],
  enabled: true,
  disabledAt: null,
  disabledReason: null,
  failingSince: null,
  createdAt: '2026-12-20T10:00:00.000Z',
};

const run = (id: string) =>
  load({ fetch, params: { id } } as unknown as Parameters<typeof load>[0]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listWebhookEndpoints).mockResolvedValue({ endpoints: [endpoint] });
  vi.mocked(listWebhookDeliveries).mockResolvedValue({
    items: [],
    nextCursor: null,
  });
});

it('returns 404 for a webhook that is not on the account', async () => {
  await expect(run('missing')).rejects.toMatchObject({ status: 404 });
  expect(listWebhookDeliveries).not.toHaveBeenCalled();
});

it('surfaces a failure to load deliveries instead of a 404', async () => {
  const failure = new Error('service unavailable');
  vi.mocked(listWebhookDeliveries).mockRejectedValue(failure);

  await expect(run('endpoint')).rejects.toBe(failure);
});

it('loads the endpoint with its first page of deliveries', async () => {
  await expect(run('endpoint')).resolves.toEqual({
    endpoint,
    deliveries: { items: [], nextCursor: null },
  });
});
