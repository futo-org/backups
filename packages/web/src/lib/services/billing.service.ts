import { getBilling, type BillingDto } from '@futo-org/backups-api-client';
import {
  pollUntilActive,
  queryClient,
} from '@futo-org/backups-orchestrator-ui';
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
        pollUntilActive(isAwaitingPayment(), state.data),
    }),
    () => queryClient,
  );
