import { futoBackupsCreateS3Backend } from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import CreateS3BackendModal from './CreateS3BackendModal.svelte';

vi.mock('$lib/fetch-client', { spy: true });

const httpWarning =
  'This address is not encrypted. Your backups stay encrypted, but anyone on the network can see and block the traffic.';

const certificateSwitch = () =>
  page.getByRole('switch', { name: "Don't verify the certificate" });

const fill = async (endpoint: string) => {
  await page.getByRole('textbox', { name: 'Endpoint' }).fill(endpoint);
  await page.getByRole('textbox', { name: 'Bucket' }).fill('backups');
  await page.getByRole('textbox', { name: 'Access key ID' }).fill('key-id');
  await page.getByLabelText('Secret access key').fill('secret');
};

beforeEach(async () => {
  vi.clearAllMocks();
  queryClient.clear();
  configureYucca({ api: 'orchestrator', language: 'en' });
  vi.mocked(futoBackupsCreateS3Backend).mockResolvedValue({
    backend: {
      id: 's3-backend',
      type: 's3',
      description: 'https://nas.local:9000/backups',
      isOnline: true,
    },
  });
  await render(CreateS3BackendModal, { onClose: vi.fn() });
});

it('skips certificate verification for https storage when turned on', async () => {
  await fill('https://nas.local:9000');

  await expect.element(page.getByText(httpWarning)).not.toBeInTheDocument();
  await certificateSwitch().click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();

  expect(futoBackupsCreateS3Backend).toHaveBeenCalledWith(
    expect.objectContaining({
      endpoint: 'https://nas.local:9000',
      insecureTls: true,
    }),
  );
});

it('warns about plain http and hides the certificate toggle', async () => {
  await fill('https://nas.local:9000');
  await certificateSwitch().click();
  await page
    .getByRole('textbox', { name: 'Endpoint' })
    .fill('http://nas.local:9000');

  await expect.element(page.getByText(httpWarning)).toBeVisible();
  await expect.element(certificateSwitch()).not.toBeInTheDocument();
  await page.getByRole('button', { name: 'Add', exact: true }).click();

  expect(futoBackupsCreateS3Backend).toHaveBeenCalledWith(
    expect.objectContaining({
      endpoint: 'http://nas.local:9000',
      insecureTls: false,
    }),
  );
});
