import { SocketEvent } from '$lib/events';
import {
  futoBackupsConfigureImmichIntegration,
  futoBackupsGetIntegrations,
  type ConfigureImmichIntegrationRequestDto,
  type IntegrationsResponseDto,
} from '$lib/fetch-client';
import { queryClient } from '$lib/query-client';
import { handleError } from '$lib/utils/handle-error';
import { createMutation, createQuery } from '@tanstack/svelte-query';
import { gt } from 'svelte-i18n-lingui';

export const IMMICH_DEFAULT_CRON = '@daily';

export const integrationsKeys = {
  all: ['integrations'] as const,
};

export const useIntegrations = () =>
  createQuery(
    () => ({
      queryKey: integrationsKeys.all,
      queryFn: () => futoBackupsGetIntegrations(),
    }),
    () => queryClient,
  );

export const useIntegrationEventHandler = () => ({
  onIntegrationUpdate(
    event: SocketEvent<{ integrations: IntegrationsResponseDto }>,
  ) {
    queryClient.setQueryData(integrationsKeys.all, event.data.integrations);
  },
});

export const useConfigureImmichIntegration = () =>
  createMutation(
    () => ({
      mutationFn: (dto: ConfigureImmichIntegrationRequestDto) =>
        futoBackupsConfigureImmichIntegration(dto),
      onError: (error) =>
        handleError(error, gt`Failed to save backup settings`),
    }),
    () => queryClient,
  );

export const useConfigureAndStartImmichIntegration = () =>
  createMutation(
    () => ({
      mutationFn: async (backendId?: string) => {
        const { immichState } = await futoBackupsGetIntegrations();
        if (!immichState) {
          throw new Error(gt`No Immich instance detected.`);
        }

        const { repositoryId } = await futoBackupsConfigureImmichIntegration({
          name: 'Immich',
          worm: false,
          cron: IMMICH_DEFAULT_CRON,
          dataFolders: immichState.dataFolders,
          backupConfiguration: true,
          libraries: ['all'],
          backendId,
        });

        return { repositoryId };
      },
      onError: (error) => handleError(error, gt`Failed to create backup`),
    }),
    () => queryClient,
  );
