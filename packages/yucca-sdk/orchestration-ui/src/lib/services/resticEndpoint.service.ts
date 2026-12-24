import { modalIcon } from '$lib/host';
import { sdk } from '$lib';
import ResticEndpointSecretModal from '$lib/components/resticEndpoints/dialogs/ResticEndpointSecretModal.svelte';
import type {
  ResticEndpointCreateRequestDto,
  ResticEndpointDto,
  ResticEndpointListResponseDto,
} from '$lib/fetch-client';
import { queryClient } from '$lib/query-client';
import { handleError } from '$lib/utils/handle-error';
import { modalManager, toastManager, type ActionItem } from '@immich/ui';
import { mdiDelete, mdiKeyChange } from '@mdi/js';
import { createMutation, createQuery } from '@tanstack/svelte-query';
import { gt, msg } from 'svelte-i18n-lingui';

export const resticEndpointKeys = {
  all: ['restic-endpoints'] as const,
  repositories: ['restic-endpoints', 'repositories'] as const,
};

export const useResticEndpoints = () =>
  createQuery(
    () => ({
      queryKey: resticEndpointKeys.all,
      queryFn: () => sdk.futoBackupsGetResticEndpoints(),
    }),
    () => queryClient,
  );

export const useResticEndpointRepositories = () =>
  createQuery(
    () => ({
      queryKey: resticEndpointKeys.repositories,
      queryFn: () => sdk.futoBackupsGetResticEndpointRepositories(),
    }),
    () => queryClient,
  );

export const toResticEndpointName = (repositoryName: string) =>
  repositoryName
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+/, '')
    .slice(0, 63)
    .replace(/-+$/, '');

export const getResticEndpointBaseUrl = (
  {
    port,
    publicUrl,
  }: Pick<ResticEndpointListResponseDto, 'port' | 'publicUrl'>,
  location: Pick<Location, 'hostname'>,
) => {
  if (publicUrl) {
    return publicUrl;
  }

  if (port === undefined) {
    return;
  }

  return `http://${location.hostname}:${port}/`;
};

export const getResticEndpointUrl = (
  baseUrl: string,
  name: string,
  secret?: string,
) => {
  const url = new URL(baseUrl);
  url.username = name;
  url.password = secret ?? '';
  return `rest:${url.toString()}`;
};

const refresh = () =>
  queryClient.invalidateQueries({ queryKey: resticEndpointKeys.all });

export const useCreateResticEndpoint = () =>
  createMutation(
    () => ({
      mutationFn: (dto: ResticEndpointCreateRequestDto) =>
        sdk.futoBackupsCreateResticEndpoint(dto),
      onSuccess: () => void refresh(),
      onError: (error) =>
        handleError(error, gt`Failed to create restic endpoint`),
    }),
    () => queryClient,
  );

export const handleRotateResticEndpointSecret = async (
  endpoint: ResticEndpointDto,
) => {
  try {
    const { secret } = await sdk.futoBackupsRotateResticEndpointSecret(
      endpoint.id,
    );
    await refresh();
    toastManager.info(
      gt({
        message: 'Rotated the secret of "{name}"',
        values: { name: endpoint.name },
      }),
    );
    return secret;
  } catch (error) {
    handleError(error, gt`Failed to rotate restic endpoint secret`);
    throw error;
  }
};

export const handleRemoveResticEndpoint = async (
  endpoint: ResticEndpointDto,
) => {
  try {
    await sdk.futoBackupsRemoveResticEndpoint(endpoint.id);
    await refresh();
    toastManager.info(
      gt({
        message: 'Deleted restic endpoint "{name}"',
        values: { name: endpoint.name },
      }),
    );
  } catch (error) {
    handleError(error, gt`Failed to delete restic endpoint`);
    throw error;
  }
};

export const getResticEndpointActions = (
  endpoint: ResticEndpointDto,
  baseUrl: string | undefined,
  t: typeof gt,
): Record<'RotateSecret' | 'Delete', ActionItem> => {
  const RotateSecret: ActionItem = {
    title: t(msg`Rotate secret`),
    icon: mdiKeyChange,
    onAction: async () => {
      const confirm = await modalManager.showDialog({
        icon: modalIcon(),
        confirmText: t(msg`Rotate`),
        title: t(msg`Rotate secret`),
        prompt: t(
          msg`Clients using the current secret will stop working until they are given the new one.`,
        ),
      });

      if (!confirm) {
        return;
      }

      const secret = await handleRotateResticEndpointSecret(endpoint);
      await modalManager.show(ResticEndpointSecretModal, {
        endpoint,
        secret,
        baseUrl,
      });
    },
  };

  const Delete: ActionItem = {
    title: t(msg`Delete`),
    icon: mdiDelete,
    color: 'danger',
    onAction: async () => {
      const confirm = await modalManager.showDialog({
        icon: modalIcon(),
        confirmText: t(msg`Delete`),
        title: t(msg`Delete restic endpoint`),
        prompt: t(
          msg`Clients will no longer be able to reach this endpoint. Its repository and the data in it stay in your FUTO Backups account.`,
        ),
      });

      if (!confirm) {
        return;
      }

      await handleRemoveResticEndpoint(endpoint);
    },
  };

  return { RotateSecret, Delete };
};
