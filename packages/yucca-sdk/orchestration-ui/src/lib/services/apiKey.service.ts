import { modalIcon } from '$lib/host';
import { sdk } from '$lib';
import type { ApiKeyCreateRequestDto, ApiKeyDto } from '$lib/fetch-client';
import { queryClient } from '$lib/query-client';
import { handleError } from '$lib/utils/handle-error';
import { modalManager, toastManager, type ActionItem } from '@immich/ui';
import { mdiDelete } from '@mdi/js';
import { createMutation, createQuery } from '@tanstack/svelte-query';
import { gt, msg } from 'svelte-i18n-lingui';

export const apiKeyKeys = {
  all: ['api-keys'] as const,
};

export const isApiKeysUnavailable = (error: unknown) =>
  (error as { status?: number } | null)?.status === 404;

export const useApiKeys = () =>
  createQuery(
    () => ({
      queryKey: apiKeyKeys.all,
      queryFn: () => sdk.futoBackupsGetApiKeys(),
      retry: (failureCount: number, error: Error) =>
        !isApiKeysUnavailable(error) && failureCount < 3,
    }),
    () => queryClient,
  );

const refresh = () =>
  queryClient.invalidateQueries({ queryKey: apiKeyKeys.all });

export const useCreateApiKey = () =>
  createMutation(
    () => ({
      mutationFn: (dto: ApiKeyCreateRequestDto) =>
        sdk.futoBackupsCreateApiKey(dto),
      onSuccess: () => void refresh(),
      onError: (error) => handleError(error, gt`Failed to create API key`),
    }),
    () => queryClient,
  );

export const handleRemoveApiKey = async (apiKey: ApiKeyDto) => {
  try {
    await sdk.futoBackupsRemoveApiKey(apiKey.id);
    await refresh();
    toastManager.info(
      gt({
        message: 'Revoked API key "{name}"',
        values: { name: apiKey.name },
      }),
    );
  } catch (error) {
    handleError(error, gt`Failed to revoke API key`);
    throw error;
  }
};

export const getApiKeyActions = (
  apiKey: ApiKeyDto,
  t: typeof gt,
): Record<'Revoke', ActionItem> => {
  const Revoke: ActionItem = {
    title: t(msg`Revoke`),
    icon: mdiDelete,
    color: 'danger',
    onAction: async () => {
      const confirm = await modalManager.showDialog({
        icon: modalIcon(),
        confirmText: t(msg`Revoke`),
        title: t(msg`Revoke API key`),
        prompt: t(msg`Anything using this key will stop working immediately.`),
      });

      if (!confirm) {
        return;
      }

      await handleRemoveApiKey(apiKey);
    },
  };

  return { Revoke };
};
