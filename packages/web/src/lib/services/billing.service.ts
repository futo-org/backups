import { BILLING_POLL_INTERVAL_MS } from '$lib/constants';
import { getBilling, type BillingDto } from '@futo-org/backups-api-client';
import { queryClient } from '@futo-org/backups-orchestrator-ui';
import { createQuery } from '@tanstack/svelte-query';

export const billingKeys = {
  all: ['billing'] as const,
};

export const useBilling = (
  initialData: BillingDto,
  isAwaitingPayment: () => boolean,
) =>
  createQuery(
    () => ({
      queryKey: billingKeys.all,
      queryFn: () => getBilling(),
      initialData,
      refetchInterval: ({ state }) =>
        isAwaitingPayment() && state.data?.status !== 'active'
          ? BILLING_POLL_INTERVAL_MS
          : false,
    }),
    () => queryClient,
  );
