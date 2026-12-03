import {
  deleteConnection,
  type ConnectionDto,
} from '@futo-org/backups-api-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import DeleteConnectionModal from './DeleteConnectionModal.svelte';

vi.mock('@futo-org/backups-api-client', () => ({ deleteConnection: vi.fn() }));

const connection = (overrides: Partial<ConnectionDto> = {}): ConnectionDto => ({
  id: 'connection-1',
  type: 'immich',
  name: 'Immich',
  createdAt: '2026-10-01T10:00:00.000Z',
  lastSeenAt: null,
  repositoryCount: 0,
  sessionCount: 0,
  sizeBytes: 0,
  objectCount: 0,
  billableBytes: 0,
  ...overrides,
});

const deleteButton = () =>
  page.getByRole('button', { name: 'Delete connection', exact: true });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(deleteConnection).mockResolvedValue(undefined as never);
});

it('deletes an empty connection and says no backup data is deleted', async () => {
  const onClose = vi.fn();
  await render(DeleteConnectionModal, { connection: connection(), onClose });

  await expect
    .element(page.getByText('no backup data is deleted', { exact: false }))
    .toBeVisible();
  await deleteButton().click();

  expect(deleteConnection).toHaveBeenCalledWith('connection-1', {
    force: false,
  });
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
});

it('signs out the devices signed in to a connection and deletes it', async () => {
  const onClose = vi.fn();
  await render(DeleteConnectionModal, {
    connection: connection({ sessionCount: 2 }),
    onClose,
  });

  await expect
    .element(page.getByText('2 devices are still signed in', { exact: false }))
    .toBeVisible();
  await page
    .getByRole('button', { name: 'Sign out and delete', exact: true })
    .click();

  expect(deleteConnection).toHaveBeenCalledWith('connection-1', {
    force: true,
  });
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
});

it('blocks deleting a connection that still holds backups', async () => {
  await render(DeleteConnectionModal, {
    connection: connection({ repositoryCount: 2, sessionCount: 1 }),
    onClose: vi.fn(),
  });

  await expect
    .element(
      page.getByText('This connection still holds 2 backups.', {
        exact: false,
      }),
    )
    .toBeVisible();
  await expect.element(deleteButton()).toBeDisabled();
  expect(deleteConnection).not.toHaveBeenCalled();
});
