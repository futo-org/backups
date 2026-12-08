import {
  createTicket,
  deleteConnection,
  type ConnectionDto,
} from '@futo-org/backups-api-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import DeleteConnectionModal from './DeleteConnectionModal.svelte';

vi.mock('@futo-org/backups-api-client', () => ({
  createTicket: vi.fn(),
  deleteConnection: vi.fn(),
}));

const connection = (overrides: Partial<ConnectionDto> = {}): ConnectionDto => ({
  id: 'connection-1',
  type: 'immich',
  name: 'Immich',
  createdAt: '2026-10-01T10:00:00.000Z',
  lastSeenAt: null,
  repositoryCount: 0,
  sessionCount: 0,
  inUse: false,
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

it('requires an explicit confirmation before signing out a running instance', async () => {
  const onClose = vi.fn();
  await render(DeleteConnectionModal, {
    connection: connection({
      type: 'standalone',
      sessionCount: 1,
      inUse: true,
    }),
    onClose,
  });

  await expect
    .element(
      page.getByText(
        'This connection is in use by a running instance; deleting it will sign it out.',
      ),
    )
    .toBeVisible();
  const signOut = page.getByRole('button', {
    name: 'Sign out and delete',
    exact: true,
  });
  await expect.element(signOut).toBeDisabled();

  await page
    .getByText('Sign out the running instance and delete this connection')
    .click();
  await signOut.click();

  expect(deleteConnection).toHaveBeenCalledWith('connection-1', {
    force: true,
    confirmInUse: true,
  });
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
});

it('confirms deleting a connection that still holds backups in the browser', async () => {
  vi.mocked(createTicket).mockResolvedValue({ redirectTo: '#idp' });
  await render(DeleteConnectionModal, {
    connection: connection({ repositoryCount: 2, sessionCount: 1 }),
    onClose: vi.fn(),
  });

  await expect
    .element(
      page.getByText('This connection holds 2 backups.', { exact: false }),
    )
    .toBeVisible();
  await expect
    .element(
      page.getByText('Devices signed in to this connection are signed out.'),
    )
    .toBeVisible();
  await page
    .getByRole('button', { name: 'Delete backups and connection', exact: true })
    .click();

  expect(createTicket).toHaveBeenCalledWith({
    action: 'connection.delete',
    connectionId: 'connection-1',
  });
  await vi.waitFor(() => expect(globalThis.location.hash).toBe('#idp'));
  expect(deleteConnection).not.toHaveBeenCalled();
});
