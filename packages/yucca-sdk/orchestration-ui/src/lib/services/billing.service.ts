import { futoBackupsGetBilling } from '$lib/fetch-client';
import { queryClient } from '$lib/query-client';
import { createQuery } from '@tanstack/svelte-query';

export const billingKeys = {
  all: ['billing'] as const,
};

export const isBillingUnavailable = (error: unknown) =>
  (error as { status?: number } | null)?.status === 404;

export const useBilling = () =>
  createQuery(
    () => ({
      queryKey: billingKeys.all,
      queryFn: () => futoBackupsGetBilling(),
      retry: (failureCount: number, error: Error) =>
        !isBillingUnavailable(error) && failureCount < 3,
    }),
    () => queryClient,
  );
