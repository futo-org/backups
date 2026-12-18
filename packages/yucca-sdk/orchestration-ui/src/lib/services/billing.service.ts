import {
  futoBackupsGetBilling,
  futoBackupsGetBillingCountries,
} from '$lib/fetch-client';
import { queryClient } from '$lib/query-client';
import { pollUntilActive } from '$lib/utils/billing';
import { createQuery } from '@tanstack/svelte-query';

export const billingKeys = {
  all: ['billing'] as const,
  countries: ['billing', 'countries'] as const,
};

export const isBillingUnavailable = (error: unknown) =>
  (error as { status?: number } | null)?.status === 404;

export const useBilling = (isAwaitingPayment: () => boolean) =>
  createQuery(
    () => ({
      queryKey: billingKeys.all,
      queryFn: () => futoBackupsGetBilling(),
      refetchInterval: ({ state }) =>
        pollUntilActive(isAwaitingPayment(), state.data),
      retry: (failureCount: number, error: Error) =>
        !isBillingUnavailable(error) && failureCount < 3,
    }),
    () => queryClient,
  );

export const useBillingCountries = () =>
  createQuery(
    () => ({
      queryKey: billingKeys.countries,
      queryFn: () => futoBackupsGetBillingCountries(),
    }),
    () => queryClient,
  );

export const refreshBilling = () =>
  queryClient.invalidateQueries({ queryKey: billingKeys.all, exact: true });
