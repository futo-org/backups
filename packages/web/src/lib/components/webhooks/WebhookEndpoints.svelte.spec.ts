import {
  deleteWebhookEndpoint,
  rotateWebhookEndpointSecret,
  updateWebhookEndpoint,
  type WebhookEndpointDto,
} from '@futo-org/backups-api-client';
import { invalidateAll } from '$app/navigation';
import { modalManager } from '@immich/ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import WebhookEndpoints from './webhook-endpoints.test.svelte';

vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  goto: vi.fn(),
  invalidateAll: vi.fn(),
}));

vi.mock('@futo-org/backups-api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@futo-org/backups-api-client')>()),
  deleteWebhookEndpoint: vi.fn(),
  rotateWebhookEndpointSecret: vi.fn(),
  updateWebhookEndpoint: vi.fn(),
}));

const endpoint = (
  overrides: Partial<WebhookEndpointDto>,
): WebhookEndpointDto => ({
  id: 'endpoint',
  url: 'https://hooks.example.com/backups',
  description: '',
  eventTypes: ['backup.failed', 'backup.overdue'],
  enabled: true,
  disabledAt: null,
  disabledReason: null,
  failingSince: null,
  createdAt: '2026-12-20T10:00:00.000Z',
  ...overrides,
});

describe('WebhookEndpoints', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(deleteWebhookEndpoint)
      .mockReset()
      .mockResolvedValue(undefined as never);
    vi.mocked(updateWebhookEndpoint)
      .mockReset()
      .mockResolvedValue(endpoint({}));
    vi.mocked(rotateWebhookEndpointSecret)
      .mockReset()
      .mockResolvedValue({ endpoint: endpoint({}), secret: 'whsec_new' });
    vi.spyOn(modalManager, 'showDialog').mockResolvedValue(true);
  });

  it('says when there are no webhooks', async () => {
    await render(WebhookEndpoints, { endpoints: [] });

    await expect
      .element(page.getByText('No webhooks yet.', { exact: false }))
      .toBeVisible();
  });

  it('shows each endpoint with its events and health', async () => {
    await render(WebhookEndpoints, {
      endpoints: [
        endpoint({ id: 'healthy', description: 'Home Assistant' }),
        endpoint({
          id: 'failing',
          url: 'https://failing.example.com/hook',
          failingSince: '2026-12-19T10:00:00.000Z',
        }),
        endpoint({
          id: 'paused',
          url: 'https://paused.example.com/hook',
          enabled: false,
          disabledAt: '2026-12-19T10:00:00.000Z',
          disabledReason: 'user',
        }),
        endpoint({
          id: 'broken',
          url: 'https://broken.example.com/hook',
          enabled: false,
          disabledAt: '2026-12-19T10:00:00.000Z',
          disabledReason: 'failing',
        }),
      ],
    });

    await expect.element(page.getByText('Home Assistant')).toBeVisible();
    await expect
      .element(
        page
          .getByText('Failed backups, Missed backups', { exact: false })
          .first(),
      )
      .toBeVisible();
    await expect.element(page.getByText('Active')).toBeVisible();
    await expect
      .element(page.getByText('Failing', { exact: true }))
      .toBeVisible();
    await expect.element(page.getByText('Paused')).toBeVisible();
    await expect
      .element(page.getByText('Disabled after failures'))
      .toBeVisible();
  });

  it('shows the signing secret after adding a webhook', async () => {
    const show = vi
      .spyOn(modalManager, 'show')
      .mockResolvedValueOnce({
        endpoint: endpoint({}),
        secret: 'whsec_secret',
      } as never)
      .mockResolvedValueOnce(undefined as never);
    await render(WebhookEndpoints, { endpoints: [] });

    await page.getByRole('button', { name: 'Add webhook' }).click();

    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
    expect(show.mock.calls[1][1]).toEqual({ secret: 'whsec_secret' });
  });

  it('shows the signing secret even when refreshing the list fails', async () => {
    vi.mocked(invalidateAll).mockRejectedValueOnce(new Error('offline'));
    const show = vi
      .spyOn(modalManager, 'show')
      .mockResolvedValueOnce({
        endpoint: endpoint({}),
        secret: 'whsec_secret',
      } as never)
      .mockResolvedValueOnce(undefined as never);
    await render(WebhookEndpoints, { endpoints: [] });

    await page.getByRole('button', { name: 'Add webhook' }).click();

    await vi.waitFor(() => expect(invalidateAll).toHaveBeenCalled());
    expect(show.mock.calls[1]![1]).toEqual({ secret: 'whsec_secret' });
    await expect
      .element(page.getByText('Unable to refresh your webhooks.'))
      .toBeVisible();
  });

  it('pauses an active webhook', async () => {
    await render(WebhookEndpoints, {
      endpoints: [endpoint({ description: 'grafana' })],
    });

    await page.getByRole('button', { name: 'Options for grafana' }).click();
    await page.getByRole('menuitem', { name: 'Pause' }).click();

    await vi.waitFor(() =>
      expect(updateWebhookEndpoint).toHaveBeenCalledWith('endpoint', {
        enabled: false,
      }),
    );
  });

  it('rotates the secret after confirmation and shows the new one', async () => {
    await render(WebhookEndpoints, {
      endpoints: [endpoint({ description: 'grafana' })],
    });

    await page.getByRole('button', { name: 'Options for grafana' }).click();
    const show = vi
      .spyOn(modalManager, 'show')
      .mockResolvedValue(undefined as never);
    await page.getByRole('menuitem', { name: 'Rotate secret' }).click();

    await vi.waitFor(() => expect(show).toHaveBeenCalled());
    expect(show.mock.calls[0][1]).toEqual({
      secret: 'whsec_new',
      rotated: true,
    });
  });

  it('deletes only after confirmation', async () => {
    vi.mocked(modalManager.showDialog).mockResolvedValueOnce(false);
    await render(WebhookEndpoints, {
      endpoints: [endpoint({ description: 'grafana' })],
    });

    await page.getByRole('button', { name: 'Options for grafana' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await vi.waitFor(() =>
      expect(modalManager.showDialog).toHaveBeenCalledTimes(1),
    );
    expect(deleteWebhookEndpoint).not.toHaveBeenCalled();

    await page.getByRole('button', { name: 'Options for grafana' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await vi.waitFor(() =>
      expect(deleteWebhookEndpoint).toHaveBeenCalledWith('endpoint'),
    );
  });
});
