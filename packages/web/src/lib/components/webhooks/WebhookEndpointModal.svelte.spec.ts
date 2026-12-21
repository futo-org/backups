import {
  createWebhookEndpoint,
  updateWebhookEndpoint,
  type WebhookEndpointDto,
} from '@futo-org/backups-api-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import WebhookEndpointModal from './WebhookEndpointModal.svelte';

vi.mock('@futo-org/backups-api-client', () => ({
  createWebhookEndpoint: vi.fn(),
  updateWebhookEndpoint: vi.fn(),
}));

const endpoint: WebhookEndpointDto = {
  id: 'endpoint',
  url: 'https://hooks.example.com/backups',
  description: 'Home Assistant',
  eventTypes: ['backup.failed'],
  enabled: true,
  disabledAt: null,
  disabledReason: null,
  failingSince: null,
  createdAt: '2026-12-20T10:00:00.000Z',
};

const urlInput = () => page.getByRole('textbox', { name: 'Endpoint URL' });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createWebhookEndpoint).mockResolvedValue({
    endpoint,
    secret: 'whsec_secret',
  });
  vi.mocked(updateWebhookEndpoint).mockResolvedValue(endpoint);
});

it('needs a valid URL', async () => {
  await render(WebhookEndpointModal, { onClose: vi.fn() });
  const add = page.getByRole('button', { name: 'Add', exact: true });

  await expect.element(add).toBeDisabled();
  await urlInput().fill('not a url');
  await expect.element(add).toBeDisabled();
  await urlInput().fill('https://hooks.example.com/backups');
  await expect.element(add).toBeEnabled();
});

it('subscribes to every event except backup starts by default', async () => {
  const onClose = vi.fn();
  await render(WebhookEndpointModal, { onClose });

  await urlInput().fill(' https://hooks.example.com/backups ');
  await page.getByRole('switch', { name: 'Successful backups' }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();

  await vi.waitFor(() =>
    expect(onClose).toHaveBeenCalledWith({ endpoint, secret: 'whsec_secret' }),
  );
  expect(createWebhookEndpoint).toHaveBeenCalledWith({
    url: 'https://hooks.example.com/backups',
    description: '',
    eventTypes: [
      'backup.failed',
      'backup.warning',
      'backup.overdue',
      'backup.recovered',
    ],
  });
});

it('edits an existing endpoint and needs at least one event', async () => {
  const onClose = vi.fn();
  await render(WebhookEndpointModal, { endpoint, onClose });
  const save = page.getByRole('button', { name: 'Save', exact: true });

  await expect.element(urlInput()).toHaveValue(endpoint.url);
  await page.getByRole('switch', { name: 'Failed backups' }).click();
  await expect.element(save).toBeDisabled();

  await page.getByRole('switch', { name: 'Missed backups' }).click();
  await save.click();

  await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(endpoint));
  expect(updateWebhookEndpoint).toHaveBeenCalledWith('endpoint', {
    url: endpoint.url,
    description: 'Home Assistant',
    eventTypes: ['backup.overdue'],
  });
});
