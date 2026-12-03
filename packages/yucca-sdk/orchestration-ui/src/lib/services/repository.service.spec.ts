import { sdk } from '$lib';
import { createTicket } from '@futo-org/backups-api-client';
import RemoveDeletedRepositoryModal from '$lib/components/backups/dialogs/RemoveDeletedRepositoryModal.svelte';
import { SocketEvent } from '$lib/events';
import type { LocalRepositoryDto, YuccaJobStatus } from '$lib/fetch-client';
import { queryClient } from '$lib/query-client';
import {
  getRepositoryActions,
  handleDeleteRepository,
  handleOpenWebApp,
  repositoryKeys,
  useBackupStateEventHandler,
} from '$lib/services/repository.service';
import { modalManager, toastManager } from '@immich/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib', () => ({
  sdk: {
    futoBackupsCreateTicket: vi.fn(),
    futoBackupsGetBackends: vi.fn(),
    futoBackupsDeleteRepository: vi.fn(),
    futoBackupsSyncRepositoryDeletion: vi.fn(),
  },
}));

vi.mock('@futo-org/backups-api-client', () => ({ createTicket: vi.fn() }));

vi.mock('@immich/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@immich/ui')>()),
  toastManager: { danger: vi.fn() },
  modalManager: { show: vi.fn() },
}));

const httpError = (status: number) =>
  Object.assign(new Error(`Error: ${status}`), { status });

describe('handleDeleteRepository', () => {
  let focus: EventTarget;

  beforeEach(() => {
    vi.clearAllMocks();
    focus = new EventTarget();
    vi.useFakeTimers();
    vi.stubGlobal('window', {
      open: vi.fn(),
      addEventListener: focus.addEventListener.bind(focus),
      removeEventListener: focus.removeEventListener.bind(focus),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const returnToTab = async () => {
    focus.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
  };

  describe('when the repository still exists remotely', () => {
    beforeEach(() => {
      vi.mocked(sdk.futoBackupsCreateTicket).mockResolvedValue({
        redirectTo: 'https://idp.test/authorize',
      });
    });

    it('opens the ticket page', async () => {
      await handleDeleteRepository('repository-1', true);

      expect(window.open).toHaveBeenCalledWith(
        'https://idp.test/authorize',
        '_blank',
      );
      expect(sdk.futoBackupsDeleteRepository).not.toHaveBeenCalled();
    });

    it('removes the local repository once the ticket deleted it remotely', async () => {
      vi.mocked(sdk.futoBackupsSyncRepositoryDeletion)
        .mockResolvedValueOnce({ deleted: false })
        .mockResolvedValueOnce({ deleted: true });

      await handleDeleteRepository('repository-1', true);
      await returnToTab();
      await returnToTab();
      await returnToTab();

      expect(sdk.futoBackupsSyncRepositoryDeletion).toHaveBeenCalledTimes(2);
      expect(sdk.futoBackupsSyncRepositoryDeletion).toHaveBeenCalledWith(
        'repository-1',
      );
    });

    it('stops syncing the deletion after a while', async () => {
      await handleDeleteRepository('repository-1', true);
      vi.advanceTimersByTime(15 * 60 * 1000);
      await returnToTab();

      expect(sdk.futoBackupsSyncRepositoryDeletion).not.toHaveBeenCalled();
    });

    it('leaves deletions from the web app to the ticket page', async () => {
      vi.mocked(createTicket).mockResolvedValue({
        redirectTo: 'https://idp.test/authorize',
      });

      await handleDeleteRepository('repository-1');
      await returnToTab();

      expect(window.open).toHaveBeenCalledWith(
        'https://idp.test/authorize',
        '_blank',
      );
      expect(sdk.futoBackupsSyncRepositoryDeletion).not.toHaveBeenCalled();
    });
  });

  it('refuses to open a ticket URL that is not http(s)', async () => {
    vi.mocked(sdk.futoBackupsCreateTicket).mockResolvedValue({
      redirectTo: 'javascript:alert(1)',
    });

    await expect(
      handleDeleteRepository('repository-1', true),
    ).rejects.toThrow();

    expect(window.open).not.toHaveBeenCalled();
    expect(toastManager.danger).toHaveBeenCalled();
  });

  describe('when the repository is gone remotely', () => {
    beforeEach(() => {
      vi.mocked(sdk.futoBackupsCreateTicket).mockRejectedValue(httpError(410));
    });

    it('asks before removing it from this machine', async () => {
      vi.mocked(modalManager.show).mockResolvedValue(true as never);

      await handleDeleteRepository('repository-1', true);

      expect(modalManager.show).toHaveBeenCalledWith(
        RemoveDeletedRepositoryModal,
        {},
      );
      expect(sdk.futoBackupsDeleteRepository).toHaveBeenCalledWith(
        'repository-1',
      );
      expect(window.open).not.toHaveBeenCalled();
      expect(toastManager.danger).not.toHaveBeenCalled();
    });

    it('reports a failure to remove it from this machine', async () => {
      vi.mocked(modalManager.show).mockResolvedValue(true as never);
      vi.mocked(sdk.futoBackupsDeleteRepository).mockRejectedValue(
        httpError(500),
      );

      await expect(
        handleDeleteRepository('repository-1', true),
      ).rejects.toThrow('Error: 500');

      expect(toastManager.danger).toHaveBeenCalled();
    });

    it('keeps it when the removal is cancelled', async () => {
      vi.mocked(modalManager.show).mockResolvedValue(false as never);

      await handleDeleteRepository('repository-1', true);

      expect(modalManager.show).toHaveBeenCalled();
      expect(sdk.futoBackupsDeleteRepository).not.toHaveBeenCalled();
    });
  });

  it.each([404, 500])(
    'reports a %s without removing anything',
    async (status) => {
      vi.mocked(sdk.futoBackupsCreateTicket).mockRejectedValue(
        httpError(status),
      );

      await expect(
        handleDeleteRepository('repository-1', true),
      ).rejects.toThrow(`Error: ${status}`);

      expect(modalManager.show).not.toHaveBeenCalled();
      expect(sdk.futoBackupsDeleteRepository).not.toHaveBeenCalled();
      expect(toastManager.danger).toHaveBeenCalled();
    },
  );
});

const backupUpdate = (status: YuccaJobStatus, times = {}) =>
  new SocketEvent('JobUpdate', {
    jobId: 'job-1',
    repositoryId: 'repository-1',
    job: { name: 'repository-backup' as const, status, ...times },
  });

const onFutoBackups = (configured: boolean) =>
  ({
    id: 'repository',
    name: 'Photos',
    backends: {
      primary: { id: 'cloud', type: 'yucca', online: true },
      secondary: [],
    },
    configuration: configured ? { paths: [] } : undefined,
  }) as never as LocalRepositoryDto;

describe('getRepositoryActions', () => {
  const t = ((descriptor: { message?: string }) =>
    descriptor.message ?? '') as never;

  it('deletes a backup this server holds', () => {
    const { Delete, DeleteOnWebApp } = getRepositoryActions(
      onFutoBackups(true),
      t,
      true,
    );

    expect(Delete.$if?.()).toBe(true);
    expect(DeleteOnWebApp.$if?.()).toBe(false);
  });

  it('sends a backup this server does not hold to the web app instead of deleting it', () => {
    const { Delete, DeleteOnWebApp } = getRepositoryActions(
      onFutoBackups(false),
      t,
      true,
    );

    expect(Delete.$if?.()).toBe(false);
    expect(DeleteOnWebApp.$if?.()).toBe(true);
  });

  it('deletes from the web app, where backups have no local backends', () => {
    const { Delete, DeleteOnWebApp } = getRepositoryActions(
      { id: 'repository', name: 'Photos' } as never as LocalRepositoryDto,
      t,
      false,
    );

    expect(Delete.$if?.()).toBe(true);
    expect(DeleteOnWebApp.$if?.()).toBe(false);
  });
});

describe('handleOpenWebApp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('window', { open: vi.fn() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens the backups page of the backend's web app", async () => {
    vi.mocked(sdk.futoBackupsGetBackends).mockResolvedValue({
      backends: [
        {
          id: 'cloud',
          type: 'yucca',
          description: 'FUTO Backups',
          isOnline: true,
          webUrl: 'https://backups.futo.cloud',
        },
      ],
    });

    await handleOpenWebApp('cloud');

    expect(window.open).toHaveBeenCalledWith(
      'https://backups.futo.cloud/dashboard/backups',
      '_blank',
    );
  });

  it('reports a backend without a known web app', async () => {
    vi.mocked(sdk.futoBackupsGetBackends).mockResolvedValue({
      backends: [
        {
          id: 'cloud',
          type: 'yucca',
          description: 'FUTO Backups',
          isOnline: false,
        },
      ],
    });

    await handleOpenWebApp('cloud');

    expect(window.open).not.toHaveBeenCalled();
    expect(toastManager.danger).toHaveBeenCalled();
  });
});

describe('useBackupStateEventHandler', () => {
  const repository = {
    id: 'repository-1',
    metrics: { sizeBytes: 0 },
    backupState: { state: 'never' },
  } as LocalRepositoryDto;

  const cachedState = () =>
    queryClient.getQueryData<LocalRepositoryDto[]>(repositoryKeys.all)?.[0]
      .backupState;

  beforeEach(() => {
    queryClient.setQueryData(repositoryKeys.all, [repository]);
    vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
  });

  afterEach(() => {
    queryClient.clear();
    vi.restoreAllMocks();
  });

  it('follows and reconciles a backup whose queued event was missed', () => {
    const handler = useBackupStateEventHandler();

    handler.onJobUpdate(
      backupUpdate('running', { start: '2026-12-03T12:00:00.000Z' }),
    );
    expect(cachedState()).toMatchObject({
      state: 'running',
      jobId: 'job-1',
      since: '2026-12-03T12:00:00.000Z',
    });

    handler.onJobUpdate(
      backupUpdate('complete', { end: '2026-12-03T12:10:00.000Z' }),
    );
    expect(cachedState()).toMatchObject({
      state: 'complete',
      last: { jobId: 'job-1', status: 'complete' },
    });
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: repositoryKeys.all,
      exact: true,
    });
  });

  it('refetches when a backup it never saw finishes', () => {
    useBackupStateEventHandler().onJobUpdate(backupUpdate('incomplete'));

    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: repositoryKeys.all,
      exact: true,
    });
  });

  it('does not refetch for other jobs of the repository', () => {
    useBackupStateEventHandler().onJobUpdate(
      new SocketEvent('JobUpdate', {
        jobId: 'job-2',
        repositoryId: 'repository-1',
        job: {
          name: 'repository-sync-metrics' as const,
          status: 'complete' as const,
        },
      }),
    );

    expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
    expect(cachedState()).toEqual({ state: 'never' });
  });

  it('refetches after the socket reconnects', () => {
    useBackupStateEventHandler().onReconnect();

    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: repositoryKeys.all,
      exact: true,
    });
  });
});
