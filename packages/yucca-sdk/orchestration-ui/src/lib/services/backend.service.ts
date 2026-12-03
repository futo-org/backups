import CreateLocalBackend from '$lib/components/backends/dialogs/CreateLocalBackendModal.svelte';
import DeleteBackendModal from '$lib/components/backends/dialogs/DeleteBackendModal.svelte';
import OAuthDeviceFlow from '$lib/components/backends/dialogs/OAuthDeviceFlowModal.svelte';
import ReconfigureRepositoryBackendModal from '$lib/components/backups/dialogs/ReconfigureRepositoryBackendModal.svelte';
import { SocketEvent } from '$lib/events';
import {
  futoBackupsCreateLocalBackend,
  futoBackupsDeleteBackend,
  futoBackupsGetBackendReferences,
  futoBackupsGetBackends,
  type BackendDeleteRequestDto,
  type BackendDto,
  type CreateLocalBackendRequestDto,
  type LocalRepositoryDto,
  type RepositoryBackendDto,
} from '$lib/fetch-client';
import { getProvider } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { onboardingKeys } from '$lib/services/onboarding.service';
import { repositoryKeys } from '$lib/services/repository.service';
import { scheduleKeys } from '$lib/services/schedule.service';
import { handleError } from '$lib/utils/handle-error';
import { modalManager, toastManager, type ActionItem } from '@immich/ui';
import { mdiDelete, mdiLogin } from '@mdi/js';
import { createMutation, createQuery } from '@tanstack/svelte-query';
import { gt, msg } from 'svelte-i18n-lingui';

export const backendKeys = {
  all: ['backends'] as const,
  usage: ['backends', 'usage'] as const,
  references: (id: string) => ['backends', id, 'references'] as const,
};

export const useBackends = () =>
  createQuery(
    () => ({
      queryKey: backendKeys.all,
      queryFn: () => futoBackupsGetBackends().then(({ backends }) => backends),
    }),
    () => queryClient,
  );

export const useBillableBytes = () =>
  createQuery(
    () => ({
      queryKey: backendKeys.usage,
      queryFn: () => getProvider().getBillableBytes(),
      refetchInterval: 60_000,
    }),
    () => queryClient,
  );

export const useBackendEventHandler = () => {
  return {
    onBackendCreate(event: SocketEvent<{ backend: BackendDto }>) {
      queryClient.setQueryData(
        backendKeys.all,
        (data: BackendDto[] | undefined) => {
          return data
            ? [
                ...data.filter((entry) => entry.id !== event.data.backend.id),
                event.data.backend,
              ]
            : void 0;
        },
      );
    },
    onBackendDelete(event: SocketEvent<{ backendId: string }>) {
      queryClient.setQueryData(
        backendKeys.all,
        (data: BackendDto[] | undefined) =>
          data?.filter((entry) => entry.id !== event.data.backendId),
      );
    },
  };
};

export const useBackendReferences = (id: () => string) =>
  createQuery(
    () => ({
      queryKey: backendKeys.references(id()),
      queryFn: () => futoBackupsGetBackendReferences(id()),
      staleTime: 0,
    }),
    () => queryClient,
  );

export const useDeleteBackend = () =>
  createMutation(
    () => ({
      mutationFn: ({ id, dto }: { id: string; dto: BackendDeleteRequestDto }) =>
        futoBackupsDeleteBackend(id, dto),
      onSuccess: (_, { id }) => {
        queryClient.removeQueries({ queryKey: backendKeys.references(id) });
        return Promise.all([
          queryClient.invalidateQueries({
            queryKey: backendKeys.all,
            exact: true,
          }),
          queryClient.invalidateQueries({ queryKey: backendKeys.usage }),
          queryClient.invalidateQueries({ queryKey: repositoryKeys.all }),
          queryClient.invalidateQueries({ queryKey: scheduleKeys.all }),
        ]);
      },
      onError: (error) =>
        handleError(error, gt`Failed to remove storage backend`),
    }),
    () => queryClient,
  );

export const handleDeleteBackend = async (backend: BackendDto) => {
  const deleted = await modalManager.show(DeleteBackendModal, { backend });
  if (!deleted) {
    return;
  }

  if (backend.type === 'yucca') {
    toastManager.info(gt`Unlinked the FUTO Backups account`);
    await queryClient.invalidateQueries({ queryKey: onboardingKeys.status });
    return;
  }

  toastManager.info(
    gt({
      message: 'Removed storage "{name}"',
      values: { name: backend.description },
    }),
  );
};

export const handleStartYuccaLogin = (
  onCreate?: (backendId: string) => void,
) => {
  void modalManager.show(OAuthDeviceFlow, {
    onCreate,
  });
};

export const handleSetupLocalStorage = (
  onCreate?: (backendId: string) => void,
) => {
  void modalManager.show(CreateLocalBackend, { onCreate });
};

export const useCreateLocalBackend = () =>
  createMutation(
    () => ({
      mutationFn: (dto: CreateLocalBackendRequestDto) =>
        futoBackupsCreateLocalBackend(dto),
      onError: (error) =>
        handleError(error, gt`Failed to create local backend`),
    }),
    () => queryClient,
  );

export const handleReconfigureRepositoryBackend = async (
  repository: LocalRepositoryDto,
) => {
  await modalManager.show(ReconfigureRepositoryBackendModal, {
    repository,
  });
};

export const handleRemoveRepositoryBackend = (
  _backend: BackendDto,
  _repositoryBackend: RepositoryBackendDto,
) => {
  alert('TODO: implement me when multi-repository-backend support is added');
};

export const getBackendActions = (
  repository: LocalRepositoryDto | undefined,
  backend: BackendDto,
  t: typeof gt,
  repositoryBackend?: RepositoryBackendDto & { primary?: boolean },
  onLogin?: () => void,
) => {
  const LoginAgain: ActionItem = {
    icon: mdiLogin,
    title: t(msg`Login again`),
    onAction: () => onLogin?.(),
    $if: () => backend.type === 'yucca' && !backend.isOnline,
  };

  const Reconfigure: ActionItem = {
    icon: mdiLogin,
    title: t(msg`Reconfigure`),
    onAction: () => void handleReconfigureRepositoryBackend(repository!),
    $if: () =>
      repositoryBackend
        ? backend.isOnline &&
          !repositoryBackend.online &&
          repositoryBackend.primary === true
        : false,
  };

  const Remove: ActionItem = {
    icon: mdiLogin,
    title: t(msg`Remove`),
    onAction: () =>
      void handleRemoveRepositoryBackend(backend, repositoryBackend!),
    $if: () =>
      repositoryBackend
        ? backend.isOnline &&
          !repositoryBackend.online &&
          repositoryBackend.primary === false
        : false,
  };

  const Delete: ActionItem = {
    icon: mdiDelete,
    title: t(msg`Remove`),
    color: 'danger',
    onAction: () => void handleDeleteBackend(backend),
    $if: () => !repository && backend.type !== 'yucca',
  };

  return { LoginAgain, Reconfigure, Remove, Delete };
};
