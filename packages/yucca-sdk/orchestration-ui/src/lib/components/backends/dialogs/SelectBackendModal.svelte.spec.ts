import { futoBackupsGetBackends, type BackendDto } from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { handleSetupS3Storage } from '$lib/services/backend.service';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import SelectBackendModal from './SelectBackendModal.svelte';

vi.mock('$lib/fetch-client', { spy: true });
vi.mock('$lib/services/backend.service', { spy: true });

const s3: BackendDto = {
  id: 's3-backend',
  type: 's3',
  description: 'https://s3.example.com/backups/futo',
  isOnline: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  configureYucca({ api: 'orchestrator', language: 'en' });
  vi.mocked(futoBackupsGetBackends).mockResolvedValue({ backends: [s3] });
});

it('selects S3 storage that is already set up without asking for its keys again', async () => {
  const onSelect = vi.fn();
  await render(SelectBackendModal, { onSelect, onCancel: vi.fn() });

  await page.getByText('Existing S3 storage').click();

  expect(onSelect).toHaveBeenCalledExactlyOnceWith('s3-backend');
  expect(handleSetupS3Storage).not.toHaveBeenCalled();
});
